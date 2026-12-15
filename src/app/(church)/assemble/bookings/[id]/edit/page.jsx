import { notFound } from "next/navigation";
import { Container } from "@/site/ui/container";
import { BackLink } from "@/site/ui/back-link";
import { requireCurrentVenue } from "@/db/queries/venue";
import { getChurchBooking, listChurchRooms } from "@/db/queries/church-bookings";
import { getChurchSession } from "@/lib/church/access";
import { formValuesFor } from "@/lib/church/describe";
import { PORTAL_TITLE, PortalHeader, PortalNav, portalGate } from "../../../_components/portal";
import BookingForm from "../../../_components/booking-form";

export const dynamic = "force-dynamic";

export const metadata = { title: PORTAL_TITLE, robots: { index: false, follow: false } };

export default async function EditChurchBookingPage({ params }) {
	const { id } = await params;
	const ctx = await getChurchSession();
	const gate = portalGate(ctx, `/assemble/bookings/${id}/edit`);
	if (gate) return gate;

	const venue = await requireCurrentVenue();
	const [booking, rooms] = await Promise.all([getChurchBooking(venue.id, id), listChurchRooms(venue.id)]);
	if (!booking) notFound();

	return (
		<Container className="pt-10 pb-12 lg:pb-16 space-y-8 max-w-3xl">
			<PortalNav current="bookings" ctx={ctx} />
			<BackLink href={`/assemble/bookings/${id}`}>Back to the booking</BackLink>
			<PortalHeader
				title={`Change ${booking.reason}`}
				subtitle="Changes apply to every date of the booking. Dates you've cancelled stay cancelled."
			/>
			<BookingForm rooms={rooms.map(({ id: roomId, name }) => ({ id: roomId, name }))} initial={formValuesFor(booking)} />
		</Container>
	);
}
