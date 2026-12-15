import { describe, expect, it } from "vitest";
import {
	acronym,
	hasNameSignal,
	learnPayeeRules,
	payeeKeys,
	pickBookingPaymentForRef,
	ruleFor,
} from "@/lib/banking/match-rules.js";

describe("acronym", () => {
	it("skips joining words", () => {
		expect(acronym("Associated Board of Royal Schools of Music")).toBe("ABRSM");
		expect(acronym("Alcoholics Anonymous")).toBe("AA");
	});
	it("needs two significant words", () => {
		expect(acronym("Lincoln")).toBeNull();
		expect(acronym("")).toBeNull();
	});
});

describe("hasNameSignal", () => {
	const abrsm = { organisation_id: "o1", organisation_name: "Associated Board of Royal Schools of Music" };
	const aa = { organisation_id: "o2", organisation_name: "Alcoholics Anonymous" };

	it("matches an acronym prefixing a membership number", () => {
		expect(hasNameSignal({ counterparty_name: "Abrsm10007150", reference: "ABRSM10007150" }, abrsm)).toBe(true);
	});
	it("matches a two-letter acronym only as a whole word", () => {
		expect(hasNameSignal({ counterparty_name: "Alexandra Cheshire", reference: "Newark AA" }, aa)).toBe(true);
		expect(hasNameSignal({ counterparty_name: "Aaron Smith", reference: "rent" }, aa)).toBe(false);
	});
	it("matches a payer who has paid the organisation before", () => {
		const tx = { counterparty_name: "Felicity Wilson", counterparty_account: "90028622", reference: "rent" };
		expect(hasNameSignal(tx, aa)).toBe(false);
		const knownPayerKeys = new Map([["o2", new Set(["acct:90028622"])]]);
		expect(hasNameSignal(tx, aa, { knownPayerKeys })).toBe(true);
	});
	it("still matches on a name token", () => {
		expect(hasNameSignal({ counterparty_name: "Lincoln College", reference: "AU/4295" }, { organisation_name: "Lincoln College" })).toBe(true);
	});
});

describe("payeeKeys", () => {
	it("orders account, merchant group, name", () => {
		expect(
			payeeKeys({
				counterparty_account: "12-34 56",
				counterparty_name: "Olilo Mobile",
				raw_payload: { merchant: { group_id: "grp_1" } },
			}),
		).toEqual(["acct:123456", "merchant:grp_1", "name:OLILOMOBILE"]);
	});
});

describe("pickBookingPaymentForRef", () => {
	const at = (d) => new Date(`2026-11-${d}T10:00:00Z`);
	it("prefers an unpaid payment of the same amount", () => {
		const r = pickBookingPaymentForRef(
			[
				{ id: "dep", amount_cents: 1000, created_at: at(1) },
				{ id: "bal", amount_cents: 3000, created_at: at(2) },
			],
			3000,
		);
		expect(r).toEqual({ payment: expect.objectContaining({ id: "bal" }), markPaid: true });
	});
	it("links a part payment without marking it paid", () => {
		const r = pickBookingPaymentForRef([{ id: "bal", amount_cents: 3000, created_at: at(2) }], 1000);
		expect(r.payment.id).toBe("bal");
		expect(r.markPaid).toBe(false);
	});
	it("falls back to the paid payment when an admin consolidated the split", () => {
		// BK-3BC143: deposit + balance removed, one £75 payment marked paid,
		// first £18.75 already linked; the £56.25 should join it.
		const r = pickBookingPaymentForRef(
			[
				{ id: "dep", amount_cents: 1875, created_at: at(1), deleted_at: at(9) },
				{ id: "bal", amount_cents: 5625, created_at: at(1), deleted_at: at(9) },
				{ id: "all", amount_cents: 7500, created_at: at(9), paid_at: at(9), linked: true },
			],
			5625,
		);
		expect(r).toEqual({ payment: expect.objectContaining({ id: "all" }), markPaid: false });
	});
	it("uses the latest removed payment on a cancelled booking", () => {
		const r = pickBookingPaymentForRef(
			[
				{ id: "a", amount_cents: 18000, created_at: at(1), deleted_at: at(5) },
				{ id: "b", amount_cents: 54000, created_at: at(3), deleted_at: at(5) },
			],
			46125,
		);
		expect(r.payment.id).toBe("b");
		expect(r.markPaid).toBe(false);
	});
	it("returns null for a booking with no payments", () => {
		expect(pickBookingPaymentForRef([], 100)).toBeNull();
	});
});

describe("learnPayeeRules", () => {
	const olilo = (at, id = "internet") => ({
		keys: ["merchant:grp_olilo", "name:OLILOMOBILE"],
		at,
		target: { kind: "recurring", id },
	});

	it("learns a consistent payee", () => {
		const rules = learnPayeeRules([olilo("2026-06-05"), olilo("2026-07-05")]);
		expect(ruleFor({ counterparty_name: "Olilo Mobile" }, rules)).toEqual({ kind: "recurring", id: "internet" });
	});
	it("abstains when recent lines disagree", () => {
		const rules = learnPayeeRules([olilo("2026-06-05"), olilo("2026-07-05", "phone")]);
		expect(ruleFor({ counterparty_name: "Olilo Mobile" }, rules)).toBeNull();
	});
	it("only looks at the most recent lines", () => {
		const rules = learnPayeeRules(
			[olilo("2026-01-05", "phone"), olilo("2026-06-05"), olilo("2026-07-05"), olilo("2026-08-05")],
			{ lookback: 3 },
		);
		expect(ruleFor({ counterparty_name: "Olilo Mobile" }, rules)?.id).toBe("internet");
	});
});
