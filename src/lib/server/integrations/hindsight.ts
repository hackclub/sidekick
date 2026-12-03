import { env } from '$env/dynamic/private';
import { z } from 'zod';
import { createLogger } from '../logger.js';
import type { Project } from '../protocol/types.js';
import type {
	HindsightDay,
	HindsightSection,
	HindsightTime,
	HindsightTimeReport
} from '$lib/review/hindsight.js';

const log = createLogger('hindsight');

const API_PREFIX = '/api/review/v1';
const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [1000, 3000];
const MAX_RETRY_AFTER_MS = 10_000;
const CACHE_MAX_ENTRIES = 500;
// The day list's window. The longest Hindsight answers is 366 days.
const DAY_LIST_DAYS = 365;

/** Hindsight answered with an error status; `message` is Hindsight's own explanation. */
export class HindsightError extends Error {
	constructor(
		readonly status: number,
		message: string
	) {
		super(message);
		this.name = 'HindsightError';
	}
}

/** True when HINDSIGHT_URL and HINDSIGHT_API_KEY are both set. */
export function isHindsightConfigured(): boolean {
	return Boolean(env.HINDSIGHT_URL && env.HINDSIGHT_API_KEY);
}

/** True when Sidekick should read this project's time from Hindsight. */
export function readsHindsight(project: Project): boolean {
	return (project.hindsight?.projects.length ?? 0) > 0 && isHindsightConfigured();
}

// ---------------------------------------------------------------------------
// Response schemas: only the fields Sidekick reads (zod drops the rest).
// ---------------------------------------------------------------------------

const count = z.number().int().nonnegative();

const timeFigures = {
	hands_on_s: count,
	watching_s: count,
	effort_s: count,
	unattended_s: count
};

function toTime(f: z.infer<z.ZodObject<typeof timeFigures>>): HindsightTime {
	return {
		handsOnSeconds: f.hands_on_s,
		watchingSeconds: f.watching_s,
		effortSeconds: f.effort_s,
		unattendedSeconds: f.unattended_s
	};
}

const timeReportSchema = z
	.object({
		user_id: z.string(),
		held: z.boolean(),
		total: z.object(timeFigures),
		projects: z.array(z.object({ name: z.string(), found: z.boolean(), ...timeFigures }))
	})
	.transform(
		(r): HindsightTimeReport => ({
			userId: r.user_id,
			held: r.held,
			total: toTime(r.total),
			projects: r.projects.map((p) => ({ name: p.name, found: p.found, ...toTime(p) }))
		})
	);

// Time outside any named project comes back with a null name.
const projectName = z.string().nullable();
const daysSchema = z
	.object({
		buckets: z.array(
			z.object({
				date: z.string(),
				total: z.object(timeFigures),
				projects: z.array(
					z.object({
						name: projectName,
						...timeFigures,
						// Left out when there are none, and by servers that predate it.
						languages: z.record(z.string(), count).default({})
					})
				)
			})
		)
	})
	.transform((r) =>
		r.buckets.map((b) => ({
			date: b.date,
			total: toTime(b.total),
			projects: b.projects.map((p) => ({ name: p.name, ...toTime(p), languages: p.languages }))
		}))
	);

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

// Hindsight sends an ETag with every answer and says how long it may be
// reused: a day once a window is final, not at all before. Answers are kept
// for as long as Hindsight allows and then revalidated with If-None-Match,
// and identical requests in flight share one fetch, since a review page load
// and its checks ask for the same thing at once. Answers are small totals, so
// memory is enough; the entry cap bounds it.
interface CacheEntry {
	data: unknown;
	etag: string | null;
	freshUntil: number;
}
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

function remember(key: string, entry: CacheEntry) {
	cache.delete(key);
	cache.set(key, entry);
	while (cache.size > CACHE_MAX_ENTRIES) {
		// Maps iterate in insertion order, so the first key is the least recently used.
		cache.delete(cache.keys().next().value!);
	}
}

function maxAgeMs(cacheControl: string | null): number {
	const match = cacheControl?.match(/(?:^|,)\s*max-age=(\d+)/i);
	return match ? Number(match[1]) * 1000 : 0;
}

function retryDelayMs(retryAfter: string | null, attempt: number): number {
	const seconds = Number(retryAfter);
	return Number.isFinite(seconds) && seconds > 0
		? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
		: RETRY_DELAYS_MS[attempt];
}

async function errorMessage(res: Response): Promise<string> {
	const body: unknown = await res.json().catch(() => null);
	if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string') {
		return body.error;
	}
	return `${res.status} ${res.statusText}`;
}

