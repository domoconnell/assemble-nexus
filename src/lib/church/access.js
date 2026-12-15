import { redirect } from "next/navigation";
import { db } from "@/db/index.js";
import { role } from "@/db/schema/entities/role.js";
import { getServerSession } from "@/utils/auth/server-guard.js";
import { getUserAccess } from "@/utils/auth/rbac.js";
import { CHURCH_ROLES } from "./roles.js";

/**
 * Who can use the /assemble church portal. Nexus admins count as church
 * admins, so the venue team never needs a second role to help out.
 */
export { CHURCH_ROLE_KEYS } from "./roles.js";

/**
 * Make sure the church roles exist. Roles are otherwise only created by
 * the seed script, which isn't run against production.
 */
export async function ensureChurchRoles() {
	await db.insert(role).values(CHURCH_ROLES).onConflictDoNothing({ target: role.key });
}

export function churchAccessFrom(roles) {
	const isAdmin = roles.includes("admin");
	const canManage = isAdmin || roles.includes("church_admin");
	return { canBook: canManage || roles.includes("church_booker"), canManage };
}

/**
 * The signed-in user and what they can do in the portal, or null when
 * nobody is signed in. Pages use this to choose between the sign-in form,
 * a "no access" message and the portal itself.
 */
export async function getChurchSession() {
	const session = await getServerSession();
	if (!session?.user) return null;
	const { roles } = await getUserAccess(session.user.id);
	return { session, user: session.user, ...churchAccessFrom(roles) };
}

/**
 * Gate for portal server actions and sub-pages. Bounces anyone without a
 * session to the portal's sign-in, and anyone without the role to it too
 * (where they see the no-access message).
 */
export async function requireChurchBooker({ manage = false } = {}) {
	const ctx = await getChurchSession();
	if (!ctx || !ctx.canBook || (manage && !ctx.canManage)) redirect("/assemble");
	return ctx;
}
