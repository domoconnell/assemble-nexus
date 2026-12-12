/**
 * What a bank line was, in the shape the export API promises
 * (`docs/export-api.md`, "explanation"). Pure: the caller loads the
 * matched entities once per page into `lookups` (see
 * `loadExplanationLookups` in `db/queries/export.js`).
 *
 * `lookups` = {
 *   tenancyInvoices: Map<id, { reference, organisation_name, tenancy_label }>,
 *   bookingPayments: Map<id, { booking_reference, organisation_name, customer_organisation }>,
 *   ticketOrders:    Map<id, { reference, event_title }>,
 *   manualInvoices:  Map<id, { reference, organisation_name, customer_name }>,
 *   expenses:        Map<id, { description, supplier_name, category_key, category_name }>,
 *   recurringItems:  Map<id, { type, label }>,
 * }
 *
 * First match wins, in the contract's order. Returns `null` for a line
 * nobody has explained yet.
 */
export function explain(tx, lookups = {}) {
	const psp = tx.source === "stripe" || tx.source === "square";
	const cat = tx.category_uid ?? null;

	if (tx.is_church_transfer) return entry("church_transfer", { description: "Transfer to the church" });
	if (tx.is_transfer) return entry("transfer", { description: "Between the Rooms' own accounts" });
	if (psp && (cat === "stripe_fee" || cat === "square_fee")) {
		return entry("psp_fee", { description: tx.source === "square" ? "Square fee" : "Stripe fee" });
	}
	if (psp && (cat === "payout" || cat === "transfer")) {
		return entry("payout", { description: "Payout to the bank" });
	}

	const id = tx.matched_to_id;
	switch (tx.matched_to_type) {
		case "tenancy_invoice": {
			const r = lookups.tenancyInvoices?.get(id);
			return entry("tenancy_invoice", {
				ref: r?.reference ?? null,
				description: r?.organisation_name || r?.tenancy_label || null,
			});
		}
		case "booking_payment": {
			const r = lookups.bookingPayments?.get(id);
			return entry("booking_payment", {
				ref: r?.booking_reference ?? null,
				description: r?.organisation_name || "Individual booking",
			});
		}
		case "ticket_order": {
			const r = lookups.ticketOrders?.get(id);
			return entry("ticket_order", { ref: r?.reference ?? null, description: r?.event_title ?? null });
		}
		case "manual_invoice": {
			const r = lookups.manualInvoices?.get(id);
			return entry("manual_invoice", {
				ref: r?.reference ?? null,
				description: r?.organisation_name || r?.customer_name || null,
			});
		}
		case "expense": {
			const r = lookups.expenses?.get(id);
			const description = r
				? r.supplier_name
					? `${r.description} · ${r.supplier_name}`
					: r.description
				: null;
			return entry("expense", {
				category_key: r?.category_key ?? null,
				category_name: r?.category_name ?? null,
				description,
			});
		}
		case "recurring_cost_item": {
			const r = lookups.recurringItems?.get(id);
			return entry("recurring_cost_item", {
				category_key: r ? `recurring:${r.type}` : null,
				category_name: r?.label ?? null,
				description: r?.label ?? null,
			});
		}
		case "stripe_orphan":
			return entry("stripe_orphan", { description: "Card payment with no order behind it" });
		default:
			return null;
	}
}

function entry(type, { category_key = null, category_name = null, ref = null, description = null } = {}) {
	return { type, category_key, category_name, ref, description };
}

/**
 * The hirer of a booking as the export names it: the linked CRM
 * organisation, else the organisation the customer typed when booking,
 * else "Individual booking". Individuals are never named. Callers pass
 * `organisation_name` as null for organisations whose kind is
 * `individual`.
 */
export function hirerName({ organisation_name, customer_organisation } = {}) {
	return organisation_name || customer_organisation?.trim() || "Individual booking";
}
