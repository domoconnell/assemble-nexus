import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db/index.js";
import { bank_transaction } from "@/db/schema/entities/bank_transaction.js";
import { tenancy, tenancy_invoice } from "@/db/schema/entities/tenancy.js";
import { organisation } from "@/db/schema/entities/organisation.js";
import { contact } from "@/db/schema/entities/contact.js";
import { booking_payment } from "@/db/schema/entities/booking_payment.js";
import { booking } from "@/db/schema/entities/booking.js";
import { customer } from "@/db/schema/entities/customer.js";
import { ticket_order } from "@/db/schema/entities/ticket_order.js";
import { rollUpBookingPaidAmounts } from "@/lib/bookings/payment-rollup.js";
import { canon, hasNameSignal, nameSignals, payeeKeys, pickBookingPaymentForRef } from "./match-rules.js";

/**
 * Auto-reconcile inbound bank transactions to tenancy invoices. Runs
 * after every sync (cron + admin "Sync now"). Idempotent — only touches
 * unmatched transactions and unpaid invoices.
 *
 * Matching is layered, conservative-by-default:
 *
 *   1. **Exact reference**  — an open invoice / payment ref appears in the
 *      tx reference or counterparty_name (case-insensitive,
 *      non-alphanumeric stripped). Then any booking ref, even when the
 *      booking is already paid, split differently or cancelled
 *      (`pickBookingPaymentForRef`), then a paid tenancy invoice ref.
 *
 *   2. **Amount + name signal** — same amount, AND the payer is named:
 *      a 3+ char token from the organisation / contact / customer names,
 *      the organisation's acronym ("ABRSM", "Newark AA"), or a payer who
 *      has paid that organisation before. Catches the common "customer
 *      forgot the invoice ref and used their own name" case.
 *
 *   3. **Amount-only is never enough** — if no signal beyond £ matches,
 *      we abstain. Multiple candidate invoices for the same signal also
 *      abstains (logged as `ambiguous`) so admins can pick manually.
 *
 * Candidates include invoices / payments an admin marked paid by hand
 * with no bank line yet: those get linked but never re-marked.
 *
 * On a confirmed match: the bank_transaction is linked to the invoice
 * (`matched_to_id` / `matched_to_type='tenancy_invoice'`) and, when it
 * covers it, the invoice is flipped to paid with the transaction's
 * settlement time.
 *
 * Returns `{ checked, matched, ambiguous }`.
 */
