import Link from "next/link";
import { Container } from "@/site/ui/container";
import { requireCurrentVenue } from "@/db/queries/venue";
import { listChurchBookings } from "@/db/queries/church-bookings";
import { getChurchSession } from "@/lib/church/access";
import { describeSchedule, formatDate, formatTimeRange, personName } from "@/lib/church/describe";
import { PORTAL_TITLE, PortalHeader, PortalNav, portalGate } from "../_components/portal";

export const dynamic = "force-dynamic";

export const metadata = { title: PORTAL_TITLE, robots: { index: false, follow: false } };

/** Every church booking with a date still to come, soonest first. */
export default async function ChurchBookingsPage() {
	const ctx = await getChurchSession();
	const gate = portalGate(ctx, "/assemble/bookings");
	if (gate) return gate;

	const venue = await requireCurrentVenue();
	const bookings = await listChurchBookings(venue.id);

	return (
		<Container className="pt-10 pb-12 lg:pb-16 space-y-8">
			<PortalNav current="bookings" ctx={ctx} />
			<PortalHeader title="Church bookings" subtitle="Everything the church has booked from today on." />

			{bookings.length === 0 ? (
				<div className="rounded-xl border border-foreground/10 bg-card p-10 text-center space-y-2">
					<h2 className="font-display text-2xl tracking-tight">Nothing booked yet.</h2>
					<p className="text-muted-foreground">
						Find a free slot on the <Link href="/assemble" className="underline">calendar</Link> to make the first booking.
					</p>
				</div>
			) : (
				<ul className="divide-y rounded-xl border border-foreground/10 bg-card">
					{bookings.map((b) => (
						<li key={b.id}>
							<Link href={`/assemble/bookings/${b.id}`} className="flex flex-wrap items-start justify-between gap-3 p-5 hover:bg-accent/40">
								<div className="min-w-0 space-y-1">
									<div className="font-medium">{b.reason}</div>
									<div className="text-sm text-muted-foreground">{describeSchedule(b)}</div>
									<div className="text-xs text-muted-foreground">
										{b.rooms.map((r) => r.name).join(", ") || "All rooms"}
										{b.booked_by && ` · booked by ${personName(b.booked_by)}`}
									</div>
								</div>
								<div className="text-right text-sm">
									<div className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">Next</div>
									<div>{formatDate(b.next_starts_at)}</div>
									<div className="text-muted-foreground">{formatTimeRange(b.next_starts_at, b.next_ends_at)}</div>
								</div>
							</Link>
						</li>
					))}
				</ul>
			)}
		</Container>
	);
}
