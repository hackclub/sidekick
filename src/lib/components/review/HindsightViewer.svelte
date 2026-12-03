<script lang="ts">
	import {
		History,
		FolderCode,
		LoaderCircle,
		RefreshCw,
		CalendarDays,
		CalendarOff,
		LayoutGrid,
		Info,
		Ship,
		Check,
		X,
		MessageSquare
	} from 'lucide-svelte';
	import TabBar from '$lib/components/ui/TabBar.svelte';
	import ActivityCalendar from './ActivityCalendar.svelte';
	import HackatimeShares from './HackatimeShares.svelte';
	import { createLogger } from '$lib/logger.js';
	import type { HindsightDay, HindsightTime } from '$lib/review/hindsight.js';

	const log = createLogger('HindsightViewer');

	interface ReviewMarker {
		type: string;
		timestamp: string;
		title: string;
		subtitle?: string;
	}

	interface Props {
		programId: string;
		projectId: string;
		/** The Hindsight projects the program links, as it spells them. */
		projects: string[];
		authorTimezone?: string;
		/** YYYY-MM-DD. Days before it are shown but don't count. */
		startDate?: string;
		/** YYYY-MM-DD in the author's zone: the day to open on when it has time. */
		defaultDate?: string;
		/** The review page's markers; its review events are pinned to the days. */
		markers?: ReviewMarker[];
		class?: string;
	}

	let {
		programId,
		projectId,
		projects,
		authorTimezone = 'UTC',
		startDate,
		defaultDate,
		markers = [],
		class: className = ''
	}: Props = $props();

	type PillType = 'ship' | 'approval' | 'rejection' | 'comment';
	const PILLS: Record<PillType, { icon: typeof Check; color: string }> = {
		ship: { icon: Ship, color: '#06b6d4' },
		approval: { icon: Check, color: '#22c55e' },
		rejection: { icon: X, color: '#ef4444' },
		comment: { icon: MessageSquare, color: '#3b82f6' }
	};
	const PILL_ORDER: PillType[] = ['ship', 'approval', 'rejection', 'comment'];

	const tabs = [
		{ id: 'days', label: 'Days', icon: LayoutGrid },
		{ id: 'calendar', label: 'Calendar', icon: CalendarDays }
	];

	const SHARE_SECTIONS = [
		{ field: 'language', title: 'Languages' },
		{ field: 'time', title: 'Time' },
		{ field: 'project', title: 'Projects' }
	];

	let fetchedDays = $state<HindsightDay[] | null>(null);
	let loading = $state(false);
	let error = $state<{ status: number; message: string } | null>(null);
	let selectedProject = $state<string | null>(null);
	let currentDate = $state<string | null>(null);
	let activeTab = $state('days');
	// Bumped by "Refresh data" to fetch again.
	let refreshNonce = $state(0);

	$effect(() => {
		void refreshNonce;
		const url = `/api/programs/${programId}/hindsight/${encodeURIComponent(projectId)}?${new URLSearchParams({ tz: authorTimezone })}`;
		let stale = false;
		loading = true;
		error = null;

		fetch(url)
			.then(async (res) => {
				if (res.ok) return ((await res.json()) as { days: HindsightDay[] }).days;
				const body = await res.json().catch(() => null);
				const message: string = body?.message ?? `HTTP ${res.status}`;
				throw Object.assign(new Error(message), { status: res.status });
			})
			.then((days) => {
				if (stale) return;
				fetchedDays = days;
				log.debug('days loaded', { count: days.length });
			})
			.catch((e: Error & { status?: number }) => {
				if (stale) return;
				fetchedDays = null;
				error = { status: e.status ?? 0, message: e.message };
				// A 404 is an author without a Hindsight account, which is no fault.
				if (e.status === 404) log.debug('no days', { message: e.message });
				else log.error('loading days failed', {}, e);
			})
			.finally(() => {
				if (!stale) loading = false;
			});

		return () => {
			stale = true;
		};
	});

	// ── Formatting ────────────────────────────────────────────────────────────

	const key = (name: string) => name.trim().toLowerCase();

	const dayFormat = $derived(new Intl.DateTimeFormat('sv-SE', { timeZone: authorTimezone }));

	function formatDuration(seconds: number): string {
		if (seconds < 60) return seconds > 0 ? '<1m' : '0m';
		const m = Math.floor(seconds / 60);
		if (m < 60) return `${m}m`;
		const h = Math.floor(m / 60);
		return m % 60 > 0 ? `${h}h ${m % 60}m` : `${h}h`;
	}

	function formatHours(seconds: number): string {
		const h = seconds / 3600;
		if (h < 0.1) return '<0.1h';
		return h < 10 ? `${h.toFixed(1)}h` : `${Math.round(h)}h`;
	}

	// Day strings are already in the author's zone, so they're formatted in UTC.
	function formatDateLabel(date: string): string {
		return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			timeZone: 'UTC'
		});
	}

	function monthLabel(ym: string): string {
		const [y, m] = ym.split('-').map(Number);
		return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', {
			month: 'short',
			year: 'numeric',
			timeZone: 'UTC'
		});
	}

	// ── Projects ──────────────────────────────────────────────────────────────

	// Counted from the start date, like Hackatime's project totals.
	const projectTotals = $derived.by(() => {
		const seconds: Record<string, number> = {};
		for (const d of fetchedDays ?? []) {
			if (isPreCutoff(d.date)) continue;
			for (const p of d.projects) {
				seconds[key(p.name)] = (seconds[key(p.name)] ?? 0) + p.effortSeconds;
			}
		}
		return projects
			.map((name) => ({ name, effortSeconds: seconds[key(name)] ?? 0 }))
			.sort((a, b) => b.effortSeconds - a.effortSeconds);
	});

	function selectProject(name: string) {
		selectedProject = selectedProject === name ? null : name;
	}

	// ── Days ──────────────────────────────────────────────────────────────────

	const ZERO: HindsightTime = {
		handsOnSeconds: 0,
		watchingSeconds: 0,
		effortSeconds: 0,
		unattendedSeconds: 0
	};

	function add(a: HindsightTime, b: HindsightTime): HindsightTime {
		return {
			handsOnSeconds: a.handsOnSeconds + b.handsOnSeconds,
			watchingSeconds: a.watchingSeconds + b.watchingSeconds,
			effortSeconds: a.effortSeconds + b.effortSeconds,
			unattendedSeconds: a.unattendedSeconds + b.unattendedSeconds
		};
	}

	// Days with time on the selected projects, newest first like the Hackatime
	// list, with their totals narrowed to the selection.
	const days = $derived(
		(fetchedDays ?? [])
			.map((d): HindsightDay => {
				const kept = d.projects.filter(
					(p) => !selectedProject || key(p.name) === key(selectedProject)
				);
				return { ...d, projects: kept, total: kept.reduce(add, ZERO) };
			})
			.filter((d) => d.total.effortSeconds + d.total.unattendedSeconds > 0)
			.sort((a, b) => b.date.localeCompare(a.date))
	);

	const longestDaySeconds = $derived(Math.max(0, ...days.map((d) => d.total.effortSeconds)));

	const monthGroups = $derived.by(() => {
		const groups: { ym: string; days: HindsightDay[] }[] = [];
		for (const day of days) {
			const ym = day.date.slice(0, 7);
			if (groups.at(-1)?.ym !== ym) groups.push({ ym, days: [] });
			groups.at(-1)!.days.push(day);
		}
		return groups;
	});

	function isPreCutoff(date: string): boolean {
		return !!startDate && date < startDate;
	}

	// The newest day before the cutoff: the divider goes just left of it.
	const cutoffBoundaryDate = $derived(days.find((d) => isPreCutoff(d.date))?.date ?? null);

	const cutoffTitle = $derived(
		startDate
			? `Program start (${formatDateLabel(startDate)}) — time before this date doesn't count toward hour totals`
			: ''
	);

	// Opens on the submission day when it has time, else the newest day.
	$effect(() => {
		if (days.length === 0 || (currentDate && days.some((d) => d.date === currentDate))) return;
		currentDate = days.some((d) => d.date === defaultDate) ? defaultDate! : days[0].date;
	});

	const selectedDay = $derived(days.find((d) => d.date === currentDate) ?? null);

	// ── Shares ────────────────────────────────────────────────────────────────

	// Each value's share of the total, leaving out the ones with no time.
	function shareOf(seconds: Record<string, number>): Record<string, number> {
		const total = Object.values(seconds).reduce((sum, s) => sum + s, 0);
		if (total === 0) return {};
		return Object.fromEntries(
			Object.entries(seconds)
				.filter(([, s]) => s > 0)
				.map(([name, s]) => [name, s / total])
		);
	}

	function shares(total: HindsightTime, byProject: HindsightDay['projects']) {
		const effort: Record<string, number> = {};
		const languages: Record<string, number> = {};
		for (const p of byProject) {
			effort[p.name] = (effort[p.name] ?? 0) + p.effortSeconds;
			for (const [language, s] of Object.entries(p.languages)) {
				languages[language] = (languages[language] ?? 0) + s;
			}
		}
		return {
			language: shareOf(languages),
			time: shareOf({
				'Hands-on': total.handsOnSeconds,
				Watching: total.watchingSeconds,
				'Unattended (not counted)': total.unattendedSeconds
			}),
			project: shareOf(effort)
		};
	}

	const dayShares = $derived(selectedDay ? shares(selectedDay.total, selectedDay.projects) : null);
	const allTimeShares = $derived(
		days.length > 0
			? shares(
					days.map((d) => d.total).reduce(add, ZERO),
					days.flatMap((d) => d.projects)
				)
			: null
	);

	// ── Day markers ───────────────────────────────────────────────────────────

	interface Pill {
		type: PillType;
		lines: string[];
	}

	// Review events move to the first day with time on or after them, as in the
	// Hackatime list.
	const dayPills = $derived.by(() => {
		const ascending = days.map((d) => d.date).reverse();
		const out: Record<string, Pill[]> = {};
		if (ascending.length === 0) return out;

		const byDay: Record<string, Partial<Record<PillType, string[]>>> = {};
		for (const m of markers) {
			if (!(m.type in PILLS)) continue;
			const type = m.type as PillType;
			const date = dayFormat.format(new Date(m.timestamp));
			const target = ascending.find((d) => d >= date) ?? ascending.at(-1)!;
			((byDay[target] ??= {})[type] ??= []).push(
				m.subtitle ? `${m.title}: ${m.subtitle}` : m.title
			);
		}

		for (const [date, groups] of Object.entries(byDay)) {
			out[date] = PILL_ORDER.filter((t) => groups[t]).map((type) => ({
				type,
				lines: groups[type]!
			}));
		}
		return out;
	});