export async function autoMatchInboundTransactions(venueId) {
	if (!venueId) return { checked: 0, matched: 0, ambiguous: 0 };

	const unmatched = await db
		.select({
			id: bank_transaction.id,
			source: bank_transaction.source,
			amount_minor: bank_transaction.amount_minor,
			reference: bank_transaction.reference,
			counterparty_name: bank_transaction.counterparty_name,
			counterparty_account: bank_transaction.counterparty_account,
			settled_at: bank_transaction.settled_at,
			transaction_time: bank_transaction.transaction_time,
			psp_intent_external_id: bank_transaction.psp_intent_external_id,
			raw_payload: bank_transaction.raw_payload,
			matched_to_type: bank_transaction.matched_to_type,
		})
		.from(bank_transaction)
		.where(
			and(
				eq(bank_transaction.venue_id, venueId),
				eq(bank_transaction.direction, "IN"),
				eq(bank_transaction.is_transfer, false),
				eq(bank_transaction.is_church_transfer, false),
				isNull(bank_transaction.matched_to_id),
				// Orphans are flagged with matched_to_type='stripe_orphan'
				// (matched_to_id stays null since there's nothing to point
				// at). We must skip those here so the matcher doesn't keep
				// retrying them on every Sync.
				isNull(bank_transaction.matched_to_type),
			),
		);

	if (unmatched.length === 0) {
		return { checked: 0, matched: 0, ambiguous: 0, psp_matched: 0, orphans: 0 };
	}

	// Layer 0 (highest signal): PSP-Payment-Intent bridge. For Stripe
	// rows the ingestion stores `pi_xxx` against the bank_transaction;
	// the webhook stamps the same `pi_xxx` against `booking_payment` and
	// `ticket_order` when the customer pays. So one direct join resolves
	// the link without any fuzzy guessing.
	//
	// We run this BEFORE the tenancy fuzzy match so a Stripe deposit
	// that happens to share an amount with an open tenancy invoice can't
	// get false-positive-matched to the wrong entity.
	let pspMatched = 0;
	const pspIds = Array.from(
		new Set(unmatched.map((t) => t.psp_intent_external_id).filter(Boolean)),
	);
	if (pspIds.length > 0) {
		// Soft-deleted rows are included intentionally — a transaction
		// linked to a now-deleted booking / order still needs to reconcile
		// against the bank statement, and the UI surfaces the "deleted"
		// status so the audit trail is visible.
		const [bookingHits, ticketHits] = await Promise.all([
			db
				.select({
					id: booking_payment.id,
					pi: booking_payment.stripe_payment_intent_id,
				})
				.from(booking_payment)
				.where(inArray(booking_payment.stripe_payment_intent_id, pspIds)),
			db
				.select({
					id: ticket_order.id,
					pi: ticket_order.stripe_payment_intent_id,
				})
				.from(ticket_order)
				.where(inArray(ticket_order.stripe_payment_intent_id, pspIds)),
		]);
		const bookingByPi = new Map(bookingHits.map((r) => [r.pi, r.id]));
		const ticketByPi = new Map(ticketHits.map((r) => [r.pi, r.id]));

		for (const tx of unmatched) {
			if (!tx.psp_intent_external_id || tx.matched_to_id) continue;
			const bookingPaymentId = bookingByPi.get(tx.psp_intent_external_id);
			if (bookingPaymentId) {
				await db
					.update(bank_transaction)
					.set({
						matched_to_id: bookingPaymentId,
						matched_to_type: "booking_payment",
					})
					.where(eq(bank_transaction.id, tx.id));
				tx.matched_to_id = bookingPaymentId; // claim for the loop below
				pspMatched++;
				continue;
			}
			const ticketOrderId = ticketByPi.get(tx.psp_intent_external_id);
			if (ticketOrderId) {
				await db
					.update(bank_transaction)
					.set({
						matched_to_id: ticketOrderId,
						matched_to_type: "ticket_order",
					})
					.where(eq(bank_transaction.id, tx.id));
				tx.matched_to_id = ticketOrderId;
				pspMatched++;
			}
		}
	}

	// Layer 0.5: Stripe orphan detection. Some Stripe charges originated
	// from a booking / ticket order that has since been hard-deleted
	// (test data wipes, support refunds, etc). The bank receipt still
	// exists on our side and needs to reconcile, but there's no live
	// entity to link it to. We can still read the original metadata
	// (`booking_id`, `ticket_order_id`, `reference`) off the
	// `raw_payload.source.metadata` Stripe blob.
	//
	// When the referenced entity is gone we mark the row with
	// `matched_to_type='stripe_orphan'` (matched_to_id stays null). The
	// UI surfaces an "(orphan)" pill reading the original BK-/TIX- ref so
	// the audit trail isn't lost.
	let orphans = 0;
	const orphanCandidates = unmatched.filter(
		(tx) => !tx.matched_to_id && tx.source === "stripe" && tx.raw_payload,
	);
	if (orphanCandidates.length > 0) {
		const wantedBookingIds = new Set();
		const wantedBookingPaymentIds = new Set();
		const wantedTicketOrderIds = new Set();
		for (const tx of orphanCandidates) {
			const meta = tx.raw_payload?.source?.metadata ?? {};
			if (meta.booking_id) wantedBookingIds.add(meta.booking_id);
			if (meta.booking_payment_id) wantedBookingPaymentIds.add(meta.booking_payment_id);
			if (meta.ticket_order_id) wantedTicketOrderIds.add(meta.ticket_order_id);
		}
		// Probe — these queries include soft-deleted rows because we want
		// to know whether the row exists AT ALL, not just whether it's
		// currently active.
		const [bookingHits, bookingPaymentHits, ticketOrderHits] = await Promise.all([
			wantedBookingIds.size > 0
				? db
						.select({ id: booking.id })
						.from(booking)
						.where(inArray(booking.id, Array.from(wantedBookingIds)))
				: Promise.resolve([]),
			wantedBookingPaymentIds.size > 0
				? db
						.select({ id: booking_payment.id })
						.from(booking_payment)
						.where(inArray(booking_payment.id, Array.from(wantedBookingPaymentIds)))
				: Promise.resolve([]),
			wantedTicketOrderIds.size > 0
				? db
						.select({ id: ticket_order.id })
						.from(ticket_order)
						.where(inArray(ticket_order.id, Array.from(wantedTicketOrderIds)))
				: Promise.resolve([]),
		]);
		const liveBookings = new Set(bookingHits.map((r) => r.id));
		const liveBookingPayments = new Set(bookingPaymentHits.map((r) => r.id));
		const liveTicketOrders = new Set(ticketOrderHits.map((r) => r.id));

		for (const tx of orphanCandidates) {
			if (tx.matched_to_id) continue;
			const meta = tx.raw_payload?.source?.metadata ?? {};
			const bookingId = meta.booking_id ?? null;
			const bookingPaymentId = meta.booking_payment_id ?? null;
			const ticketOrderId = meta.ticket_order_id ?? null;
			if (!bookingId && !bookingPaymentId && !ticketOrderId) continue;
			const allGone =
				(!bookingId || !liveBookings.has(bookingId)) &&
				(!bookingPaymentId || !liveBookingPayments.has(bookingPaymentId)) &&
				(!ticketOrderId || !liveTicketOrders.has(ticketOrderId));
			if (!allGone) continue;
			await db
				.update(bank_transaction)
				.set({ matched_to_type: "stripe_orphan", matched_to_id: null })
				.where(eq(bank_transaction.id, tx.id));
			tx.matched_to_id = "stripe_orphan"; // sentinel to skip subsequent loops
			orphans++;
		}
	}

	// Candidates: open tenancy invoices and unpaid booking payments, plus
	// ones an admin already marked paid by hand without saying which bank
	// line paid them (those get linked, never re-marked). Each carries the
	// organisation + contact + customer names for the name-signal test.
	const [tenancyCandidates, bookingCandidates, bookingRefIndex, paidTenancyRefs, knownPayerKeys] =
		await Promise.all([
			loadTenancyCandidates(venueId),
			loadBookingCandidates(venueId),
			loadBookingRefIndex(venueId),
			loadPaidTenancyRefs(venueId),
			loadKnownPayerKeys(venueId),
		]);

	const candidateInvoices = [...tenancyCandidates, ...bookingCandidates].map((c) => ({
		...c,
		ref_canon: canon(c.reference),
		signals: nameSignals(c),
	}));

	// Pre-index by amount for the fuzz layer.
	const byAmount = new Map();
	for (const inv of candidateInvoices) {
		const k = inv.total_cents;
		if (!byAmount.has(k)) byAmount.set(k, []);
		byAmount.get(k).push(inv);
	}

	let matched = 0;
	let ambiguous = 0;
	const claimed = new Set(); // candidate ids matched this run

	for (const tx of unmatched) {
		// Already linked by the PSP-Payment-Intent pass above — don't try
		// to fuzzy-match a tenancy on top.
		if (tx.matched_to_id) continue;

		const haystack = canon(`${tx.reference ?? ""} ${tx.counterparty_name ?? ""}`);
		if (!haystack) continue;

		// Layer 1: an open invoice / payment's reference appears anywhere.
		const refHit = candidateInvoices.find(
			(inv) => !claimed.has(inv.id) && inv.ref_canon && haystack.includes(inv.ref_canon),
		);
		if (refHit) {
			await commitMatch(tx, refHit, { markPaid: !refHit.already_paid });
			claimed.add(refHit.id);
			matched++;
			continue;
		}

		// Layer 1b: a booking reference whose payments are all settled,
		// split differently from what arrived, or removed because the
		// booking was cancelled. The payer quoted the booking, so the money
		// belongs to it; `pickBookingPaymentForRef` picks which payment.
		const booking = bookingRefIndex.find((b) => haystack.includes(b.ref_canon));
		if (booking) {
			const pick = pickBookingPaymentForRef(booking.payments, tx.amount_minor);
			if (pick) {
				await commitMatch(
					tx,
					{ type: "booking_payment", id: pick.payment.id, booking_id: booking.id },
					{ markPaid: pick.markPaid },
				);
				pick.payment.linked = true;
				matched++;
				continue;
			}
		}

		// Layer 1c: a tenancy invoice reference that's already paid (a
		// second instalment, or paid by hand before the money landed).
		const paidInvoice = paidTenancyRefs.find((i) => haystack.includes(i.ref_canon));
		if (paidInvoice) {
			await commitMatch(tx, { type: "tenancy_invoice", id: paidInvoice.id }, { markPaid: false });
			matched++;
			continue;
		}

		// Layer 2: amount + name signal (token, acronym, or a payer who has
		// paid this organisation before).
		const sameAmount = (byAmount.get(tx.amount_minor) ?? []).filter(
			(inv) => !claimed.has(inv.id),
		);
		if (sameAmount.length === 0) continue;

		const fuzzHits = sameAmount.filter((inv) => hasNameSignal(tx, inv, { knownPayerKeys }));
		if (fuzzHits.length === 1) {
			await commitMatch(tx, fuzzHits[0], { markPaid: !fuzzHits[0].already_paid });
			claimed.add(fuzzHits[0].id);
			matched++;
			continue;
		}
		if (fuzzHits.length > 1) {
			// Multiple candidates at the same amount that all match a name
			// signal. The common case is one tenant falling behind a few
			// months on the same monthly rent — every outstanding invoice
			// for the org hits. Standard accounting practice: apply to the
			// OLDEST outstanding (FIFO), unpaid ones before ones already
			// marked paid. We only do that auto-pick when every candidate
			// belongs to the SAME organisation, otherwise we could be paying
			// Org A's invoice with Org B's money.
			const orgIds = new Set(fuzzHits.map((h) => h.organisation_id));
			if (orgIds.size === 1) {
				const oldest = fuzzHits
					.slice()
					.sort(
						(a, b) =>
							Number(Boolean(a.already_paid)) - Number(Boolean(b.already_paid)) ||
							new Date(a.issued_at) - new Date(b.issued_at),
					)[0];
				await commitMatch(tx, oldest, { markPaid: !oldest.already_paid });
				claimed.add(oldest.id);
				matched++;
				continue;
			}
			ambiguous++;
		}
	}

	return {
		checked: unmatched.length,
		matched: matched + pspMatched + orphans,
		ambiguous,
		psp_matched: pspMatched,
		orphans,
	};
}

