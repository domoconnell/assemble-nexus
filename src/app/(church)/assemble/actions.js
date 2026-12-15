"use server";

import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/index.js";
import { room_blockout } from "@/db/schema/entities/room_blockout.js";
import { room_blockout_room } from "@/db/schema/entities/room_blockout_room.js";
import { user } from "@/db/schema/entities/user.js";
import { role } from "@/db/schema/entities/role.js";
import { user_role } from "@/db/schema/entities/user_role.js";
import { requireCurrentVenue } from "@/db/queries/venue.js";
import { getChurchBooking, listBusyIntervals, listChurchRooms } from "@/db/queries/church-bookings.js";
import { expandRecurrence, londonWallClock } from "@/lib/church-events/recurrence.js";
import { HORIZON_DAYS, findClashes, occurrencesFor, ruleFromRequest } from "@/lib/church/plan.js";
import { CHURCH_ROLE_KEYS, ensureChurchRoles, requireChurchBooker } from "@/lib/church/access.js";
import { addDays, todayLondon } from "@/lib/export/dates.js";
import { formatDate, formatYmd } from "@/lib/church/describe.js";
import { findOrCreateUserForCustomer } from "@/utils/auth/account-linking.js";
import { sendChurchBookingEmail, sendChurchWelcomeEmail } from "@/utils/email/church-emails.js";

/*
 * Server actions for the /assemble church portal. Expected problems (a
 * clash, a bad date) come back as `{ error }` rather than being thrown:
 * Next replaces thrown messages with a generic one in production, and
 * these need to reach the booker word for word.
 */

const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Hm = z.string().regex(/^\d{2}:\d{2}$/);
const Weekday = z.enum(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);

const BookingSchema = z
	.object({
		id: z.string().uuid().optional(),
		reason: z.string().trim().min(1, "Say what the booking is for.").max(200),
		notes: z.string().trim().max(2000).optional().default(""),
		contact_name: z.string().trim().max(120).optional().default(""),
		contact_email: z.union([z.literal(""), z.string().trim().email("That contact email doesn't look right.")]).optional().default(""),
		room_ids: z.array(z.string().uuid()).min(1, "Pick at least one room."),
		repeat: z.enum(["none", "weekly", "weeks"]),
		date: Ymd,
		time_start: Hm,
		time_end: Hm,
		by_weekday: z.array(Weekday).optional().default([]),
		ends_on: z.union([z.literal(""), Ymd]).nullable().optional().default(""),
		weeks: z.coerce.number().int().min(1).max(104).optional().default(6),
	})
	.refine((b) => b.time_end > b.time_start, { message: "The end time must be after the start time.", path: ["time_end"] })
	.refine((b) => b.repeat !== "weekly" || !b.ends_on || b.ends_on >= b.date, {
		message: "The last date can't be before the first.",
		path: ["ends_on"],
	});

function parse(schema, input) {
	const r = schema.safeParse(input);
	if (r.success) return { data: r.data };
	return { error: r.error.issues[0]?.message || "Please check the form." };
}

function revalidateAll(id) {
	revalidatePath("/assemble");
	revalidatePath("/assemble/bookings");
	if (id) revalidatePath(`/assemble/bookings/${id}`);
	revalidatePath("/admin/church-events");
}

/**
 * Work out every date a request produces (from now to the horizon) and
 * whether each clashes. Shared by the preview and the save so what the
 * booker confirmed is what gets stored.
 */
async function plan(venueId, req, { excludeBlockoutId = null, keepSkips = [] } = {}) {
	const now = new Date();
	const until = new Date(now.getTime() + HORIZON_DAYS * 86400000);
	const rooms = await listChurchRooms(venueId);
	const roomName = new Map(rooms.map((r) => [r.id, r.name]));
	if (req.room_ids.some((id) => !roomName.has(id))) return { error: "One of those rooms doesn't exist." };

	const skipSet = new Set(keepSkips);
	const occurrences = occurrencesFor(req, { from: now, until }).filter((o) => !skipSet.has(o.ymd));
	if (occurrences.length === 0) {
		return { error: req.repeat === "none" ? "That time has already passed." : "That pattern doesn't produce any dates from today on." };
	}
	const busy = await listBusyIntervals(venueId, occurrences[0].starts_at, occurrences.at(-1).ends_at, { excludeBlockoutId });
	const checked = findClashes(occurrences, req.room_ids, busy).map((o) => ({
		...o,
		clashes: o.clashes.map((c) => ({ ...c, room_name: c.room_id ? roomName.get(c.room_id) ?? "" : "All rooms" })),
	}));
	return { occurrences: checked };
}

