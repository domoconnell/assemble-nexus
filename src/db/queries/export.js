import { and, asc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { db } from "@/db/index.js";
import { bank_account } from "@/db/schema/entities/bank_account.js";
import { bank_transaction } from "@/db/schema/entities/bank_transaction.js";
import { tenancy, tenancy_invoice, tenancy_line, tenancy_session } from "@/db/schema/entities/tenancy.js";
import { room } from "@/db/schema/entities/room.js";
import { organisation } from "@/db/schema/entities/organisation.js";
import { booking_payment } from "@/db/schema/entities/booking_payment.js";
import { booking } from "@/db/schema/entities/booking.js";
import { customer } from "@/db/schema/entities/customer.js";
import { ticket_order } from "@/db/schema/entities/ticket_order.js";
import { event } from "@/db/schema/entities/event.js";
import { manual_invoice } from "@/db/schema/entities/manual_invoice.js";
import { expense } from "@/db/schema/entities/expense.js";
import { expense_category } from "@/db/schema/entities/expense_category.js";
import { recurring_cost_item } from "@/db/schema/entities/recurring_cost_item.js";

/*
 * Queries behind the read-only export API (`src/app/api/export/*`) that
 * Assemble Data pulls the Rooms' ledger through. See docs/export-api.md.
 */

// An organisation whose kind is `individual` is a person: the export
// never names them, so its name reads as null here.
const orgName = sql`CASE WHEN ${organisation.kind} = 'individual' THEN NULL ELSE ${organisation.name} END`;

// Same condition as explain(): a line with an explanation.
const explainedCondition = sql`(
	${bank_transaction.is_transfer}
	OR ${bank_transaction.is_church_transfer}
	OR ${bank_transaction.matched_to_type} IS NOT NULL
	OR (${bank_transaction.source} IN ('stripe','square')
		AND ${bank_transaction.category_uid} IN ('stripe_fee','square_fee','payout','transfer'))
)`;

/**
 * One page of the venue's bank lines, oldest change first, ordered by
 * `(updated_at, id)` and starting after `cursor` (`{ updatedAt, id }`,
 * already decoded). Each row carries `cursor_at`: `updated_at` as an ISO
 * string with microseconds, for the next cursor.
 */
export async function listTransactionsForExport(venueId, { cursor = null, limit = 500 } = {}) {
	const conditions = [eq(bank_transaction.venue_id, venueId)];
	if (cursor) {
		conditions.push(
			sql`(${bank_transaction.updatedAt}, ${bank_transaction.id}) > (${cursor.updatedAt}::timestamptz, ${cursor.id}::uuid)`,
		);
	}
	return db
		.select({
			id: bank_transaction.id,
			external_id: bank_transaction.external_id,
			bank_account_id: bank_transaction.bank_account_id,
			account_label: bank_account.label,
			source: bank_transaction.source,
			direction: bank_transaction.direction,
			amount_minor: bank_transaction.amount_minor,
			currency: bank_transaction.currency,
			counterparty_name: bank_transaction.counterparty_name,
			reference: bank_transaction.reference,
			category_uid: bank_transaction.category_uid,
			transaction_time: bank_transaction.transaction_time,
			settled_at: bank_transaction.settled_at,
			is_transfer: bank_transaction.is_transfer,
			is_church_transfer: bank_transaction.is_church_transfer,
			matched_to_id: bank_transaction.matched_to_id,
			matched_to_type: bank_transaction.matched_to_type,
			updated_at: bank_transaction.updatedAt,
			cursor_at: sql`to_char(${bank_transaction.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
		})
		.from(bank_transaction)
		.leftJoin(bank_account, eq(bank_account.id, bank_transaction.bank_account_id))
		.where(and(...conditions))
		.orderBy(asc(bank_transaction.updatedAt), asc(bank_transaction.id))
		.limit(limit);
}

/**
 * Everything `explain()` needs for a page of rows: one query per matched
 * entity type, keyed by the matched id. Deleted entities still resolve -
 * the bank line happened either way.
 */
export async function loadExplanationLookups(rows) {
	const idsByType = new Map();
	for (const r of rows) {
		if (!r.matched_to_type || !r.matched_to_id) continue;
		if (!idsByType.has(r.matched_to_type)) idsByType.set(r.matched_to_type, new Set());
		idsByType.get(r.matched_to_type).add(r.matched_to_id);
	}
	const ids = (type) => [...(idsByType.get(type) ?? [])];
	const toMap = (list) => new Map(list.map(({ id, ...rest }) => [id, rest]));

	const [tenancyInvoices, bookingPayments, ticketOrders, manualInvoices, expenses, recurringItems] =
		await Promise.all([
			ids("tenancy_invoice").length
				? db
						.select({
							id: tenancy_invoice.id,
							reference: tenancy_invoice.reference,
							organisation_name: orgName,
							tenancy_label: tenancy.label,
						})
						.from(tenancy_invoice)
						.innerJoin(tenancy, eq(tenancy.id, tenancy_invoice.tenancy_id))
						.leftJoin(organisation, eq(organisation.id, tenancy.organisation_id))
						.where(inArray(tenancy_invoice.id, ids("tenancy_invoice")))
				: [],
			ids("booking_payment").length
				? db
						.select({
							id: booking_payment.id,
							booking_reference: booking.reference,
							organisation_name: orgName,
							customer_organisation: customer.organisation,
						})
						.from(booking_payment)
						.innerJoin(booking, eq(booking.id, booking_payment.booking_id))
						.leftJoin(organisation, eq(organisation.id, booking.organisation_id))
						.leftJoin(customer, eq(customer.id, booking.customer_id))
						.where(inArray(booking_payment.id, ids("booking_payment")))
				: [],
			ids("ticket_order").length
				? db
						.select({
							id: ticket_order.id,
							reference: ticket_order.reference,
							event_title: event.title,
						})
						.from(ticket_order)
						.leftJoin(event, eq(event.id, ticket_order.event_id))
						.where(inArray(ticket_order.id, ids("ticket_order")))
				: [],
			ids("manual_invoice").length
				? db
						.select({
							id: manual_invoice.id,
							reference: manual_invoice.reference,
							organisation_name: orgName,
							customer_name: manual_invoice.customer_name,
						})
						.from(manual_invoice)
						.leftJoin(organisation, eq(organisation.id, manual_invoice.organisation_id))
						.where(inArray(manual_invoice.id, ids("manual_invoice")))
				: [],
			ids("expense").length
				? db
						.select({
							id: expense.id,
							description: expense.description,
							supplier_name: expense.supplier_name,
							category_key: expense_category.key,
							category_name: expense_category.name,
						})
						.from(expense)
						.leftJoin(expense_category, eq(expense_category.id, expense.expense_category_id))
						.where(inArray(expense.id, ids("expense")))
				: [],
			ids("recurring_cost_item").length
				? db
						.select({
							id: recurring_cost_item.id,
							type: recurring_cost_item.type,
							label: recurring_cost_item.label,
						})
						.from(recurring_cost_item)
						.where(inArray(recurring_cost_item.id, ids("recurring_cost_item")))
				: [],
		]);

	return {
		tenancyInvoices: toMap(tenancyInvoices),
		bookingPayments: toMap(bookingPayments),
		ticketOrders: toMap(ticketOrders),
		manualInvoices: toMap(manualInvoices),
		expenses: toMap(expenses),
		recurringItems: toMap(recurringItems),
	};
}

export async function countTransactions(venueId) {
	const [r] = await db
		.select({ n: sql`COUNT(*)::int` })
		.from(bank_transaction)
		.where(eq(bank_transaction.venue_id, venueId));
	return Number(r?.n ?? 0);
}

/** Lines `explain()` gives an explanation for. Keep the two in step. */
export async function countExplained(venueId) {
	const [r] = await db
		.select({ n: sql`COUNT(*)::int` })
		.from(bank_transaction)
		.where(and(eq(bank_transaction.venue_id, venueId), explainedCondition));
	return Number(r?.n ?? 0);
}

/** When the latest line happened (the customer-facing time), or null. */
export async function latestTransactionAt(venueId) {
	const [r] = await db
		.select({
			at: sql`MAX(COALESCE(${bank_transaction.transaction_time}, ${bank_transaction.settled_at}))`,
		})
		.from(bank_transaction)
		.where(eq(bank_transaction.venue_id, venueId));
	return r?.at ? new Date(r.at) : null;
}

/**
 * The hirer behind each booking id, as `{ organisation_name,
 * customer_organisation }` for `hirerName()`. Organisations whose kind is
 * `individual` come back unnamed.
 */
export async function loadBookingHirers(bookingIds) {
	const unique = [...new Set(bookingIds.filter(Boolean))];
	if (!unique.length) return new Map();
	const rows = await db
		.select({
			id: booking.id,
			organisation_name: orgName,
			customer_organisation: customer.organisation,
			total_cents: booking.total_cents,
		})
		.from(booking)
		.leftJoin(organisation, eq(organisation.id, booking.organisation_id))
		.leftJoin(customer, eq(customer.id, booking.customer_id))
		.where(inArray(booking.id, unique));
	return new Map(rows.map(({ id, ...rest }) => [id, rest]));
}

/**
 * Tenancy sessions (the Rooms' regular hires) that overlap `[start, end)`,
 * cancelled ones left out, with the room, the tenant's organisation (null
 * when it is a person) and what the session is worth: the frozen
 * per-session rate, or the hourly rate times the hours. Fixed-monthly and
 * occupancy lines are billed by the month, so their sessions carry null.
 */
export async function listTenancySessionsInRange(venueId, start, end) {
	return db
		.select({
			starts_at: tenancy_session.starts_at,
			ends_at: tenancy_session.ends_at,
			status: tenancy_session.status,
			room_name: room.name,
			organisation_name: orgName,
			billing_mode: tenancy_line.billing_mode,
			rate_cents_snapshot: tenancy_session.rate_cents_snapshot,
			per_session_rate_cents: tenancy_line.per_session_rate_cents,
			per_hour_rate_cents: tenancy_line.per_hour_rate_cents,
		})
		.from(tenancy_session)
		.innerJoin(tenancy, eq(tenancy.id, tenancy_session.tenancy_id))
		.leftJoin(tenancy_line, eq(tenancy_line.id, tenancy_session.tenancy_line_id))
		.leftJoin(room, eq(room.id, tenancy_line.room_id))
		.leftJoin(organisation, eq(organisation.id, tenancy.organisation_id))
		.where(
			and(
				eq(tenancy.venue_id, venueId),
				isNull(tenancy.deletedAt),
				isNull(tenancy_session.deletedAt),
				ne(tenancy_session.status, "cancelled"),
				lt(tenancy_session.starts_at, end),
				gt(tenancy_session.ends_at, start),
			),
		)
		.orderBy(asc(tenancy_session.starts_at));
}

/** What one tenancy session is worth in pence, or null when its line is billed by the month. */
export function sessionValue(s) {
	if (s.billing_mode === "per_session") return s.rate_cents_snapshot ?? s.per_session_rate_cents ?? null;
	if (s.billing_mode === "per_hour" && s.per_hour_rate_cents != null) {
		const hours = (new Date(s.ends_at) - new Date(s.starts_at)) / 3_600_000;
		return Math.round(s.per_hour_rate_cents * hours);
	}
	return null;
}