/** No bank line points at this entity yet. */
function noBankLine(idColumn, type) {
	return sql`NOT EXISTS (
		SELECT 1 FROM bank_transaction bt
		WHERE bt.matched_to_id = ${idColumn} AND bt.matched_to_type = ${type}
	)`;
}

async function loadTenancyCandidates(venueId) {
	return db
		.select({
			type: sql`'tenancy_invoice'`.as("type"),
			id: tenancy_invoice.id,
			reference: tenancy_invoice.reference,
			total_cents: tenancy_invoice.total_cents,
			issued_at: tenancy_invoice.issued_at,
			already_paid: sql`${tenancy_invoice.status} = 'paid'`.as("already_paid"),
			organisation_id: tenancy.organisation_id,
			organisation_name: organisation.name,
			contact_first_name: contact.first_name,
			contact_last_name: contact.last_name,
			customer_first_name: sql`NULL::text`.as("customer_first_name"),
			customer_last_name: sql`NULL::text`.as("customer_last_name"),
			customer_organisation: sql`NULL::text`.as("customer_organisation"),
			booking_id: sql`NULL::uuid`.as("booking_id"),
		})
		.from(tenancy_invoice)
		.innerJoin(tenancy, eq(tenancy.id, tenancy_invoice.tenancy_id))
		.leftJoin(organisation, eq(organisation.id, tenancy.organisation_id))
		.leftJoin(
			contact,
			eq(contact.id, sql`COALESCE(${tenancy.contact_id}, ${organisation.primary_contact_id})`),
		)
		.where(
			and(
				eq(tenancy_invoice.venue_id, venueId),
				isNull(tenancy_invoice.deletedAt),
				or(
					eq(tenancy_invoice.status, "issued"),
					// Marked paid by hand (not by Stripe DD, whose money
					// arrives as a Stripe payout) and no bank line yet.
					and(
						eq(tenancy_invoice.status, "paid"),
						isNull(tenancy_invoice.stripe_payment_intent_id),
						noBankLine(tenancy_invoice.id, "tenancy_invoice"),
					),
				),
			),
		);
}