</script>

<div
	class="border border-border-card rounded-card shadow-card overflow-hidden flex flex-col h-full {className}"
>
	<div class="flex items-center px-6 max-md:px-4 py-4 border-b border-border-card">
		<div class="flex items-center gap-2.5">
			<History size={18} class="text-text-secondary" />
			<div class="flex flex-col gap-0.5">
				<h2 class="font-bold text-[15px] text-text-primary tracking-[-0.45px]">
					Hindsight Details
				</h2>
				<p class="text-[12px] text-text-secondary tracking-[-0.24px] flex items-center gap-1.5">
					{#if days.length > 0}
						{days.length} active day{days.length === 1 ? '' : 's'}
					{:else if !loading}
						No data
					{/if}
					{#if loading}
						<LoaderCircle size={12} class="animate-spin text-text-tertiary" />
					{/if}
				</p>
			</div>
		</div>
	</div>

	<div
		class="flex max-md:flex-col items-center max-md:items-stretch justify-between max-md:gap-2 px-6 max-md:px-4 py-2.5 border-b border-border-card bg-surface/30"
	>
		<div class="flex items-center gap-2 min-w-0">
			<FolderCode size={14} class="text-text-tertiary shrink-0" />
			<span class="text-[12px] text-text-tertiary shrink-0">Projects:</span>
			<div class="flex flex-wrap gap-1.5 min-w-0">
				{#each projectTotals as proj (proj.name)}
					<button
						class="text-[12px] font-medium rounded-tag px-2 py-0.5 truncate cursor-pointer transition-colors
							{selectedProject === proj.name
							? 'text-accent bg-accent-bg border border-accent'
							: 'text-text-primary bg-page border border-border-card hover:border-accent/50'}"
						onclick={() => selectProject(proj.name)}
					>
						{proj.name}
						<span
							class="{selectedProject === proj.name
								? 'text-accent/70'
								: 'text-text-tertiary'} font-normal">{formatHours(proj.effortSeconds)}</span
						>
					</button>
				{/each}
			</div>
		</div>
		<div class="flex items-center shrink-0 ml-4 max-md:ml-0">
			<button
				class="flex items-center gap-1 text-[11px] px-2 py-1 rounded-tag cursor-pointer transition-colors shrink-0 bg-page border border-border-card text-text-secondary hover:text-text-primary disabled:opacity-50 disabled:cursor-default"
				onclick={() => refreshNonce++}
				disabled={loading}
				title="Fetch the latest from Hindsight"
			>
				<RefreshCw size={12} class={loading ? 'animate-spin' : ''} />
				Refresh data
			</button>
		</div>
	</div>

	{#snippet cutoffDivider()}
		<div class="relative flex items-center shrink-0 px-1" title={cutoffTitle}>
			<div class="self-stretch border-l-2 border-dashed" style="border-color: #f59e0b"></div>
			<div
				class="absolute left-1/2 -translate-x-1/2 -top-1.5 z-10 flex items-center rounded-full h-3.5 px-1.5 shadow-sm ring-1 ring-page/40"
				style="background-color: #f59e0b"
			>
				<CalendarOff size={9} color="white" strokeWidth={2.5} />
			</div>
		</div>
	{/snippet}

	{#snippet markerPills(date: string)}
		{#if dayPills[date]}
			<div class="absolute left-1/2 -translate-x-1/2 -top-1.5 z-10 flex items-center gap-0.5">
				{#each dayPills[date] as pill (pill.type)}
					{@const Icon = PILLS[pill.type].icon}
					<div
						class="flex items-center gap-1 rounded-full h-3.5 px-1.5 shadow-sm cursor-default ring-1 ring-page/40"
						style="background-color: {PILLS[pill.type].color}"
						title={pill.lines.join('\n')}
					>
						<Icon size={9} color="white" strokeWidth={2.5} />
						{#if pill.lines.length > 1}
							<span class="text-[8px] font-bold text-white leading-none">{pill.lines.length}</span>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	{/snippet}

	<!-- Fixed height (set by the review page): on desktop the days and the
	     breakdown scroll separately; stacked on mobile, they scroll as one. -->
	<div
		class="flex-1 min-h-0 flex max-md:flex-col max-md:overflow-y-auto scrollbar-thin border-b border-border-card"
	>
		<div class="flex-1 min-w-0 md:min-h-0 flex flex-col">
			<TabBar {tabs} active={activeTab} onchange={(id) => (activeTab = id)} />
			<div
				class="flex-1 md:min-h-0 md:overflow-y-auto scrollbar-thin flex flex-col gap-5 px-6 max-md:px-4 py-4 bg-surface/20"
			>
				{#if error && error.status !== 404}
					<div
						class="border border-check-fail/30 bg-check-fail/5 rounded-section px-4 py-3 text-sm text-check-fail"
					>
						{error.message}
					</div>
				{:else if days.length > 0 && activeTab === 'calendar'}
					<ActivityCalendar
						days={days.map((d) => ({ date: d.date, totalSeconds: d.total.effortSeconds }))}
						cutoffDate={startDate}
						formatTime={formatDuration}
						selected={currentDate ?? undefined}
						onselect={(date) => (currentDate = date)}
					/>
				{:else if days.length > 0}
					{#each monthGroups as group (group.ym)}
						<div class="flex flex-col gap-1.5">
							<div class="text-[10px] font-bold text-text-tertiary uppercase tracking-wide px-1">
								{monthLabel(group.ym)}
							</div>
							<div class="flex flex-wrap gap-x-1.5 gap-y-3">
								{#each group.days as day (day.date)}
									{#if day.date === cutoffBoundaryDate}
										{@render cutoffDivider()}
									{/if}
									<div class="relative shrink-0">
										<button
											class="flex flex-col gap-0.5 rounded-section p-1 w-[140px] cursor-pointer transition-all border
											{day.date === currentDate
												? 'border-accent bg-accent-bg ring-1 ring-accent'
												: 'border-transparent hover:border-border-card hover:bg-surface/50'}
											{isPreCutoff(day.date) && day.date !== currentDate ? 'opacity-45' : ''}"
											title={isPreCutoff(day.date)
												? "Before the program's start date — doesn't count toward totals"
												: undefined}
											onclick={() => (currentDate = day.date)}
										>
											<div
												class="w-full aspect-[4/1] bg-surface rounded-tag flex items-end overflow-hidden"
											>
												<div
													class="w-full bg-accent/40"
													style="height: {longestDaySeconds > 0
														? Math.max(4, (day.total.effortSeconds / longestDaySeconds) * 100)
														: 4}%"
												></div>
											</div>
											<div class="flex items-center justify-between px-0.5">
												<span class="text-[10px] text-text-secondary">
													{new Date(day.date + 'T12:00:00Z').toLocaleDateString('en-US', {
														month: 'short',
														day: 'numeric',
														timeZone: 'UTC'
													})}
												</span>
												<span class="text-[10px] font-mono text-text-tertiary">
													{formatDuration(day.total.effortSeconds)}
												</span>
											</div>
										</button>
										{@render markerPills(day.date)}
									</div>
								{/each}
							</div>
						</div>
					{/each}
				{:else if loading}
					<div class="flex flex-wrap gap-1.5">
						<!-- eslint-disable-next-line @typescript-eslint/no-unused-vars -->
						{#each Array(6) as _, i (i)}
							<div class="animate-pulse w-[140px] shrink-0">
								<div class="w-full aspect-[4/1] bg-surface rounded-tag"></div>
								<div class="flex justify-between mt-1 px-0.5">
									<div class="h-2.5 w-10 bg-surface rounded"></div>
									<div class="h-2.5 w-6 bg-surface rounded"></div>
								</div>
							</div>
						{/each}
					</div>
				{:else}
					<div class="py-4 text-[12px] text-text-tertiary text-center">
						{error?.message ?? 'No activity found for these projects.'}
					</div>
				{/if}
			</div>
		</div>
		<aside
			class="w-[340px] max-md:w-auto shrink-0 md:overflow-y-auto scrollbar-thin border-l max-md:border-l-0 max-md:border-t border-border-card"
		>
			<HackatimeShares
				dayLabel={selectedDay ? formatDateLabel(selectedDay.date) : null}
				day={dayShares}
				allTime={allTimeShares}
				sections={SHARE_SECTIONS}
			/>
		</aside>
	</div>
	<p
		class="flex items-start gap-1.5 px-6 max-md:px-4 py-2.5 text-[11px] text-text-tertiary leading-snug"
	>
		<Info size={12} class="shrink-0 mt-px" />
		<span>Effort is Hands-on plus Watching. Unattended agent time is shown but never counted.</span>
	</p>
</div>
