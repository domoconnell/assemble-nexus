/**
 * Plain-English descriptions of church bookings, shared by the portal
 * pages and the confirmation emails so both say the same thing.
 */

const DAY_NAMES = { MO: "Monday", TU: "Tuesday", WE: "Wednesday", TH: "Thursday", FR: "Friday", SA: "Saturday", SU: "Sunday" };
const DAY_ORDER = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

const dateFmt = new Intl.DateTimeFormat("en-GB", {
	weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London",
});
const ymdFmt = new Intl.DateTimeFormat("en-GB", {
	weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const timeFmt = new Intl.DateTimeFormat("en-GB", {
	hour: "2-digit", minute: "2-digit", timeZone: "Europe/London",
});

export function formatDate(d) {
	return dateFmt.format(new Date(d));
}

/** A YYYY-MM-DD date as "Tue 5 Jan 2027". */
export function formatYmd(ymd) {
	return ymdFmt.format(new Date(`${ymd}T00:00:00Z`));
}

export function formatTimeRange(start, end) {
	return `${timeFmt.format(new Date(start))}–${timeFmt.format(new Date(end))}`;
}

function joinDays(keys) {
	const names = DAY_ORDER.filter((k) => keys.includes(k)).map((k) => DAY_NAMES[k]);
	if (names.length <= 1) return names[0] ?? "";
	return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * "Every Tuesday, 19:00–21:00, from Tue 5 Jan 2027" and the like, for a
 * booking row (`recurrence_rule` or `starts_at`/`ends_at`).
 */
export function describeSchedule(b) {
	const rule = b.recurrence_rule;
	if (!rule) return `${formatDate(b.starts_at)}, ${formatTimeRange(b.starts_at, b.ends_at)}`;
	const times = `${rule.time_start}–${rule.time_end}`;
	if (rule.kind === "weekly") {
		const until = rule.ends_on ? ` until ${formatYmd(rule.ends_on)}` : "";
		return `Every ${joinDays(rule.by_weekday ?? [])}, ${times}, from ${formatYmd(rule.starts_on)}${until}`;
	}
	const until = rule.ends_on ? ` (cancelled after ${formatYmd(rule.ends_on)})` : "";
	return `${rule.weeks} ${rule.weeks === 1 ? "week" : "weeks"} of ${DAY_NAMES[rule.weekday]}s, ${times}, from ${formatYmd(rule.starts_on)}${until}`;
}

export function personName(p) {
	if (!p) return "";
	return [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "";
}

const partsFmt = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Europe/London", hour12: false,
	year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

/** London `{ ymd, hm }` of an instant, for filling the booking form. */
export function londonParts(d) {
	const p = Object.fromEntries(partsFmt.formatToParts(new Date(d)).map((x) => [x.type, x.value]));
	return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour === "24" ? "00" : p.hour}:${p.minute}` };
}

/** The booking form's initial values for a stored church booking. */
export function formValuesFor(b) {
	const base = {
		id: b.id,
		reason: b.reason,
		notes: b.notes ?? "",
		contact_name: b.contact_name ?? "",
		contact_email: b.contact_email ?? "",
		room_ids: b.rooms.map((r) => r.id),
	};
	const rule = b.recurrence_rule;
	if (!rule) {
		const s = londonParts(b.starts_at);
		return { ...base, repeat: "none", date: s.ymd, time_start: s.hm, time_end: londonParts(b.ends_at).hm };
	}
	const common = { ...base, date: rule.starts_on, time_start: rule.time_start, time_end: rule.time_end };
	if (rule.kind === "weekly") {
		return { ...common, repeat: "weekly", by_weekday: rule.by_weekday ?? [], ends_on: rule.ends_on ?? "" };
	}
	return { ...common, repeat: "weeks", weeks: rule.weeks };
}
