import Link from "next/link";
import { notFound } from "next/navigation";
import { Container } from "@/site/ui/container";
import { BackLink } from "@/site/ui/back-link";
import { requireCurrentVenue } from "@/db/queries/venue";
import { getChurchBooking } from "@/db/queries/church-bookings";
import { getChurchSession } from "@/lib/church/access";
import { expandRecurrence } from "@/lib/church-events/recurrence";
import { HORIZON_DAYS } from "@/lib/church/plan";
import { describeSchedule, formatDate, formatTimeRange, formatYmd, personName } from "@/lib/church/describe";
import { PORTAL_TITLE, PortalHeader, PortalNav, portalGate } from "../../_components/portal";
import BookingActions, { CancelDateButton } from "../../_components/booking-actions";

export const dynamic = "force-dynamic";

export const metadata = { title: PORTAL_TITLE, robots: { index: false, follow: false } };

export default async function ChurchBookingPage({ params }) {
	const { id } = await params;
	const ctx = await getChurchSession();
	const gate = portalGate(ctx, `/assemble/bookings/${id}`);
	if (gate) return gate;

	const venue = await requireCurrentVenue();
	const booking = await getChurchBooking(venue.id, id);
	if (!booking) notFound();

	const now = new Date();
	const rule = booking.recurrence_rule;
	const upcoming = rule
		? expandRecurrence(rule, { from: now, until: new Date(now.getTime() + HORIZON_DAYS * 86400000) })
		: booking.ends_at > now
			? [{ starts_at: booking.starts_at, ends_at: booking.ends_at, ymd: null }]
			: [];
	const skipped = (rule?.skip_dates ?? []).filter((d) => d >= now.toISOString().slice(0, 10));

	const rows = [
		["When", describeSchedule(booking)],
		["Rooms", booking.rooms.map((r) => r.name).join(", ") || "All rooms"],
		["Running it", [booking.contact_name, booking.contact_email].filter(Boolean).join(" · ")],
		["Booked by", personName(booking.booked_by)],
		["Notes", booking.notes],
	].filter(([, v]) => v);

	return (
		<Container className="pt-10 pb-12 lg:pb-16 space-y-8 max-w-3xl">
			<PortalNav current="bookings" ctx={ctx} />
			<BackLink href="/assemble/bookings">All church bookings</BackLink>
			<div className="flex flex-wrap items-end justify-between gap-4">
				<PortalHeader title={booking.reason} />
				{upcoming.length > 0 && <BookingActions id={booking.id} recurring={!!rule} />}
			</div>

			<dl className="rounded-xl border border-foreground/10 bg-card p-6 grid gap-3 sm:grid-cols-[140px_1fr] text-sm">
				{rows.map(([k, v]) => (
					<div key={k} className="contents">
						<dt className="text-muted-foreground">{k}</dt>
						<dd className="whitespace-pre-line">{v}</dd>
					</div>
				))}
			</dl>

			<section className="space-y-3">
				<h2 className="font-medium">
					{upcoming.length === 0
						? "No dates left"
						: rule
							? `Upcoming dates (next ${Math.round(HORIZON_DAYS / 30)} months)`
							: "Date"}
				</h2>
				{upcoming.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						This booking has no dates from today on. <Link href="/assemble/new" className="underline">Make a new booking</Link>.
					</p>
				) : (
					<ul className="divide-y rounded-xl border border-foreground/10 bg-card text-sm">
						{upcoming.map((o) => (
							<li key={o.starts_at.toISOString()} className="flex items-center justify-between gap-3 px-4 py-2.5">
								<span>
									{formatDate(o.starts_at)}, {formatTimeRange(o.starts_at, o.ends_at)}
								</span>
								{rule && upcoming.length > 1 && <CancelDateButton id={booking.id} ymd={o.ymd} />}
							</li>
						))}
					</ul>
				)}
			</section>

			{skipped.length > 0 && (
				<section className="space-y-2">
					<h2 className="font-medium">Not booked</h2>
					<p className="text-sm text-muted-foreground">
						Cancelled, or already taken when this was booked: {skipped.map(formatYmd).join(", ")}.
					</p>
				</section>
			)}
		</Container>
	);
}
