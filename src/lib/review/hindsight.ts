/**
 * A project's time on Hindsight, as the review page shows it. Hindsight
 * credits time by the minute: Hands-on (typing, prompting) and Watching (an
 * agent working while the author follows along) add up to Effort, the time
 * that counts. Unattended agent time is shown but never counted.
 */
export interface HindsightTime {
	handsOnSeconds: number;
	watchingSeconds: number;
	/** Hands-on plus Watching: the time that counts. */
	effortSeconds: number;
	/** Agents working while nobody watched. Never counted. */
	unattendedSeconds: number;
}

export interface HindsightProjectTime extends HindsightTime {
	/** As the program spelled it. */
	name: string;
	/** False when the author has no Hindsight project by that name. */
	found: boolean;
}

export interface HindsightTimeReport {
	/** The author's Hindsight user id. */
	userId: string;
	/** Hindsight holds the account: its trust level is red (banned). */
	held: boolean;
	total: HindsightTime;
	projects: HindsightProjectTime[];
}

/**
 * The review page's Hindsight section; null when the project links no
 * Hindsight projects or Sidekick has no Hindsight key.
 */
export type HindsightSection =
	| { status: 'ok'; report: HindsightTimeReport }
	| { status: 'no_account' }
	| { status: 'unavailable' };

/** One day of the author's time, in their zone. */
export interface HindsightDay {
	/** YYYY-MM-DD. */
	date: string;
	total: HindsightTime;
	projects: (HindsightTime & {
		name: string;
		/** Estimated seconds of effort per language. */
		languages: Record<string, number>;
	})[];
}
