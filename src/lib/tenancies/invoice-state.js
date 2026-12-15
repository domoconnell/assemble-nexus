/**
 * What the tenant should be told about a tenancy invoice: already paid,
 * being collected by direct debit right now, or simply due. Shared by the
 * invoice email and the PDF so the two never disagree.
 *
 * "Collecting" is driven by the charge actually in flight on the invoice,
 * not by the tenancy being set up for DD: an invoice issued before the
 * mandate existed was never charged, and telling the tenant "we'll collect
 * this" would be false.
 */
export function tenancyInvoicePaymentState(invoice) {
	const ddSucceeded = invoice?.dd_charge_status === "succeeded";
	const paid = invoice?.status === "paid" || ddSucceeded;
	const paidAt = paid ? invoice?.paid_at ?? (ddSucceeded ? invoice?.dd_charged_at : null) ?? null : null;
	const collecting =
		!paid &&
		invoice?.status === "issued" &&
		["pending", "processing"].includes(invoice?.dd_charge_status);
	return {
		paid,
		paidAt: paidAt ? new Date(paidAt) : null,
		paidByDirectDebit: paid && (ddSucceeded || !!invoice?.stripe_payment_intent_id),
		collecting,
	};
}