function clashReason(o) {
	return o.clashes.map((c) => `${c.room_name}: ${c.label}`).join("; ");
}

function serialise(occurrences) {
	return occurrences.map((o) => ({
		ymd: o.ymd,
		starts_at: o.starts_at.toISOString(),
		ends_at: o.ends_at.toISOString(),
		clashes: o.clashes,
	}));
}

/** Preview the dates a booking would make and which are already taken. */
export async function previewChurchBookingAction(input) {
	await requireChurchBooker();
	const venue = await requireCurrentVenue();
	const { data: req, error } = parse(BookingSchema, input);
	if (error) return { error };
	const existing = req.id ? await getChurchBooking(venue.id, req.id) : null;
	const result = await plan(venue.id, req, {
		excludeBlockoutId: req.id ?? null,
		keepSkips: existing?.recurrence_rule?.skip_dates ?? [],
	});
	if (result.error) return result;
	return { occurrences: serialise(result.occurrences), horizon_days: HORIZON_DAYS };
}

/**
 * The stored row for a request: a one-off keeps its own start/end; a
 * series carries the rule, with its first occurrence as start/end so it
 * sorts and displays like any other blockout.
 */
function rowFor(req, skipDates) {
	if (req.repeat === "none") {
		const day = new Date(`${req.date}T00:00:00Z`);
		return {
			starts_at: londonWallClock(day, req.time_start),
			ends_at: londonWallClock(day, req.time_end),
			recurrence_rule: null,
		};
	}
	const rule = ruleFromRequest(req, { skipDates });
	const from = new Date(Date.parse(`${req.date}T00:00:00Z`) - 86400000);
	const [first] = expandRecurrence({ ...rule, skip_dates: [] }, { from, until: new Date(from.getTime() + 400 * 86400000) });
	return { starts_at: first.starts_at, ends_at: first.ends_at, recurrence_rule: rule };
}

function upcomingOf(occurrences) {
	return occurrences.filter((o) => o.clashes.length === 0);
}

export async function createChurchBookingAction(input) {
	const ctx = await requireChurchBooker();
	const venue = await requireCurrentVenue();
	const { data: req, error } = parse(BookingSchema, input);
	if (error) return { error };
	if (req.date < todayLondon()) return { error: "Pick a date from today onwards." };

	const result = await plan(venue.id, req);
	if (result.error) return result;
	const clashing = result.occurrences.filter((o) => o.clashes.length > 0);
	if (req.repeat === "none" && clashing.length) {
		return { error: `That time is already taken (${clashReason(clashing[0])}).` };
	}
	if (clashing.length === result.occurrences.length) {
		return { error: "Every date in that pattern is already taken." };
	}

	const row = rowFor(req, clashing.map((o) => o.ymd));
	const [created] = await db
		.insert(room_blockout)
		.values({
			venue_id: venue.id,
			kind: "church",
			reason: req.reason,
			notes: req.notes || null,
			is_public: false,
			series_id: row.recurrence_rule ? randomUUID() : null,
			...row,
			contact_name: req.contact_name || null,
			contact_email: req.contact_email ? req.contact_email.toLowerCase() : null,
			created_by_user_id: ctx.user.id,
			booked_by_user_id: ctx.user.id,
		})
		.returning({ id: room_blockout.id });
	await db.insert(room_blockout_room).values(req.room_ids.map((room_id) => ({ blockout_id: created.id, room_id })));

	const booking = await getChurchBooking(venue.id, created.id);
	await sendChurchBookingEmail({
		kind: "confirmed",
		booking,
		actor: ctx.user,
		upcoming: upcomingOf(result.occurrences),
		skipped: clashing.map((o) => ({ ymd: o.ymd, reason: clashReason(o) })),
	});
	revalidateAll(created.id);
	return { id: created.id, skipped: clashing.length };
}

