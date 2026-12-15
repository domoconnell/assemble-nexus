import { sendRaw } from "./email.service.js";

/**
 * "Your bank connection needs renewing" emails to staff. Built here and
 * sent with `sendRaw` (no SendGrid template), short enough to act on from
 * a phone: one line on what's happening, one button to the renew page.
 */

function baseUrl() {
	return (process.env.BASE_URL || "").replace(/\/$/, "");
}

function esc(s) {
	return String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

const dateFmt = new Intl.DateTimeFormat("en-GB", {
	weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London",
});

function wording(account, health) {
	const name = account.label;
	if (health.status === "down") {
		return {
			subject: `${name} has stopped syncing: renew the connection`,
			heading: `${name} isn't syncing`,
			body: "Nexus can't read the account, so new payments aren't coming in and balances show the last known figure. Renewing takes a minute.",
		};
	}
	const when = account.auth_expires_at ? dateFmt.format(new Date(account.auth_expires_at)) : null;
	const days = health.daysLeft === 1 ? "tomorrow" : `in ${health.daysLeft} days`;
	return {
		subject: `${name} connection expires ${days}: renew it`,
		heading: `${name} needs renewing ${days}`,
		body: `The bank's approval for Nexus runs out${when ? ` on ${when}` : ""}. Renew it before then and syncing carries on without a gap.`,
	};
}

export async function sendBankConnectionReminder({ account, health, venueName, to }) {
	const { subject, heading, body } = wording(account, health);
	const href = `${baseUrl()}/bank/renew/${account.id}`;
	const html = `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border-radius:10px;padding:28px">
<tr><td>
<div style="font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#71717a">${esc(venueName)} · Nexus</div>
<h1 style="font-size:21px;margin:8px 0 14px">${esc(heading)}</h1>
<p style="font-size:15px;line-height:1.5;margin:0 0 24px">${esc(body)}</p>
<p style="margin:0"><a href="${esc(href)}" style="background:#111;color:#fff;text-decoration:none;padding:14px 22px;border-radius:8px;display:inline-block;font-weight:600;font-size:16px">Renew the connection</a></p>
</td></tr></table>
</td></tr></table></body></html>`;
	const text = `${heading}\n\n${body}\n\nRenew: ${href}\n`;
	await sendRaw({ to, subject, html, text });
}
