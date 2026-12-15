import { redirect } from "next/navigation";
import { Container } from "@/site/ui/container";
import { listChurchUsers } from "@/db/queries/church-bookings";
import { getChurchSession } from "@/lib/church/access";
import { PORTAL_TITLE, PortalHeader, PortalNav, portalGate } from "../_components/portal";
import PeopleManager from "../_components/people-manager";

export const dynamic = "force-dynamic";

export const metadata = { title: PORTAL_TITLE, robots: { index: false, follow: false } };

/** Church admins add, promote and remove church bookers here. */
export default async function ChurchPeoplePage() {
	const ctx = await getChurchSession();
	const gate = portalGate(ctx, "/assemble/people");
	if (gate) return gate;
	if (!ctx.canManage) redirect("/assemble");

	const people = await listChurchUsers();

	return (
		<Container className="pt-10 pb-12 lg:pb-16 space-y-8 max-w-3xl">
			<PortalNav current="people" ctx={ctx} />
			<PortalHeader
				title="Who can book"
				subtitle="Bookers can see the calendar and make, change or cancel any church booking. Church admins can also manage this list."
			/>
			<PeopleManager people={people} currentUserId={ctx.user.id} />
		</Container>
	);
}
