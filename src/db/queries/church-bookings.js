import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { db } from "@/db/index.js";
import { room } from "@/db/schema/entities/room.js";
import { booking } from "@/db/schema/entities/booking.js";
import { booking_segment } from "@/db/schema/entities/booking_segment.js";
import { event } from "@/db/schema/entities/event.js";
import { event_room } from "@/db/schema/entities/event_room.js";
import { tenancy, tenancy_line, tenancy_session } from "@/db/schema/entities/tenancy.js";
import { room_blockout } from "@/db/schema/entities/room_blockout.js";
import { room_blockout_room } from "@/db/schema/entities/room_blockout_room.js";
import { user } from "@/db/schema/entities/user.js";
import { user_role } from "@/db/schema/entities/user_role.js";
import { role } from "@/db/schema/entities/role.js";
import { BLOCKING_EVENT_STATUSES, BLOCKING_STATUSES } from "@/db/queries/bookings.js";
import { expandRecurrence } from "@/lib/church-events/recurrence.js";
import { CHURCH_ROLE_KEYS } from "@/lib/church/roles.js";
import { HORIZON_DAYS } from "@/lib/church/plan.js";

/** Every room a church booking can use, private ones included. */
export async function listChurchRooms(venueId) {
	return db
		.select({ id: room.id, name: room.name, buffer_minutes: room.buffer_minutes })
		.from(room)
		.where(and(eq(room.venue_id, venueId), isNull(room.deletedAt)))
		.orderBy(asc(room.sort_order), asc(room.name));
}

/**
 * Everything that makes a room unavailable in [start, end), flattened to
 * `{ room_id, starts_at, ends_at, kind, label }` for `findClashes`.
 *
 * Hires, tenants and events are padded by the room's changeover buffer,
 * as the public booking flow does. Church bookings and closures aren't:
 * church use back to back (service, then lunch) is normal. Hirers are
 * never named - the label is just "Booked".
 *
 * `excludeBlockoutId` leaves out the church booking being edited so it
 * doesn't clash with itself.
 */
