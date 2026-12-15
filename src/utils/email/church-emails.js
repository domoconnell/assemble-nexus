import { sendRaw } from "./email.service.js";
import { getCurrentVenue } from "@/db/queries/venue.js";
import {
	describeSchedule,
	formatDate,
	formatTimeRange,
	formatYmd,
	personName,
} from "@/lib/church/describe.js";

/**
 * Emails for the /assemble church booking portal. Unlike the rest of the
 * system these don't use SendGrid dynamic templates: the HTML is built
 * here and sent through the API with `sendRaw`, so the wording lives in
 * the repo next to the portal it describes.
 *
 * Church bookings need no approval, so the email *is* the confirmation.
 * It goes to whoever made the change, whoever originally booked it, the
 * named contact for the day, and the venue's contact address so the
 * Assembly Rooms team knows the room is in use. Failures are logged and
 * swallowed - a booking is never rolled back because an email bounced.
 */

const MAX_LISTED_DATES = 12;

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

function layout({ venueName, heading, bodyHtml, cta }) {
	const button = cta
		? `<p style="margin:28px 0 8px"><a href="${esc(cta.href)}" style="background:#111;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:600">${esc(cta.label)}</a></p>`
		: "";
	return `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:10px;padding:32px">
<tr><td>
<div style="font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#71717a">${esc(venueName)} · Church bookings</div>
<h1 style="font-size:22px;margin:8px 0 20px">${esc(heading)}</h1>
${bodyHtml}
${button}
</td></tr></table>
</td></tr></table></body></html>`;
}

function detailRows(rows) {
	return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;font-size:14px;line-height:1.5;margin:0 0 16px">${rows
		.filter(([, v]) => v)
		.map(
			([k, v]) =>
				`<tr><td style="color:#71717a;padding:4px 12px 4px 0;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:4px 0">${v}</td></tr>`,
		)
		.join("")}</table>`;
}

function dateList(title, items) {
	if (!items.length) return "";
	return `<p style="font-size:14px;margin:16px 0 6px;font-weight:600">${esc(title)}</p><ul style="font-size:14px;line-height:1.6;margin:0;padding-left:20px">${items
		.map((i) => `<li>${i}</li>`)
		.join("")}</ul>`;
}

function recipientsFor({ actor, booking, venue }) {
	const out = new Map();
	const add = (email) => {
		const e = String(email || "").trim().toLowerCase();
		if (e && !out.has(e)) out.set(e, true);
	};
	add(actor?.email);
	add(booking.booked_by?.email);
	add(booking.contact_email);
	add(venue?.contact_email);
	return [...out.keys()];
}

async function sendEach(recipients, subject, html, text) {
	await Promise.all(
		recipients.map(async (to) => {
			try {
				await sendRaw({ to, subject, html, text });
			} catch (err) {
				console.error("[church-email] send failed", to, err?.message || err);
			}
		}),
	);
}

const HEADINGS = {
	confirmed: "Your room booking is confirmed",
	changed: "A church booking has been changed",
	cancelled: "A church booking has been cancelled",
};

/**
 * @param {object} args
 * @param {"confirmed"|"changed"|"cancelled"} args.kind
 * @param {object} args.booking   church booking as returned by getChurchBooking
 * @param {object} args.actor     the signed-in user who made the change
 * @param {Array}  [args.upcoming] next dates `{ starts_at, ends_at }`
 * @param {Array}  [args.skipped]  dates left out because of a clash `{ ymd, reason }`
 * @param {string} [args.note]     one line on what changed (e.g. a single date cancelled)
 */
export async function sendChurchBookingEmail({ kind, booking, actor, upcoming = [], skipped = [], note = null }) {
	const venue = await getCurrentVenue();
	const venueName = venue?.name ?? "The Assembly Rooms";
	const link = `${baseUrl()}/assemble/bookings/${booking.id}`;
	const rooms = booking.rooms.map((r) => r.name).join(", ");
	const contact = booking.contact_name || booking.contact_email
		? [booking.contact_name, booking.contact_email].filter(Boolean).map(esc).join(" · ")
		: null;

	const intro = {
		confirmed: `${esc(personName(actor))} has booked rooms for church use. Church bookings don't need approval, so this is confirmed - the rooms are held for you.`,
		changed: `${esc(personName(actor))} has changed this church booking.`,
		cancelled: `${esc(personName(actor))} has cancelled this church booking. The rooms are free again for these times.`,
	}[kind];

	const listed = upcoming.slice(0, MAX_LISTED_DATES).map(
		(o) => `${esc(formatDate(o.starts_at))}, ${esc(formatTimeRange(o.starts_at, o.ends_at))}`,
	);
	if (upcoming.length > MAX_LISTED_DATES) {
		listed.push(`…and ${upcoming.length - MAX_LISTED_DATES} more - see the booking for the full list.`);
	}

	const bodyHtml = `<p style="font-size:15px;line-height:1.55;margin:0 0 16px">${intro}</p>
${note ? `<p style="font-size:15px;line-height:1.55;margin:0 0 16px;padding:10px 12px;background:#f4f4f5;border-radius:6px">${esc(note)}</p>` : ""}
${detailRows([
	["What", esc(booking.reason)],
	["When", esc(describeSchedule(booking))],
	["Rooms", esc(rooms)],
	["Running it", contact],
	["Booked by", esc(personName(booking.booked_by))],
	["Notes", booking.notes ? esc(booking.notes).replace(/\n/g, "<br>") : null],
])}
${kind === "cancelled" ? "" : dateList("Upcoming dates", listed)}
${dateList(
	"Not booked (the room was already taken)",
	skipped.map((s) => `${esc(formatYmd(s.ymd))}${s.reason ? ` - ${esc(s.reason)}` : ""}`),
)}`;

	const subject = `${{ confirmed: "Confirmed", changed: "Changed", cancelled: "Cancelled" }[kind]}: ${booking.reason} · ${rooms}`;
	const text = [
		HEADINGS[kind],
		"",
		note,
		`What: ${booking.reason}`,
		`When: ${describeSchedule(booking)}`,
		`Rooms: ${rooms}`,
		skipped.length ? `Not booked (already taken): ${skipped.map((s) => formatYmd(s.ymd)).join(", ")}` : null,
		"",
		link,
	]
		.filter((l) => l !== null)
		.join("\n");

	const html = layout({
		venueName,
		heading: HEADINGS[kind],
		bodyHtml,
		cta: kind === "cancelled" ? { href: `${baseUrl()}/assemble`, label: "Open the church calendar" } : { href: link, label: "View the booking" },
	});
	await sendEach(recipientsFor({ actor, booking, venue }), subject, html, text);
}

