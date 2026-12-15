/**
 * Church-portal roles. Bookers see the whole calendar and can make, change
 * and cancel any church booking; church admins can also add and remove
 * church users. Kept apart from access.js so queries can use the keys
 * without pulling in the auth stack.
 */
export const CHURCH_ROLE_KEYS = ["church_admin", "church_booker"];

export const CHURCH_ROLES = [
	{
		key: "church_admin",
		name: "Church admin",
		description: "Church booking portal (/assemble): book rooms and manage church users.",
	},
	{
		key: "church_booker",
		name: "Church booker",
		description: "Church booking portal (/assemble): book rooms for church use.",
	},
];
