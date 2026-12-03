import { json, error } from '@sveltejs/kit';
import { db } from '$lib/server/db.js';
import { requirePermission } from '$lib/server/rbac.js';
import { ProtocolClient, ProtocolError } from '$lib/server/protocol/client.js';
import { HindsightError, loadHindsightDays } from '$lib/server/integrations/hindsight.js';
import { createLogger } from '$lib/server/logger.js';
import type { RequestHandler } from './$types.js';

const logger = createLogger('api:hindsight');

// The project's Hindsight time day by day, for the review page's day list. Who
// to read and which projects come from the program's own project detail, never
// from the caller, so a reviewer only ever sees time for projects they review.
export const GET: RequestHandler = async ({ params, url, locals }) => {
	const user = locals.user;
	if (!user) throw error(401);

	await requirePermission(user.id, params.programId, 'canViewReviews', {
		isSuperAdmin: user.isSuperAdmin
	});
	const tz = url.searchParams.get('tz') || 'UTC';

	const program = await db.program.findUniqueOrThrow({ where: { id: params.programId } });
	const client = new ProtocolClient(program.masterEndpoint, program.secretKey);

	let project;
	try {
		project = await client.fetchProjectDetail({ projectId: params.projectId });
	} catch (e) {
		if (e instanceof ProtocolError) {
			logger.warn('project lookup failed', { projectId: params.projectId, status: e.status });
			throw error(502, `Upstream error: ${e.displayMessage}`);
		}
		throw e;
	}

	let days;
	try {
		days = await loadHindsightDays(project, tz);
	} catch (e) {
		if (e instanceof HindsightError) {
			if (e.status === 404) throw error(404, 'No Hindsight account matches this author');
			throw error(502, `Hindsight: ${e.message}`);
		}
		// Error answers were logged as they arrived; log what never got one.
		logger.error('loading days failed', e);
		throw error(502, "Hindsight couldn't be reached");
	}
	if (!days) throw error(404, 'This project has no Hindsight time');
	return json({ days });
};
