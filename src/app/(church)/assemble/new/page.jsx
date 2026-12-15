import { Container } from "@/site/ui/container";
import { BackLink } from "@/site/ui/back-link";
import { requireCurrentVenue } from "@/db/queries/venue";
import { listChurchRooms } from "@/db/queries/church-bookings";
import { getChurchSession } from "@/lib/church/access";
import { PORTAL_TITLE, PortalHeader, PortalNav, portalGate } from "../_components/portal";
import BookingForm from "../_components/booking-form";

export const dynamic = "force-dynamic";

export const metadata = { title: PORTAL_TITLE, robots: { index: false, follow: false } };

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^\d{2}:\d{2}$/;

function plusHours(hm, n) {
	const [h, m] = hm.split(":").map(Number);
	return `${String(Math.min(23, h + n)).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** New church booking. `?date=&start=&room=` come from clicking the calendar. */
export default async function NewChurchBookingPage({ searchParams }) {
	const ctx = await getChurchSession();
	const gate = portalGate(ctx, "/assemble/new");
	if (gate) return gate;

	const sp = await searchParams;
	const venue = await requireCurrentVenue();
	const rooms = await listChurchRooms(venue.id);
	const date = typeof sp?.date === "string" && YMD.test(sp.date) ? sp.date : "";
	const start = typeof sp?.start === "string" && HM.test(sp.start) ? sp.start : "";
	const room = rooms.find((r) => r.id === sp?.room);

	return (
		<Container className="pt-10 pb-12 lg:pb-16 space-y-8 max-w-3xl">
			<PortalNav current="new" ctx={ctx} />
			<BackLink href="/assemble">Back to the calendar</BackLink>
			<PortalHeader
				title="Book a room"
				subtitle="No approval needed - once you confirm, the room is yours and everyone gets a confirmation email."
			/>
			<BookingForm
				rooms={rooms.map(({ id, name }) => ({ id, name }))}
				initial={{
					date,
					time_start: start,
					time_end: start ? plusHours(start, 2) : "",
					room_ids: room ? [room.id] : [],
				}}
			/>
		</Container>
	);
}
