/**
 * Is a bank connection healthy, about to lapse, or down? And which
 * reminder (if any) is due today? Pure, so the timing rules are tested
 * (`tests/unit/bank-connection-health.test.mjs`).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// A nightly sync that hasn't succeeded for this long has stopped.
const STALE_MS = 36 * 60 * 60 * 1000;
// Remind this many days ahead, then daily once it's down.
export const REMINDER_DAYS = [14, 7, 3, 1];

/**
 * @returns {{ status: "ok" | "expiring" | "down", daysLeft: number | null, reason: string | null }}
 */
export function connectionHealth(account, now = new Date()) {
	const expiresAt = account.auth_expires_at ? new Date(account.auth_expires_at) : null;
	const daysLeft = expiresAt ? Math.ceil((expiresAt - now) / DAY_MS) : null;
	const lastOk = account.last_synced_at ? new Date(account.last_synced_at) : null;

	if (expiresAt && expiresAt <= now) {
		return { status: "down", daysLeft, reason: "The bank's approval has run out." };
	}
	if (account.last_sync_error) {
		return { status: "down", daysLeft, reason: account.last_sync_error };
	}
	if (lastOk && now - lastOk > STALE_MS) {
		return { status: "down", daysLeft, reason: "It hasn't synced since the last run." };
	}
	if (daysLeft != null && daysLeft <= REMINDER_DAYS[0]) {
		return { status: "expiring", daysLeft, reason: null };
	}
	return { status: "ok", daysLeft, reason: null };
}

/**
 * The reminder due for this account today, or null. One per lead time
 * (14, 7, 3, 1 days out; only the nearest one that's due, so a consent
 * first seen at 5 days doesn't send the 14- and 7-day ones too), then one
 * a day while it's down. `auth_reminders_sent` holds the stages sent.
 */
export function reminderDue(account, now = new Date()) {
	const health = connectionHealth(account, now);
	const sent = account.auth_reminders_sent ?? {};
	if (health.status === "down") {
		const key = `down:${now.toISOString().slice(0, 10)}`;
		return sent[key] ? null : { key, health };
	}
	if (health.status !== "expiring") return null;
	const stage = REMINDER_DAYS.filter((d) => health.daysLeft <= d).pop();
	const key = `d${stage}`;
	// Anything nearer already sent covers this one.
	if (REMINDER_DAYS.some((d) => d <= stage && sent[`d${d}`])) return null;
	return { key, health };
}
