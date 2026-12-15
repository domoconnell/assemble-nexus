import { sendTemplate } from "./email.service.js";
import { getEmailTemplate } from "./templates.js";
import { getVenueById } from "@/db/queries/venue.js";
import { tenancyInvoicePaymentState } from "@/lib/tenancies/invoice-state.js";

function baseUrl() {
	return (process.env.BASE_URL || "").replace(/\/$/, "");
}

/**
 * Send a template, never letting an email problem break the flow that
 * triggered it. Pass `strict` where the email IS the point (an admin
 * clicking "Send", the invoice run): a missing recipient, an unwired
 * template or a SendGrid rejection then throws, so the caller can report
 * it instead of claiming the email went.
 */
async function safeSend(templateKey, to, data, { attachments, strict = false } = {}) {
	if (!to) {
		if (strict) throw new Error("No email address to send to.");
		return;
	}
	// Templates without a SendGrid id yet are expected during dev; skip
	// silently rather than spamming console.error on every flow that
	// touches them. Real send failures still log.
	const entry = getEmailTemplate(templateKey);
	if (!entry.templateId) {
		if (strict) throw new Error(`Email template "${templateKey}" is not set up in SendGrid.`);
		console.info(`[email:${templateKey}] not wired in SendGrid yet - skipping send.`);
		return;
	}
	try {
		await sendTemplate(templateKey, to, data, attachments ? { attachments } : undefined);
	} catch (err) {
		console.error(`[email:${templateKey}]`, err?.message || err);
		if (strict) throw err;
	}
}

const dateTimeFmt = new Intl.DateTimeFormat("en-GB", {
	weekday: "short", day: "numeric", month: "long", year: "numeric",
	hour: "2-digit", minute: "2-digit", timeZone: "Europe/London",
});

function deriveRoomNames(lines) {
	if (!Array.isArray(lines)) return "";
	return Array.from(new Set(lines.map((l) => l.room_name).filter(Boolean))).join(", ");
}

function dayOfMonthLabel(d) {
	const n = Number(d) || 1;
	const s = ["th", "st", "nd", "rd"];
	const v = n % 100;
	return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

/**
 * Dual-purpose "welcome" email. Sent when the admin clicks "Send welcome
 * email" on a tenancy that has a draft agreement, no signed agreement, and
 * no active DD. The link goes to the agreement-sign page; signing there
 * chains the tenant on to DD setup automatically.
 */
export async function sendTenancyWelcomeEmail({ tenancy, agreement, contactEmail, contactFirstName, lines }) {
	const venue = await getVenueById(tenancy.venue_id);
	await safeSend("tenancy-welcome", contactEmail, {
		venue_name: venue?.name ?? "",
		first_name: contactFirstName ?? "",
		organisation_name: tenancy.organisation_name ?? "",
		room_name: deriveRoomNames(lines),
		agreement_url: `${baseUrl()}/tenancy/agreement/${agreement.token}`,
	});
}

/**
 * Sent when an admin clicks "Send" on an individual agreement (drafted or
 * re-issued). Always points at the agreement-sign URL; if the tenancy
 * still needs DD, signing there will chain to DD setup.
 */
export async function sendTenancyAgreementSendEmail({ tenancy, agreement, contactEmail, contactFirstName, lines }) {
	const venue = await getVenueById(tenancy.venue_id);
	await safeSend("tenancy-agreement-send", contactEmail, {
		venue_name: venue?.name ?? "",
		first_name: contactFirstName ?? "",
		organisation_name: tenancy.organisation_name ?? "",
		room_name: deriveRoomNames(lines),
		agreement_url: `${baseUrl()}/tenancy/agreement/${agreement.token}`,
	});
}

/**
 * Send the post-signature confirmation. The caller must pass `pdfBuffer`
 * (the rendered, signed agreement) so the same bytes that just got
 * persisted to S3 are attached to the email - one source of truth, no
 * second render.
 */
export async function sendTenancyAgreementSignedEmail({
	tenancy,
	agreement,
	contactEmail,
	contactFirstName,
	pdfBuffer,
}) {
	const venue = await getVenueById(tenancy.venue_id);
	const ddUrl =
		tenancy.org_dd_token && !tenancy.org_direct_debit_ready_at
			? `${baseUrl()}/tenancy/${tenancy.org_dd_token}/direct-debit`
			: "";

	const attachments = pdfBuffer
		? [
			{
				content: pdfBuffer.toString("base64"),
				filename:
					`tenancy-agreement-${slugify(tenancy.organisation_name) || "signed"}.pdf`,
				type: "application/pdf",
				disposition: "attachment",
			},
		]
		: undefined;

	await safeSend("tenancy-agreement-signed", contactEmail, {
		venue_name: venue?.name ?? "",
		first_name: contactFirstName ?? "",
		organisation_name: tenancy.organisation_name ?? "",
		signed_at: agreement?.signed_at
			? dateTimeFmt.format(new Date(agreement.signed_at))
			: "",
		direct_debit_url: ddUrl,
		needs_direct_debit: !!ddUrl,
	}, { attachments });
}

function slugify(s) {
	return String(s ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
}

const monthFmt = new Intl.DateTimeFormat("en-GB", {
	month: "long",
	year: "numeric",
	timeZone: "Europe/London",
});

const dateFmt = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "Europe/London",
});

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });

