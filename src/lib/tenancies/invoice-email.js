import {
	getInvoiceById,
	getTenancyById,
	listInvoiceLines,
} from "@/db/queries/tenancies.js";
import { getVenueById } from "@/db/queries/venue.js";
import { buildTenancyInvoicePdfBuffer } from "./invoice-pdf.js";
import { sendTenancyInvoiceEmail } from "@/utils/email/tenancy-emails.js";

/**
 * Render a tenancy invoice's PDF and email it to the tenancy's contact
 * (the tenancy override, else the organisation's primary contact). Shared
 * by the admin "Send" button and the daily invoice run, which emails each
 * invoice as it's issued.
 *
 * Re-reads the invoice so the email reflects any DD charge submitted
 * since it was created. Throws when there's nobody to send to or the send
 * fails; `to` overrides the recipient (used to preview an invoice email).
 */
export async function emailTenancyInvoice({ invoiceId, venueId, to }) {
	const inv = await getInvoiceById(invoiceId, { venueId });
	if (!inv) throw new Error("Invoice not found.");
	if (inv.status === "void") throw new Error("Invoice has been voided.");
	const t = await getTenancyById(inv.tenancy_id, { venueId });
	if (!t) throw new Error("Tenancy not found.");
	const recipient = to ?? t.contact_email;
	if (!recipient) {
		throw new Error(
			"No contact email on this tenancy. Add a primary contact on the organisation first.",
		);
	}
	const [lines, venue] = await Promise.all([
		listInvoiceLines(inv.id),
		getVenueById(venueId),
	]);
	const pdfBuffer = await buildTenancyInvoicePdfBuffer({
		invoice: inv,
		lines,
		tenancy: t,
		venue,
	});
	await sendTenancyInvoiceEmail({
		tenancy: t,
		invoice: inv,
		contactEmail: recipient,
		contactFirstName: t.contact_first_name,
		pdfBuffer,
	});
	return { invoice: inv, tenancy: t, to: recipient };
}
