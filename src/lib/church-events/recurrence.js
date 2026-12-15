/**
 * Expand a stored recurrence rule into discrete `{ starts_at, ends_at }`
 * occurrence pairs that fall inside a `[from, until)` window. Pure - no
 * DB, no side effects - so it's safe to call from any query layer.
 *
 * Supported rules (the same shape the church-event form writes):
 *   { kind: "weekly", by_weekday: ["SU"], time_start: "07:00",
 *     time_end: "14:00", starts_on: "YYYY-MM-DD", ends_on: null | "YYYY-MM-DD" }
 *   { kind: "run", weekday: "TU", time_start: "19:00", time_end: "21:00",
 *     weeks: 6, starts_on: "YYYY-MM-DD", ends_on?: "YYYY-MM-DD" }
 *
 * Either kind may carry `skip_dates: ["YYYY-MM-DD", …]` - single dates
 * cancelled out of the series (e.g. Christmas week), which every reader
 * (calendar, clash checks, portal) drops here so none of them can forget.
 * A run may also carry `ends_on`, set when its remaining weeks are cancelled.
 *
 * Times are London wall-clock: "08:00" is 08:00 in Europe/London in both
 * GMT and BST. (They were read as UTC until Dec 2026, which put summer
 * occurrences an hour late on the calendar.)
 *
 * Returning Date objects (not strings) so callers can do native time
 * comparisons against window bounds.
 */

const WEEKDAY_INDEX = {
	SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6,
};

export function expandRecurrence(rule, { from, until }) {
	if (!rule) return [];
	let out;
	if (rule.kind === "weekly") out = expandWeekly(rule, { from, until });
	else if (rule.kind === "run") out = expandRun(rule, { from, until });
	else return [];
	const skip = Array.isArray(rule.skip_dates) ? new Set(rule.skip_dates) : null;
	if (!skip || skip.size === 0) return out;
	return out.filter((o) => !skip.has(o.ymd));
}

/**
 * Offset (in ms) of Europe/London at the given moment. Positive in BST,
 * zero in GMT. Same approach as the tenancy schedule.
 */
function londonOffsetMs(at) {
	const parts = new Intl.DateTimeFormat("en", {
		timeZone: "Europe/London",
		timeZoneName: "longOffset",
	}).formatToParts(at);
	const value = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
	const m = value.match(/GMT([+-])(\d{2}):(\d{2})/);
	if (!m) return 0;
	return (m[1] === "+" ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3])) * 60 * 1000;
}

/**
 * The UTC instant at which London's clock reads `hm` on the calendar day
 * `day` (a UTC-midnight Date standing for that London date).
 */
export function londonWallClock(day, hm) {
	const [h, m] = String(hm || "00:00").split(":").map(Number);
	const guess = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h || 0, m || 0, 0);
	return new Date(guess - londonOffsetMs(new Date(guess)));
}

function ymdOf(day) {
	return day.toISOString().slice(0, 10);
}

function occurrence(day, rule) {
	return {
		starts_at: londonWallClock(day, rule.time_start),
		ends_at: londonWallClock(day, rule.time_end),
		ymd: ymdOf(day),
	};
}

function dayOf(ymd) {
	return new Date(`${ymd}T00:00:00Z`);
}

function expandWeekly(rule, { from, until }) {
	const targetWeekdays = new Set(
		(rule.by_weekday || []).map((w) => WEEKDAY_INDEX[w]).filter((n) => n !== undefined),
	);
	if (targetWeekdays.size === 0) return [];

	// Walk London calendar days from a day before the window (a BST
	// occurrence's UTC start can sit on the previous UTC day) and keep
	// the occurrences that start inside it, honouring starts_on/ends_on.
	const cursor = new Date(from);
	cursor.setUTCHours(0, 0, 0, 0);
	cursor.setUTCDate(cursor.getUTCDate() - 1);
	if (rule.starts_on) {
		const startsOn = dayOf(rule.starts_on);
		if (startsOn > cursor) cursor.setTime(startsOn.getTime());
	}
	const lastDay = rule.ends_on ? dayOf(rule.ends_on) : null;

	const out = [];
	while (cursor <= until && (!lastDay || cursor <= lastDay)) {
		if (targetWeekdays.has(cursor.getUTCDay())) {
			const occ = occurrence(cursor, rule);
			if (occ.starts_at >= from && occ.starts_at <= until) out.push(occ);
		}
		cursor.setUTCDate(cursor.getUTCDate() + 1);
	}
	return out;
}

function expandRun(rule, { from, until }) {
	const weekday = WEEKDAY_INDEX[rule.weekday];
	if (weekday === undefined || !rule.starts_on) return [];
	const weeks = Math.max(0, Math.min(104, Number(rule.weeks) || 0));
	const lastDay = rule.ends_on ? dayOf(rule.ends_on) : null;
	const cursor = dayOf(rule.starts_on);
	while (cursor.getUTCDay() !== weekday) {
		cursor.setUTCDate(cursor.getUTCDate() + 1);
	}
	const out = [];
	for (let i = 0; i < weeks; i++) {
		if (lastDay && cursor > lastDay) break;
		const occ = occurrence(cursor, rule);
		if (occ.starts_at >= from && occ.starts_at <= until) out.push(occ);
		cursor.setUTCDate(cursor.getUTCDate() + 7);
	}
	return out;
}
