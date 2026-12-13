import { requireExportToken, exportJson } from "@/lib/export/auth.js";
import { hirerName } from "@/lib/export/explain.js";
import { isYmd, londonMidnight, todayLondon, addDays, daysBetween } from "@/lib/export/dates.js";
import { requireCurrentVenue } from "@/db/queries/venue.js";
import {
	countPendingBookings,
	sumOutstandingBalances,
	listSegmentsInRange,
	listEventsInRange,
	listBookingsForAdmin,
} from "@/db/queries/bookings.js";
import { sumBookingIncomeForMonth } from "@/db/queries/finance.js";
import { loadBookingHirers, listTenancySessionsInRange, sessionValue } from "@/db/queries/export.js";
import { currentMonthLondon, resolveMonth } from "@/lib/finance/months.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WINDOW_DAYS = 62;
const iso = (d) => (d ? new Date(d).toISOString() : null);

/**
 * GET /api/export/bookings?from=YYYY-MM-DD&to=YYYY-MM-DD - what is
 * booked in the window (London days, `to` exclusive; default the next
 * fourteen days), what is pending and owed, and the latest bookings.
 * Hirers who are individuals are never named. See docs/export-api.md.
 */
export async function GET(request) {
	const denied = requireExportToken(request);
	if (denied) return denied;
	const venue = await requireCurrentVenue();

	const params = new URL(request.url).searchParams;
	const from = params.get("from") || todayLondon();
	const to = params.get("to") || addDays(from, 14);
	if (!isYmd(from) || !isYmd(to)) return exportJson(400, { error: "from and to must be YYYY-MM-DD" });
	const span = daysBetween(from, to);
	if (span <= 0) return exportJson(400, { error: "to must be after from" });
	if (span > MAX_WINDOW_DAYS) return exportJson(400, { error: `The window is at most ${MAX_WINDOW_DAYS} days` });

	const start = londonMidnight(from);
	const end = londonMidnight(to);
	const month = resolveMonth(currentMonthLondon().ym);

	const [pending_count, outstanding_minor, booking_income_minor, segments, events, all, sessions] =
		await Promise.all([
			countPendingBookings(venue.id),
			sumOutstandingBalances(venue.id),
			sumBookingIncomeForMonth(venue.id, month.monthStartDate, month.monthEndDate),
			listSegmentsInRange(venue.id, start, end),
			listEventsInRange(venue.id, start, end),
			listBookingsForAdmin(venue.id, { tab: "all" }),
			listTenancySessionsInRange(venue.id, start, end),
		]);
	const recent = all.slice(0, 10);
	const hirers = await loadBookingHirers([
		...segments.map((s) => s.booking_id),
		...recent.map((b) => b.id),
	]);

	// listEventsInRange returns one row per room an event uses.
	const eventsById = new Map();
	for (const e of events) {
		if (!eventsById.has(e.event_id)) {
			eventsById.set(e.event_id, { starts_at: iso(e.starts_at), title: e.title, status: e.status });
		}
	}

	return exportJson(200, {
		pending_count,
		outstanding_minor,
		month: { ym: month.ym, booking_income_minor },
		segments: segments.map((s) => ({
			starts_at: iso(s.starts_at),
			ends_at: iso(s.ends_at),
			room: s.room_name,
			booking_reference: s.booking_reference,
			status: s.booking_status,
			hirer: hirerName(hirers.get(s.booking_id)),
			booking_total_minor: hirers.get(s.booking_id)?.total_cents ?? null,
		})),
		sessions: sessions.map((s) => ({
			starts_at: iso(s.starts_at),
			ends_at: iso(s.ends_at),
			room: s.room_name,
			status: s.status,
			tenant: s.organisation_name || "Regular hire",
			value_minor: sessionValue(s),
			billing: s.billing_mode === "per_session" || s.billing_mode === "per_hour" ? "session" : "monthly",
		})),
		events: [...eventsById.values()],
		recent: recent.map((b) => ({
			reference: b.reference,
			status: b.status,
			total_minor: b.total_cents,
			submitted_at: iso(b.submitted_at),
			hirer: hirerName(hirers.get(b.id)),
		})),
	});
}