async function loadBookingCandidates(venueId) {
	return db
		.select({
			type: sql`'booking_payment'`.as("type"),
			id: booking_payment.id,
			reference: booking.reference,
			total_cents: booking_payment.amount_cents,
			issued_at: booking_payment.createdAt,
			already_paid: sql`${booking_payment.paid_at} IS NOT NULL`.as("already_paid"),
			organisation_id: booking.organisation_id,
			organisation_name: organisation.name,
			contact_first_name: contact.first_name,
			contact_last_name: contact.last_name,
			customer_first_name: customer.first_name,
			customer_last_name: customer.last_name,
			customer_organisation: customer.organisation,
			booking_id: booking_payment.booking_id,
		})
		.from(booking_payment)
		.innerJoin(booking, eq(booking.id, booking_payment.booking_id))
		.innerJoin(customer, eq(customer.id, booking.customer_id))
		.leftJoin(organisation, eq(organisation.id, booking.organisation_id))
		.leftJoin(contact, eq(contact.id, organisation.primary_contact_id))
		.where(
			and(
				eq(booking.venue_id, venueId),
				isNull(booking_payment.deletedAt),
				isNull(booking.deletedAt),
				or(
					isNull(booking_payment.paid_at),
					and(
						eq(booking_payment.paid_via, "offline"),
						noBankLine(booking_payment.id, "booking_payment"),
					),
				),
			),
		);
}

