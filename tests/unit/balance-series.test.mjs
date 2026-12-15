import { describe, expect, it } from "vitest";
import { carryForwardBalances } from "@/lib/banking/balance-series.js";

const row = (day, acct, cleared) => ({
	bucket_start: new Date(`2026-12-0${day}T00:00:00Z`),
	bank_account_id: acct,
	cleared_minor: cleared,
	effective_minor: cleared,
	currency: "GBP",
});

describe("carryForwardBalances", () => {
	it("carries a missing account's last balance instead of dropping to zero", () => {
		const out = carryForwardBalances([
			row(1, "monzo", 900000),
			row(1, "stripe", 0),
			row(2, "stripe", 0), // Monzo connection down
			row(3, "monzo", 905000),
			row(3, "stripe", 0),
		]);
		expect(out.map((p) => p.cleared_minor)).toEqual([900000, 900000, 905000]);
		expect(out.map((p) => p.estimated)).toEqual([false, true, false]);
		expect(out[1].stale_account_ids).toEqual(["monzo"]);
	});

	it("seeds from the last balance before the range", () => {
		const out = carryForwardBalances([row(2, "stripe", 100)], [
			{ bank_account_id: "monzo", cleared_minor: 5000, effective_minor: 5000, currency: "GBP" },
		]);
		expect(out[0].cleared_minor).toBe(5100);
		expect(out[0].estimated).toBe(true);
	});

	it("only counts an account from its first known balance", () => {
		const out = carryForwardBalances([row(1, "stripe", 100), row(2, "stripe", 100), row(2, "monzo", 5000)]);
		expect(out.map((p) => p.cleared_minor)).toEqual([100, 5100]);
		expect(out[0].estimated).toBe(false);
	});
});