function periodLabel(periodYm) {
	if (!periodYm) return "";
	const [y, m] = periodYm.split("-").map(Number);
	return monthFmt.format(new Date(Date.UTC(y, m - 1, 1)));
}

/**
 * Email a tenancy invoice to the tenant with the rendered PDF attached so
 * the recipient gets a self-contained record. Strict: throws if the email
 * can't be sent, because every caller needs to know.
 *
 * The wording follows the invoice's payment state: a paid invoice goes out
 * on its own template as a record, one with a DD charge in flight says
 * we're collecting it, and anything else is simply due.
 */
export async function sendTenancyInvoiceEmail({
	tenancy,
	invoice,
	contactEmail,
	contactFirstName,
	pdfBuffer,
}) {
	const venue = await getVenueById(tenancy.venue_id);
	const attachments = pdfBuffer
		? [
			{
				content: pdfBuffer.toString("base64"),
				filename: `tenancy-invoice-${invoice.reference}.pdf`,
				type: "application/pdf",
				disposition: "attachment",
			},
		]
		: undefined;

	const state = tenancyInvoicePaymentState(invoice);
	const paidLabel = state.paid
		? [
			state.paidByDirectDebit ? "Paid by Direct Debit" : "Paid",
			state.paidAt ? dateFmt.format(state.paidAt) : null,
		].filter(Boolean).join(", ")
		: "";
	await safeSend(
		state.paid ? "tenancy-invoice-paid" : "tenancy-invoice",
		contactEmail,
		{
			venue_name: venue?.name ?? "",
			first_name: contactFirstName ?? "",
			organisation_name: tenancy.organisation_name ?? "",
			reference: invoice.reference ?? "",
			period: periodLabel(invoice.period_ym),
			amount: gbp.format((invoice.total_cents ?? 0) / 100),
			due_label: invoice.issued_at
				? `Issued ${dateFmt.format(new Date(invoice.issued_at))}`
				: "on receipt",
			auto_billed: state.collecting,
			paid: state.paid,
			paid_label: paidLabel,
		},
		{ attachments, strict: true },
	);
}

export async function sendTenancyAgreementCancelledEmail({ tenancy, agreement, contactEmail, contactFirstName }) {
	const venue = await getVenueById(tenancy.venue_id);
	await safeSend("tenancy-agreement-cancelled", contactEmail, {
		venue_name: venue?.name ?? "",
		first_name: contactFirstName ?? "",
		organisation_name: tenancy.organisation_name ?? "",
		cancelled_reason: agreement?.cancelled_reason ?? "",
	});
}

/**
 * Stand-alone "please set up your direct debit" email. Sent to the
 * organisation's primary contact - the mandate is owned by the org so
 * one email serves any number of tenancies / one-off charges.
 */
export async function sendOrganisationDdSetupEmail({ organisation, contactEmail, contactFirstName }) {
	const venue = await getVenueById(organisation.venue_id);
	await safeSend("tenancy-dd-setup", contactEmail, {
		venue_name: venue?.name ?? "",
		first_name: contactFirstName ?? "",
		organisation_name: organisation.name ?? "",
		direct_debit_url: `${baseUrl()}/tenancy/${organisation.dd_token}/direct-debit`,
	});
}

/**
 * Confirmation that the mandate was captured successfully. The
 * invoice-day note is omitted because a single org can have many
 * tenancies on different days; the welcome / agreement emails carry
 * the per-tenancy detail when each tenancy is set up.
 */
export async function sendOrganisationDdReadyEmail({ organisation, contactEmail, contactFirstName }) {
	const venue = await getVenueById(organisation.venue_id);
	await safeSend("tenancy-dd-ready", contactEmail, {
		venue_name: venue?.name ?? "",
		first_name: contactFirstName ?? "",
		organisation_name: organisation.name ?? "",
		invoice_day_of_month: "",
	});
}
