import { expandRecurrence, londonWallClock } from "@/lib/church-events/recurrence.js";

/**
 * How far ahead an open-ended church series is checked for clashes, and
 * how far ahead the portal lists its dates. Commercial bookings further
 * out than this are rare; anything booked later is itself checked against
 * the church series, so it can't land on top of one.
 */
export const HORIZON_DAYS = 365;

const WEEKDAY_KEYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** The weekday key ("MO"…) of a YYYY-MM-DD date. */
export function weekdayOf(ymd) {
	return WEEKDAY_KEYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()];
}

/**
 * Turn what the portal form asks for into the recurrence rule stored on
 * the church blockout, or null for a one-off.
 *
 *   { repeat: "none" | "weekly" | "weeks", date, time_start, time_end,
 *     by_weekday?, ends_on?, weeks? }
 *
 * "weekly" defaults to the weekday of `date` when no days are ticked;
 * "weeks" is a fixed run on the weekday of `date`.
 */
export function ruleFromRequest(req, { skipDates = [] } = {}) {
	if (req.repeat === "none") return null;
	const skip = skipDates.length ? { skip_dates: [...skipDates].sort() } : {};
	if (req.repeat === "weekly") {
		const days = req.by_weekday?.length ? req.by_weekday : [weekdayOf(req.date)];
		return {
			kind: "weekly",
			by_weekday: WEEKDAY_KEYS.filter((k) => days.includes(k)),
			time_start: req.time_start,
			time_end: req.time_end,
			starts_on: req.date,
			ends_on: req.ends_on || null,
			...skip,
		};
	}
	return {
		kind: "run",
		weekday: weekdayOf(req.date),
		time_start: req.time_start,
		time_end: req.time_end,
		starts_on: req.date,
		weeks: Number(req.weeks),
		...skip,
	};
}

/**
 * Every occurrence a request (or stored rule) produces between `from` and
 * `until`, as `{ starts_at, ends_at, ymd }`.
 */
export function occurrencesFor(req, { from, until }) {
	if (req.repeat === "none") {
		const day = new Date(`${req.date}T00:00:00Z`);
		const starts_at = londonWallClock(day, req.time_start);
		if (starts_at < from || starts_at > until) return [];
		return [{ starts_at, ends_at: londonWallClock(day, req.time_end), ymd: req.date }];
	}
	return expandRecurrence(ruleFromRequest(req), { from, until });
}

/**
 * Check each occurrence against the busy intervals for the chosen rooms.
 *
 * `busy` rows are `{ room_id, starts_at, ends_at, kind, label }`, with any
 * changeover buffer already applied by the loader. `room_id: null` means
 * the row blocks every room (a whole-venue closure). Returns the
 * occurrences with a `clashes` array each - empty when the slot is free.
 */
export function findClashes(occurrences, roomIds, busy) {
	const rooms = new Set(roomIds);
	const relevant = busy.filter((b) => b.room_id === null || rooms.has(b.room_id));
	return occurrences.map((occ) => {
		const clashes = [];
		const seen = new Set();
		for (const b of relevant) {
			if (!(b.starts_at < occ.ends_at && b.ends_at > occ.starts_at)) continue;
			const key = `${b.kind}|${b.label}|${b.room_id}`;
			if (seen.has(key)) continue;
			seen.add(key);
			clashes.push({ kind: b.kind, label: b.label, room_id: b.room_id });
		}
		return { ...occ, clashes };
	});
}
