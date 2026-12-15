import { describe, expect, it } from "vitest";
import { connectionHealth, reminderDue } from "@/lib/banking/connection-health.js";

const now = new Date("2026-12-15T06:00:00Z");
const daysFromNow = (d) => new Date(now.getTime() + d * 24 * 60 * 60 * 1000);
const healthy = { last_synced_at: now, last_sync_error: null };

describe("connectionHealth", () => {
	it("is ok well before expiry", () => {
		expect(connectionHealth({ ...healthy, auth_expires_at: daysFromNow(60) }, now).status).toBe("ok");
	});
	it("is expiring inside 14 days", () => {
		expect(connectionHealth({ ...healthy, auth_expires_at: daysFromNow(5) }, now)).toMatchObject({
			status: "expiring",
			daysLeft: 5,
		});
	});
	it("is down once expired, on a sync error, or when syncs stop", () => {
		expect(connectionHealth({ ...healthy, auth_expires_at: daysFromNow(-1) }, now).status).toBe("down");
		expect(connectionHealth({ ...healthy, last_sync_error: "Monzo token rejected" }, now).status).toBe("down");
		expect(connectionHealth({ last_synced_at: daysFromNow(-2) }, now).status).toBe("down");
	});
	it("is ok for a key that never lapses", () => {
		expect(connectionHealth(healthy, now).status).toBe("ok");
	});
});

describe("reminderDue", () => {
	it("sends the nearest lead-time reminder only once", () => {
		const acct = { ...healthy, auth_expires_at: daysFromNow(6) };
		expect(reminderDue(acct, now)?.key).toBe("d7");
		expect(reminderDue({ ...acct, auth_reminders_sent: { d7: "x" } }, now)).toBeNull();
	});
	it("doesn't backfill further-out reminders", () => {
		const acct = { ...healthy, auth_expires_at: daysFromNow(2), auth_reminders_sent: { d3: "x" } };
		expect(reminderDue(acct, now)).toBeNull();
		expect(reminderDue({ ...acct, auth_expires_at: daysFromNow(1) }, now)?.key).toBe("d1");
	});
	it("nags once a day while down", () => {
		const acct = { last_synced_at: daysFromNow(-3), last_sync_error: "Monzo token rejected" };
		expect(reminderDue(acct, now)?.key).toBe("down:2026-12-15");
		expect(reminderDue({ ...acct, auth_reminders_sent: { "down:2026-12-15": "x" } }, now)).toBeNull();
	});
	it("is quiet when healthy", () => {
		expect(reminderDue({ ...healthy, auth_expires_at: daysFromNow(40) }, now)).toBeNull();
	});
});
