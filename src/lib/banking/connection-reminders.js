import { eq } from "drizzle-orm";
import { db } from "@/db/index.js";
import { bank_account } from "@/db/schema/entities/bank_account.js";
import { getVenueById } from "@/db/queries/venue.js";
import { listStaffUsersSubscribedTo } from "@/db/queries/staff-notifications.js";
import { sendBankConnectionReminder } from "@/utils/email/bank-emails.js";
import { MONZO_CONSENT_DAYS } from "./providers/monzo.js";
import { reminderDue } from "./connection-health.js";
import { listActiveBankAccounts } from "./sync.js";

const DAY_MS = 24 * 60 * 60 * 1000;
export const BANK_ALERTS_KEY = "bank-connection-alerts";

/** How long each provider's approval lasts once given, in days (null: doesn't lapse). */
const CONSENT_DAYS = { monzo: MONZO_CONSENT_DAYS };

/**
 * Record that the admin has just (re)authorised an account: start the
 * consent clock and clear the reminders sent for the previous one.
 */
export async function recordAuthorised(account, now = new Date()) {
	const days = CONSENT_DAYS[account.provider];
	await db
		.update(bank_account)
		.set({
			auth_expires_at: days ? new Date(now.getTime() + days * DAY_MS) : null,
			auth_reminders_sent: {},
		})
		.where(eq(bank_account.id, account.id));
}

/**
 * Email staff (opted in to `bank-connection-alerts`) about any connection
 * that's about to lapse or has stopped. Runs after the morning bank sync,
 * so "down" reflects today's attempt. Each reminder stage goes once.
 */
export async function sendBankConnectionReminders(now = new Date()) {
	const accounts = await listActiveBankAccounts();
	const due = accounts
		.map((a) => ({ account: a, due: reminderDue(a, now) }))
		.filter((x) => x.due);
	if (due.length === 0) return [];

	const recipients = await listStaffUsersSubscribedTo(BANK_ALERTS_KEY);
	const results = [];
	for (const { account, due: d } of due) {
		const venue = await getVenueById(account.venue_id);
		let sent = 0;
		for (const r of recipients) {
			try {
				await sendBankConnectionReminder({
					account,
					health: d.health,
					venueName: venue?.name ?? "The Assembly Rooms",
					to: r.email,
				});
				sent++;
			} catch (err) {
				console.error("[bank-reminder]", r.email, err?.message || err);
			}
		}
		if (sent > 0) {
			await db
				.update(bank_account)
				.set({ auth_reminders_sent: { ...(account.auth_reminders_sent ?? {}), [d.key]: now.toISOString() } })
				.where(eq(bank_account.id, account.id));
		}
		results.push({ bank_account_id: account.id, label: account.label, stage: d.key, sent });
	}
	return results;
}
