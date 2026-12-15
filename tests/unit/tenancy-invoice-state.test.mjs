import { describe, it, expect } from "vitest";
import { tenancyInvoicePaymentState } from "@/lib/tenancies/invoice-state.js";

describe("tenancyInvoicePaymentState", () => {
	it("treats a paid invoice as paid, dated by paid_at", () => {
		const s = tenancyInvoicePaymentState({
			status: "paid",
			paid_at: "2026-09-01T14:18:53Z",
			dd_charge_status: "succeeded",
			dd_charged_at: "2026-09-01T07:01:00Z",
		});
		expect(s.paid).toBe(true);
		expect(s.paidByDirectDebit).toBe(true);
		expect(s.collecting).toBe(false);
		expect(s.paidAt.toISOString()).toBe("2026-09-01T14:18:53.000Z");
	});

	it("counts a succeeded DD charge as paid before the webhook marks it", () => {
		const s = tenancyInvoicePaymentState({
			status: "issued",
			dd_charge_status: "succeeded",
			dd_charged_at: "2026-09-01T07:01:00Z",
		});
		expect(s.paid).toBe(true);
		expect(s.paidAt.toISOString()).toBe("2026-09-01T07:01:00.000Z");
	});

	it("says collecting only while a DD charge is in flight", () => {
		expect(tenancyInvoicePaymentState({ status: "issued", dd_charge_status: "processing" }).collecting).toBe(true);
		expect(tenancyInvoicePaymentState({ status: "issued", dd_charge_status: "pending" }).collecting).toBe(true);
	});

	it("does not promise collection for an issued invoice that was never charged", () => {
		const s = tenancyInvoicePaymentState({ status: "issued", dd_charge_status: null });
		expect(s).toMatchObject({ paid: false, collecting: false, paidAt: null });
	});

	it("does not promise collection after a failed charge", () => {
		const s = tenancyInvoicePaymentState({ status: "issued", dd_charge_status: "requires_payment_method" });
		expect(s.collecting).toBe(false);
	});

	it("marks a manually reconciled payment as paid but not by DD", () => {
		const s = tenancyInvoicePaymentState({ status: "paid", paid_at: "2026-07-01T00:00:00Z" });
		expect(s.paidByDirectDebit).toBe(false);
	});
});