export async function listBusyIntervals(venueId, start, end, { excludeBlockoutId = null } = {}) {
	const rooms = await listChurchRooms(venueId);
	const bufferMs = new Map(rooms.map((r) => [r.id, (r.buffer_minutes ?? 0) * 60000]));
	// Pad the query window by the largest buffer so padded rows just
	// outside it are still caught.
	const maxBuffer = Math.max(0, ...bufferMs.values());
	const qStart = new Date(start.getTime() - maxBuffer);
	const qEnd = new Date(end.getTime() + maxBuffer);
	const notSelf = excludeBlockoutId ? ne(room_blockout.id, excludeBlockoutId) : undefined;

	const [segments, events, sessions, oneOffBlockouts, seriesBlockouts] = await Promise.all([
		db
			.select({
				room_id: booking_segment.room_id,
				starts_at: booking_segment.starts_at,
				ends_at: booking_segment.ends_at,
			})
			.from(booking_segment)
			.innerJoin(booking, eq(booking_segment.booking_id, booking.id))
			.where(
				and(
					eq(booking.venue_id, venueId),
					inArray(booking.status, BLOCKING_STATUSES),
					isNull(booking.deletedAt),
					isNull(booking_segment.deletedAt),
					lt(booking_segment.starts_at, qEnd),
					gt(booking_segment.ends_at, qStart),
				),
			),
		db
			.select({ room_id: event_room.room_id, starts_at: event.starts_at, ends_at: event.ends_at })
			.from(event_room)
			.innerJoin(event, eq(event_room.event_id, event.id))
			.where(
				and(
					eq(event.venue_id, venueId),
					isNull(event.deletedAt),
					isNull(event.booking_id),
					inArray(event.status, BLOCKING_EVENT_STATUSES),
					lt(event.starts_at, qEnd),
					gt(event.ends_at, qStart),
				),
			),
		db
			.select({
				room_id: tenancy_line.room_id,
				starts_at: tenancy_session.starts_at,
				ends_at: tenancy_session.ends_at,
			})
			.from(tenancy_session)
			.innerJoin(tenancy, eq(tenancy_session.tenancy_id, tenancy.id))
			.innerJoin(tenancy_line, eq(tenancy_session.tenancy_line_id, tenancy_line.id))
			.where(
				and(
					eq(tenancy.venue_id, venueId),
					eq(tenancy_session.status, "scheduled"),
					isNull(tenancy.deletedAt),
					isNull(tenancy_line.deletedAt),
					isNull(tenancy_session.deletedAt),
					lt(tenancy_session.starts_at, qEnd),
					gt(tenancy_session.ends_at, qStart),
				),
			),
		db
			.select({
				id: room_blockout.id,
				kind: room_blockout.kind,
				reason: room_blockout.reason,
				starts_at: room_blockout.starts_at,
				ends_at: room_blockout.ends_at,
				room_id: room_blockout_room.room_id,
			})
			.from(room_blockout)
			.leftJoin(room_blockout_room, eq(room_blockout_room.blockout_id, room_blockout.id))
			.where(
				and(
					eq(room_blockout.venue_id, venueId),
					isNull(room_blockout.recurrence_rule),
					isNull(room_blockout.deletedAt),
					lt(room_blockout.starts_at, end),
					gt(room_blockout.ends_at, start),
					notSelf,
				),
			),
		db
			.select({
				id: room_blockout.id,
				kind: room_blockout.kind,
				reason: room_blockout.reason,
				recurrence_rule: room_blockout.recurrence_rule,
				room_id: room_blockout_room.room_id,
			})
			.from(room_blockout)
			.leftJoin(room_blockout_room, eq(room_blockout_room.blockout_id, room_blockout.id))
			.where(
				and(
					eq(room_blockout.venue_id, venueId),
					isNotNull(room_blockout.recurrence_rule),
					isNull(room_blockout.deletedAt),
					notSelf,
				),
			),
	]);

	const padded = (rows, kind, label) =>
		rows.map((r) => {
			const pad = bufferMs.get(r.room_id) ?? 0;
			return {
				room_id: r.room_id,
				starts_at: new Date(new Date(r.starts_at).getTime() - pad),
				ends_at: new Date(new Date(r.ends_at).getTime() + pad),
				kind,
				label,
			};
		});

	const blockoutLabel = (b) => (b.kind === "church" ? b.reason : "Closed");
	const busy = [
		...padded(segments, "booking", "Booked"),
		...padded(events, "event", "Event"),
		...padded(sessions, "booking", "Booked"),
		...oneOffBlockouts.map((b) => ({
			room_id: b.room_id ?? null,
			starts_at: b.starts_at,
			ends_at: b.ends_at,
			kind: b.kind === "church" ? "church" : "closure",
			label: blockoutLabel(b),
		})),
	];

	// Expand each series once (rows repeat per linked room).
	const seriesById = new Map();
	for (const r of seriesBlockouts) {
		const cur = seriesById.get(r.id) ?? { ...r, room_ids: [] };
		cur.room_ids.push(r.room_id ?? null);
		seriesById.set(r.id, cur);
	}
	for (const s of seriesById.values()) {
		for (const occ of expandRecurrence(s.recurrence_rule, { from: new Date(start.getTime() - 86400000), until: end })) {
			if (!(occ.starts_at < end && occ.ends_at > start)) continue;
			for (const room_id of s.room_ids) {
				busy.push({
					room_id,
					starts_at: occ.starts_at,
					ends_at: occ.ends_at,
					kind: s.kind === "church" ? "church" : "closure",
					label: blockoutLabel(s),
				});
			}
		}
	}
	return busy;
}

const blockoutColumns = {
	id: room_blockout.id,
	reason: room_blockout.reason,
	notes: room_blockout.notes,
	starts_at: room_blockout.starts_at,
	ends_at: room_blockout.ends_at,
	recurrence_rule: room_blockout.recurrence_rule,
	series_id: room_blockout.series_id,
	is_public: room_blockout.is_public,
	contact_name: room_blockout.contact_name,
	contact_email: room_blockout.contact_email,
	booked_by_user_id: room_blockout.booked_by_user_id,
	created_by_user_id: room_blockout.created_by_user_id,
	createdAt: room_blockout.createdAt,
	updatedAt: room_blockout.updatedAt,
};