async function send(url: string, path: string, etag: string | null): Promise<Response> {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${env.HINDSIGHT_API_KEY}`,
		Accept: 'application/json'
	};
	if (etag) headers['If-None-Match'] = etag;

	const timer = log.time(`GET ${path}`);
	for (let attempt = 0; ; attempt++) {
		const res = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

		if (res.status === 429 && attempt < RETRY_DELAYS_MS.length) {
			const delayMs = retryDelayMs(res.headers.get('retry-after'), attempt);
			log.warn('rate limited; retrying', { path, attempt, delayMs });
			await res.body?.cancel();
			await new Promise((resolve) => setTimeout(resolve, delayMs));
			continue;
		}

		timer.end({ status: res.status, attempt });
		if (res.ok || res.status === 304) return res;

		const message = await errorMessage(res);
		// A 404 is an author without a Hindsight account, which is no fault.
		if (res.status === 404) log.debug('not found', { path, message });
		else log.error('request failed', undefined, { path, status: res.status, message });
		throw new HindsightError(res.status, message);
	}
}

async function load<T>(
	key: string,
	path: string,
	schema: z.ZodType<T>,
	stale: CacheEntry | undefined
): Promise<T> {
	const res = await send(key, path, stale?.etag ?? null);
	const etag = res.headers.get('etag');
	const freshUntil = Date.now() + maxAgeMs(res.headers.get('cache-control'));

	if (res.status === 304) {
		if (!stale) throw new Error(`Hindsight answered ${path} with 304 to an unconditional request`);
		remember(key, { ...stale, etag: etag ?? stale.etag, freshUntil });
		return stale.data as T;
	}

	const parsed = schema.safeParse(await res.json());
	if (!parsed.success) {
		log.error('unexpected response', undefined, { path, issues: z.prettifyError(parsed.error) });
		throw new Error(`Hindsight sent an unexpected answer to ${path}`);
	}
	if (etag || freshUntil > Date.now()) remember(key, { data: parsed.data, etag, freshUntil });
	return parsed.data;
}

async function get<T>(
	path: string,
	params: Record<string, string>,
	schema: z.ZodType<T>
): Promise<T> {
	if (!env.HINDSIGHT_URL || !env.HINDSIGHT_API_KEY) {
		throw new Error('HINDSIGHT_URL and HINDSIGHT_API_KEY must both be set');
	}
	const url = new URL(`${API_PREFIX}${path}`, env.HINDSIGHT_URL);
	for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
	const key = url.toString();

	const cached = cache.get(key);
	if (cached && cached.freshUntil > Date.now()) {
		log.trace('cache hit', { path });
		remember(key, cached);
		return cached.data as T;
	}

	const pending = inFlight.get(key);
	if (pending) return pending as Promise<T>;

	const promise = load(key, path, schema, cached);
	inFlight.set(key, promise);
	try {
		return await promise;
	} finally {
		inFlight.delete(key);
	}
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

/**
 * The user's time on the given projects from `start` (a YYYY-MM-DD date) to
 * `end` (an RFC 3339 time). Without `end` the window runs to now; without
 * `start` it covers the 366 days before `end`. `user` is a Slack ID, HCA ID,
 * Hindsight user id or username. Throws a HindsightError with status 404 when
 * no Hindsight account matches. Needs the `review:time` scope.
 */
export function getHindsightTime(
	user: string,
	projects: string[],
	{ start, end }: { start?: string; end?: string } = {}
): Promise<HindsightTimeReport> {
	const params: Record<string, string> = { projects: projects.join(',') };
	if (start) params.start = start;
	if (end) params.end = end;
	return get(`/users/${encodeURIComponent(user)}/time`, params, timeReportSchema);
}

/**
 * The user's time on the given projects day by day from `start` (a YYYY-MM-DD
 * date) to now, the days being the IANA zone `tz`'s. Needs the
 * `review:timeline` scope.
 */
export function getHindsightDays(
	user: string,
	projects: string[],
	{ start, tz }: { start: string; tz: string }
): Promise<z.output<typeof daysSchema>> {
	return get(
		`/users/${encodeURIComponent(user)}/days`,
		{ projects: projects.join(','), granularity: 'day', start, tz },
		daysSchema
	);
}

/**
 * A project's Hindsight section for the review page and its checks: the time
 * up to `until`, the submission of the ship under review (to now when no ship
 * is pending). Null when the project links no Hindsight projects or Hindsight
 * isn't configured; never throws.
 */
export async function loadHindsightSection(
	project: Project,
	{ until }: { until?: string } = {}
): Promise<HindsightSection | null> {
	const link = project.hindsight;
	if (!link || !readsHindsight(project)) return null;
	const user = link.userId ?? project.authorId;

	try {
		const report = await getHindsightTime(user, link.projects, {
			start: link.startDate,
			end: until
		});
		log.debug('section loaded', {
			effortSeconds: report.total.effortSeconds,
			held: report.held
		});
		return { status: 'ok', report };
	} catch (e) {
		// Error answers were logged as they arrived; log what never got one.
		if (e instanceof HindsightError) {
			return { status: e.status === 404 ? 'no_account' : 'unavailable' };
		}
		log.error('loading time failed', e);
		return { status: 'unavailable' };
	}
}

/**
 * A project's time day by day over the last year, up to now, the days being
 * the IANA zone `tz`'s and the projects those the program links. Null when the
 * project links none or Hindsight isn't configured. Throws a HindsightError
 * when Hindsight refuses, with status 404 when no account matches the author.
 */
export async function loadHindsightDays(
	project: Project,
	tz: string
): Promise<HindsightDay[] | null> {
	const link = project.hindsight;
	if (!link || !readsHindsight(project)) return null;
	// A date rather than a time, so the same day asks the same question.
	const start = new Date(Date.now() - DAY_LIST_DAYS * 86_400_000).toISOString().slice(0, 10);
	const user = link.userId ?? project.authorId;
	const days = await getHindsightDays(user, link.projects, { start, tz });

	// Hindsight already narrows to the linked projects; this drops unnamed time.
	return days.map((d) => ({
		...d,
		projects: d.projects.filter((p): p is typeof p & { name: string } => p.name !== null)
	}));
}