/**
 * Change a church booking - any field, including its pattern. Dates
 * cancelled earlier stay cancelled; dates the new pattern clashes on are
 * skipped like a new booking's. A one-off that now clashes is refused.
 */
export async function updateChurchBookingAction(input) {
	const ctx = await requireChurchBooker();
	const venue = await requireCurrentVenue();
	const { data: req, error } = parse(BookingSchema, input);
	if (error) return { error };
	if (!req.id) return { error: "Missing booking." };
	const existing = await getChurchBooking(venue.id, req.id);
	if (!existing) return { error: "That booking no longer exists." };

	const keepSkips = req.repeat === "none" ? [] : existing.recurrence_rule?.skip_dates ?? [];
	const result = await plan(venue.id, req, { excludeBlockoutId: existing.id, keepSkips });
	if (result.error) return result;
	const clashing = result.occurrences.filter((o) => o.clashes.length > 0);
	if (req.repeat === "none" && clashing.length) {
		return { error: `That time is already taken (${clashReason(clashing[0])}).` };
	}
	if (clashing.length === result.occurrences.length) {
		return { error: "Every date in that pattern is already taken." };
	}

	const row = rowFor(req, [...keepSkips, ...clashing.map((o) => o.ymd)]);
	await db
		.update(room_blockout)
		.set({
			reason: req.reason,
			notes: req.notes || null,
			...row,
			series_id: row.recurrence_rule ? existing.series_id ?? randomUUID() : null,
			contact_name: req.contact_name || null,
			contact_email: req.contact_email ? req.contact_email.toLowerCase() : null,
			booked_by_user_id: existing.booked_by_user_id ?? ctx.user.id,
		})
		.where(eq(room_blockout.id, existing.id));
	await db.delete(room_blockout_room).where(eq(room_blockout_room.blockout_id, existing.id));
	await db.insert(room_blockout_room).values(req.room_ids.map((room_id) => ({ blockout_id: existing.id, room_id })));

	const booking = await getChurchBooking(venue.id, existing.id);
	await sendChurchBookingEmail({
		kind: "changed",
		booking,
		actor: ctx.user,
		upcoming: upcomingOf(result.occurrences),
		skipped: clashing.map((o) => ({ ymd: o.ymd, reason: clashReason(o) })),
	});
	revalidateAll(existing.id);
	return { id: existing.id, skipped: clashing.length };
}

function upcomingDates(booking) {
	const now = new Date();
	if (!booking.recurrence_rule) {
		return booking.ends_at > now ? [{ starts_at: booking.starts_at, ends_at: booking.ends_at }] : [];
	}
	return expandRecurrence(booking.recurrence_rule, { from: now, until: new Date(now.getTime() + HORIZON_DAYS * 86400000) });
}

/** Cancel one date out of a recurring booking (e.g. Christmas week). */
export async function cancelChurchDateAction({ id, ymd }) {
	const ctx = await requireChurchBooker();
	const venue = await requireCurrentVenue();
	if (!Ymd.safeParse(ymd).success) return { error: "Bad date." };
	const booking = await getChurchBooking(venue.id, id);
	if (!booking) return { error: "That booking no longer exists." };
	if (!booking.recurrence_rule) return { error: "This is a one-off - cancel the whole booking instead." };

	const skip = new Set(booking.recurrence_rule.skip_dates ?? []);
	skip.add(ymd);
	await db
		.update(room_blockout)
		.set({ recurrence_rule: { ...booking.recurrence_rule, skip_dates: [...skip].sort() } })
		.where(eq(room_blockout.id, booking.id));

	const updated = await getChurchBooking(venue.id, booking.id);
	await sendChurchBookingEmail({
		kind: "changed",
		booking: updated,
		actor: ctx.user,
		upcoming: upcomingDates(updated),
		note: `${formatYmd(ymd)} has been cancelled. The other dates are unchanged.`,
	});
	revalidateAll(booking.id);
	return { ok: true };
}