async function attachRoomsAndPeople(rows) {
	if (rows.length === 0) return [];
	const ids = rows.map((r) => r.id);
	const peopleIds = [
		...new Set(rows.flatMap((r) => [r.booked_by_user_id, r.created_by_user_id]).filter(Boolean)),
	];
	const [roomRows, people] = await Promise.all([
		db
			.select({
				blockout_id: room_blockout_room.blockout_id,
				id: room.id,
				name: room.name,
			})
			.from(room_blockout_room)
			.innerJoin(room, eq(room.id, room_blockout_room.room_id))
			.where(inArray(room_blockout_room.blockout_id, ids))
			.orderBy(asc(room.sort_order), asc(room.name)),
		peopleIds.length
			? db
					.select({
						id: user.id,
						first_name: user.first_name,
						last_name: user.last_name,
						email: user.email,
					})
					.from(user)
					.where(inArray(user.id, peopleIds))
			: [],
	]);
	const personById = new Map(people.map((p) => [p.id, p]));
	return rows.map((r) => ({
		...r,
		rooms: roomRows.filter((x) => x.blockout_id === r.id).map(({ id, name }) => ({ id, name })),
		booked_by: personById.get(r.booked_by_user_id ?? r.created_by_user_id) ?? null,
	}));
}

/**
 * Church bookings still in play: one-offs that haven't finished and
 * series with a date still to come (open-ended, or ending today or
 * later). Legacy materialised occurrence rows (series_id set, no rule)
 * are left out - the definition row stands for the series.
 */
export async function listChurchBookings(venueId, now = new Date()) {
	const rows = await db
		.select(blockoutColumns)
		.from(room_blockout)
		.where(
			and(
				eq(room_blockout.venue_id, venueId),
				eq(room_blockout.kind, "church"),
				isNull(room_blockout.deletedAt),
				or(
					and(isNull(room_blockout.recurrence_rule), isNull(room_blockout.series_id), gt(room_blockout.ends_at, now)),
					isNotNull(room_blockout.recurrence_rule),
				),
			),
		)
		.orderBy(asc(room_blockout.starts_at));
	// Attach each booking's next date; a series with none left in the
	// horizon (a finished run, or one whose remaining dates were cancelled)
	// drops off the list.
	const until = new Date(now.getTime() + HORIZON_DAYS * 86400000);
	const live = [];
	for (const r of rows) {
		if (!r.recurrence_rule) {
			live.push({ ...r, next_starts_at: r.starts_at, next_ends_at: r.ends_at });
			continue;
		}
		const [next] = expandRecurrence(r.recurrence_rule, { from: now, until });
		if (next) live.push({ ...r, next_starts_at: next.starts_at, next_ends_at: next.ends_at });
	}
	live.sort((a, b) => a.next_starts_at - b.next_starts_at);
	return attachRoomsAndPeople(live);
}

export async function getChurchBooking(venueId, id) {
	const [row] = await db
		.select(blockoutColumns)
		.from(room_blockout)
		.where(
			and(
				eq(room_blockout.id, id),
				eq(room_blockout.venue_id, venueId),
				eq(room_blockout.kind, "church"),
				isNull(room_blockout.deletedAt),
			),
		)
		.limit(1);
	if (!row) return null;
	const [withRooms] = await attachRoomsAndPeople([row]);
	return withRooms;
}

/** Everyone with church-portal access, with which church role they hold. */
export async function listChurchUsers() {
	const rows = await db
		.select({
			id: user.id,
			first_name: user.first_name,
			last_name: user.last_name,
			email: user.email,
			role: role.key,
		})
		.from(user_role)
		.innerJoin(role, eq(role.id, user_role.role_id))
		.innerJoin(user, eq(user.id, user_role.user_id))
		.where(and(inArray(role.key, CHURCH_ROLE_KEYS), isNull(user.deletedAt)))
		.orderBy(asc(user.first_name), asc(user.last_name));
	// Someone holding both roles shows once, as an admin.
	const byId = new Map();
	for (const r of rows) {
		const cur = byId.get(r.id);
		if (!cur || r.role === "church_admin") byId.set(r.id, r);
	}
	return [...byId.values()];
}