/**
 * Every booking with its payments (removed ones included), for bank
 * lines that quote a booking reference. `linked` says whether a bank line
 * already points at the payment.
 */
async function loadBookingRefIndex(venueId) {
	const rows = await db
		.select({
			booking_id: booking.id,
			reference: booking.reference,
			id: booking_payment.id,
			amount_cents: booking_payment.amount_cents,
			paid_at: booking_payment.paid_at,
			deleted_at: booking_payment.deletedAt,
			created_at: booking_payment.createdAt,
			linked: sql`NOT ${noBankLine(booking_payment.id, "booking_payment")}`.as("linked"),
		})
		.from(booking_payment)
		.innerJoin(booking, eq(booking.id, booking_payment.booking_id))
		.where(and(eq(booking.venue_id, venueId), isNull(booking.deletedAt)));
	const byBooking = new Map();
	for (const r of rows) {
		const ref = canon(r.reference);
		if (ref.length < 6) continue;
		const b = byBooking.get(r.booking_id) ?? { id: r.booking_id, ref_canon: ref, payments: [] };
		b.payments.push(r);
		byBooking.set(r.booking_id, b);
	}
	return Array.from(byBooking.values());
}

async function loadPaidTenancyRefs(venueId) {
	const rows = await db
		.select({ id: tenancy_invoice.id, reference: tenancy_invoice.reference })
		.from(tenancy_invoice)
		.where(
			and(
				eq(tenancy_invoice.venue_id, venueId),
				eq(tenancy_invoice.status, "paid"),
				isNull(tenancy_invoice.deletedAt),
			),
		);
	return rows
		.map((r) => ({ id: r.id, ref_canon: canon(r.reference) }))
		.filter((r) => r.ref_canon.length >= 6);
}

