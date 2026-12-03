import type { CheckDefinition } from '../types.js';

// Hindsight holds an account exactly when its trust level is red (banned).
export const HS1: CheckDefinition = {
	id: 'HS1',
	family: 'hindsight',
	description: 'Not Hindsight banned',
	severity: 'critical',
	async evaluate(ctx) {
		if (!ctx.hindsight) {
			return {
				pass: true,
				summary: 'Skipped: no Hindsight data available',
				details: { skipped: true }
			};
		}

		if (ctx.hindsight.held) {
			return {
				pass: false,
				summary: 'User Hindsight trust level is red (banned)',
				details: { userId: ctx.hindsight.userId, held: true }
			};
		}

		return {
			pass: true,
			summary: 'User is not banned on Hindsight',
			details: { userId: ctx.hindsight.userId, held: false }
		};
	}
};