/**
 * Cancel a booking. A one-off, or a series that hasn't started yet, is
 * removed; a series with dates behind it is ended yesterday so those past
 * dates stay on the record.
 */
export async function cancelChurchBookingAction({ id }) {
	const ctx = await requireChurchBooker();
	const venue = await requireCurrentVenue();
	const booking = await getChurchBooking(venue.id, id);
	if (!booking) return { error: "That booking no longer exists." };

	const cancelled = upcomingDates(booking);
	const today = todayLondon();
	const rule = booking.recurrence_rule;
	if (rule && rule.starts_on < today) {
		await db
			.update(room_blockout)
			.set({ recurrence_rule: { ...rule, ends_on: addDays(today, -1) } })
			.where(eq(room_blockout.id, booking.id));
	} else {
		await db.update(room_blockout).set({ deletedAt: new Date() }).where(eq(room_blockout.id, booking.id));
	}

	await sendChurchBookingEmail({
		kind: "cancelled",
		booking,
		actor: ctx.user,
		note: rule && cancelled.length
			? `Every date from ${formatDate(cancelled[0].starts_at)} on is cancelled.`
			: null,
	});
	revalidateAll(booking.id);
	return { ok: true };
}

/* ---------------- church users (church admins only) ---------------- */

const AddUserSchema = z.object({
	first_name: z.string().trim().min(1, "First name is needed.").max(80),
	last_name: z.string().trim().max(80).optional().default(""),
	email: z.string().trim().email("That email doesn't look right.").max(254),
	role: z.enum(["church_booker", "church_admin"]),
});

async function churchRoleIds() {
	await ensureChurchRoles();
	const rows = await db.select({ id: role.id, key: role.key }).from(role).where(inArray(role.key, CHURCH_ROLE_KEYS));
	return Object.fromEntries(rows.map((r) => [r.key, r.id]));
}

async function setChurchRole(userId, roleKey) {
	const ids = await churchRoleIds();
	await db
		.delete(user_role)
		.where(and(eq(user_role.user_id, userId), inArray(user_role.role_id, Object.values(ids))));
	if (roleKey) await db.insert(user_role).values({ user_id: userId, role_id: ids[roleKey] }).onConflictDoNothing();
}

export async function addChurchUserAction(input) {
	const ctx = await requireChurchBooker({ manage: true });
	const { data, error } = parse(AddUserSchema, input);
	if (error) return { error };
	await ensureChurchRoles();
	const u = await findOrCreateUserForCustomer({
		email: data.email,
		first_name: data.first_name,
		last_name: data.last_name,
	});
	await setChurchRole(u.id, data.role);
	const welcomeError = await sendChurchWelcomeEmail({
		to: u.email,
		firstName: u.first_name || data.first_name,
		addedBy: ctx.user,
		isAdmin: data.role === "church_admin",
	});
	revalidatePath("/assemble/people");
	return { ok: true, welcome_error: welcomeError };
}

export async function setChurchUserRoleAction({ user_id, role: roleKey }) {
	const ctx = await requireChurchBooker({ manage: true });
	if (!["church_booker", "church_admin"].includes(roleKey)) return { error: "Unknown role." };
	if (user_id === ctx.user.id && roleKey !== "church_admin") {
		return { error: "You can't take away your own admin access - ask another church admin." };
	}
	await setChurchRole(user_id, roleKey);
	revalidatePath("/assemble/people");
	return { ok: true };
}

/** Take away portal access. The user account itself is left alone. */
export async function removeChurchUserAction({ user_id }) {
	const ctx = await requireChurchBooker({ manage: true });
	if (user_id === ctx.user.id) return { error: "You can't remove yourself - ask another church admin." };
	const [u] = await db.select({ id: user.id }).from(user).where(eq(user.id, user_id)).limit(1);
	if (!u) return { error: "That person no longer exists." };
	await setChurchRole(user_id, null);
	revalidatePath("/assemble/people");
	return { ok: true };
}
