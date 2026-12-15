import { Container } from "@/site/ui/container";
import { requireCurrentVenue } from "@/db/queries/venue";
import { listPublicCalendarItemsInRange } from "@/db/queries/calendar";
import { listChurchRooms } from "@/db/queries/church-bookings";
import { getChurchSession } from "@/lib/church/access";
import { PORTAL_TITLE, PortalHeader, PortalNav, portalGate } from "./_components/portal";
import ChurchCalendar from "./_components/church-calendar";

export const dynamic = "force-dynamic";

export const metadata = {
	title: PORTAL_TITLE,
	robots: { index: false, follow: false },
};

const VIEWS = new Set(["month", "week"]);
const YMD = /^\d{4}-\d{2}-\d{2}$/;

function parseYmd(s) {
	const [y, m, d] = s.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d));
}

function todayYmd() {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "Europe/London",
		year: "numeric", month: "2-digit", day: "2-digit",
	}).format(new Date());
}

function startOfWeekMonday(d) {
	const out = new Date(d);
	out.setUTCDate(out.getUTCDate() - ((out.getUTCDay() + 6) % 7));
	return out;
}

/** Same windows as the public calendar: a week, or the 6-week month grid. */
function windowFor(view, anchor) {
	const start = startOfWeekMonday(view === "week" ? anchor : new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1)));
	const end = new Date(start);
	end.setUTCDate(end.getUTCDate() + (view === "week" ? 7 : 42));
	return { start, end };
}

/**
 * The church portal's home: the full room calendar, so bookers can see
 * where there's space before they pick a time. Click an empty hour in
 * week view to start a booking there.
 */
export default async function AssembleCalendarPage({ searchParams }) {
	const ctx = await getChurchSession();
	const gate = portalGate(ctx);
	if (gate) return gate;

	const sp = await searchParams;
	const venue = await requireCurrentVenue();
	const view = VIEWS.has(sp?.view) ? sp.view : "month";
	const anchorYmd = typeof sp?.d === "string" && YMD.test(sp.d) ? sp.d : todayYmd();
	const roomIds = typeof sp?.r === "string" ? sp.r.split(",").filter(Boolean) : [];

	const { start, end } = windowFor(view, parseYmd(anchorYmd));
	const [rooms, items] = await Promise.all([
		listChurchRooms(venue.id),
		listPublicCalendarItemsInRange(venue.id, start, end, {
			roomIds: roomIds.length ? roomIds : undefined,
			audience: "church",
		}),
	]);

	return (
		<Container className="pt-10 pb-12 lg:pb-16 space-y-8">
			<PortalNav current="calendar" ctx={ctx} />
			<PortalHeader
				title="When the rooms are free"
				subtitle="Everything booked at The Assembly Rooms, church and otherwise. Click a free hour in week view to book it."
			/>
			<ChurchCalendar
				view={view}
				anchorYmd={anchorYmd}
				todayYmd={todayYmd()}
				rooms={rooms.map(({ id, name }) => ({ id, name }))}
				selectedRoomIds={roomIds}
				items={items.map((it) => ({
					...it,
					starts_at: new Date(it.starts_at).toISOString(),
					ends_at: new Date(it.ends_at).toISOString(),
				}))}
			/>
		</Container>
	);
}
