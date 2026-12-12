/**
 * Date helpers for the export routes. Windows are given as London
 * calendar days and turned into UTC instants here.
 */

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isYmd(s) {
	return typeof s === "string" && YMD_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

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

/** The UTC instant of midnight in London on `ymd`. */
export function londonMidnight(ymd) {
	const guess = Date.parse(`${ymd}T00:00:00Z`);
	return new Date(guess - londonOffsetMs(new Date(guess)));
}

/** Today's date in London as YYYY-MM-DD. */
export function todayLondon(now = new Date()) {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "Europe/London",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
}

/** `ymd` plus `days` calendar days. */
export function addDays(ymd, days) {
	const d = new Date(`${ymd}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (both YYYY-MM-DD). */
export function daysBetween(a, b) {
	return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}
