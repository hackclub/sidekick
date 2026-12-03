import type { CheckDefinition } from '../types.js';

export const AT1: CheckDefinition = {
	id: 'AT1',
	family: 'airtable',
	description: 'Not double-dipped',
	severity: 'fail',
	async evaluate(ctx) {
		// Hindsight's Effort when Hindsight has the author's time, as in the hour
		// breakdown; it already leaves unattended agent time out, so it takes no AI
		// deduction. Otherwise Hackatime's time.
		const tracked = ctx.hindsight
			? { totalHours: ctx.hindsight.effortSeconds / 3600, aiHours: null }
			: ctx.hackatime
				? { totalHours: ctx.hackatime.totalSeconds / 3600, aiHours: ctx.hackatime.aiSeconds / 3600 }
				: null;

		if (!ctx.airtable || !tracked) {
			return {
				pass: true,
				summary: 'Skipped: missing Airtable data or tracked time',
				details: { skipped: true }
			};
		}

		if (ctx.airtable.totalPreviousHours <= 0) {
			return {
				pass: true,
				summary: 'No previous hours claimed'
			};
		}

		const { totalHours } = tracked;
		const aiHours = tracked.aiHours ?? 0;
		const netNewHours = totalHours - aiHours - ctx.airtable.totalPreviousHours;

		if (netNewHours <= 0) {
			const aiPart = tracked.aiHours === null ? '' : `, ${aiHours.toFixed(1)}h AI`;
			return {
				pass: false,
				summary: `All hours already claimed (${ctx.airtable.totalPreviousHours.toFixed(1)}h previous, ${totalHours.toFixed(1)}h total${aiPart})`,
				details: {
					totalHours,
					aiHours,
					previousHours: ctx.airtable.totalPreviousHours,
					netNewHours
				}
			};
		}

		return {
			pass: true,
			summary: `${netNewHours.toFixed(1)} net new hours available after deducting ${ctx.airtable.totalPreviousHours.toFixed(1)}h previous claims`,
			details: {
				totalHours,
				aiHours,
				previousHours: ctx.airtable.totalPreviousHours,
				netNewHours
			}
		};
	}
};