/**
 * Who has paid each organisation before: payee keys of inbound bank lines
 * already linked to that organisation's tenancy invoices or booking
 * payments. A treasurer paying from their own account ("Felicity Wilson"
 * for Alcoholics Anonymous) is then recognised next time.
 */
async function loadKnownPayerKeys(venueId) {
	const rows = await db.execute(sql`
		SELECT COALESCE(ty.organisation_id, b.organisation_id) AS organisation_id,
			t.counterparty_account, t.counterparty_name
		FROM bank_transaction t
		LEFT JOIN tenancy_invoice ti ON t.matched_to_type = 'tenancy_invoice' AND ti.id = t.matched_to_id
		LEFT JOIN tenancy ty ON ty.id = ti.tenancy_id
		LEFT JOIN booking_payment bp ON t.matched_to_type = 'booking_payment' AND bp.id = t.matched_to_id
		LEFT JOIN booking b ON b.id = bp.booking_id
		WHERE t.venue_id = ${venueId}
			AND t.direction = 'IN'
			AND t.source NOT IN ('stripe', 'square')
			AND COALESCE(ty.organisation_id, b.organisation_id) IS NOT NULL
	`);
	const out = new Map();
	for (const r of rows) {
		const set = out.get(r.organisation_id) ?? new Set();
		for (const k of payeeKeys(r)) set.add(k);
		out.set(r.organisation_id, set);
	}
	return out;
}

/**
 * Link the bank line, and when `markPaid` settle what it paid: flip the
 * tenancy invoice to paid, or stamp the booking payment and roll the
 * booking's totals up. Never touches something already marked paid.
 */
async function commitMatch(tx, candidate, { markPaid = true } = {}) {
	const paidAt = tx.transaction_time ?? tx.settled_at ?? new Date();
	const type = candidate.type ?? "tenancy_invoice";
	await db
		.update(bank_transaction)
		.set({ matched_to_id: candidate.id, matched_to_type: type })
		.where(eq(bank_transaction.id, tx.id));
	if (!markPaid) return;
	if (type === "tenancy_invoice") {
		await db
			.update(tenancy_invoice)
			.set({ status: "paid", paid_at: paidAt })
			.where(
				and(eq(tenancy_invoice.id, candidate.id), eq(tenancy_invoice.status, "issued")),
			);
		return;
	}
	if (type === "booking_payment") {
		// Mirror `markBookingPaymentPaidOfflineAction` so the booking's
		// status flips through approved → confirmed → completed as
		// installments land, the legacy `deposit_paid_cents` rollup stays
		// in sync, and the row carries the offline-paid pill in the UI.
		const stamped = await db
			.update(booking_payment)
			.set({ paid_at: paidAt, paid_via: "offline", offline_note: "Auto-matched from bank" })
			.where(and(eq(booking_payment.id, candidate.id), isNull(booking_payment.paid_at)))
			.returning({ id: booking_payment.id });
		if (stamped.length) await rollUpBookingPaidAmounts(candidate.booking_id);
	}
}