/**
 * Sent when a church admin gives someone access to the portal. No token:
 * the link takes them to /assemble, where they sign in with this address.
 */
export async function sendChurchWelcomeEmail({ to, firstName, addedBy, isAdmin }) {
	const venue = await getCurrentVenue();
	const venueName = venue?.name ?? "The Assembly Rooms";
	const url = `${baseUrl()}/assemble`;
	const can = isAdmin
		? "book rooms for church use, and add or remove other church bookers"
		: "see when the rooms are free and book them for church use";
	const bodyHtml = `<p style="font-size:15px;line-height:1.55;margin:0 0 12px">Hi ${esc(firstName || "there")},</p>
<p style="font-size:15px;line-height:1.55;margin:0 0 12px">${esc(personName(addedBy))} has given you access to the church booking portal at ${esc(venueName)}. You can ${esc(can)}.</p>
<p style="font-size:15px;line-height:1.55;margin:0">There's no password: open the portal, enter <strong>${esc(to)}</strong>, and we'll email you a sign-in link.</p>`;
	try {
		await sendRaw({
			to,
			subject: `You can now book rooms at ${venueName}`,
			html: layout({ venueName, heading: "Welcome to church bookings", bodyHtml, cta: { href: url, label: "Open the portal" } }),
			text: `${personName(addedBy)} has given you access to the church booking portal at ${venueName}. Sign in at ${url} with ${to} - we'll email you a link.`,
		});
		return null;
	} catch (err) {
		console.error("[church-email] welcome failed", to, err?.message || err);
		return err?.message || "Couldn't send the welcome email.";
	}
}
