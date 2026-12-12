import { describe, it, expect } from "vitest";
import { explain, hirerName } from "@/lib/export/explain.js";
import { encodeCursor, decodeCursor } from "@/lib/export/cursor.js";

const base = {
	source: "monzo",
	category_uid: null,
	is_transfer: false,
	is_church_transfer: false,
	matched_to_id: null,
	matched_to_type: null,
};
const tx = (over) => ({ ...base, ...over });
const empty = {
	tenancyInvoices: new Map(),
	bookingPayments: new Map(),
	ticketOrders: new Map(),
	manualInvoices: new Map(),
	expenses: new Map(),
	recurringItems: new Map(),
};
const lookups = (over) => ({ ...empty, ...over });
const shape = (type, rest = {}) => ({
	type,
	category_key: null,
	category_name: null,
	ref: null,
	description: null,
	...rest,
});

describe("explain", () => {
	it("church transfer wins over everything", () => {
		const t = tx({ is_church_transfer: true, is_transfer: true, matched_to_type: "expense", matched_to_id: "e1" });
		expect(explain(t, empty)).toEqual(shape("church_transfer", { description: "Transfer to the church" }));
	});

	it("transfer between the Rooms' own accounts", () => {
		expect(explain(tx({ is_transfer: true }), empty)).toEqual(
			shape("transfer", { description: "Between the Rooms' own accounts" }),
		);
	});

	it("PSP fees, named by provider", () => {
		expect(explain(tx({ source: "stripe", category_uid: "stripe_fee" }), empty)).toEqual(
			shape("psp_fee", { description: "Stripe fee" }),
		);
		expect(explain(tx({ source: "square", category_uid: "square_fee" }), empty)).toEqual(
			shape("psp_fee", { description: "Square fee" }),
		);
	});

	it("a fee category on a bank (not a PSP) is not a PSP fee", () => {
		expect(explain(tx({ source: "monzo", category_uid: "stripe_fee" }), empty)).toBeNull();
	});

	it("PSP payouts and transfers", () => {
		expect(explain(tx({ source: "stripe", category_uid: "payout" }), empty)).toEqual(
			shape("payout", { description: "Payout to the bank" }),
		);
		expect(explain(tx({ source: "square", category_uid: "transfer" }), empty)).toEqual(
			shape("payout", { description: "Payout to the bank" }),
		);
	});

	it("tenancy invoice: organisation, else tenancy label", () => {
		const t = tx({ matched_to_type: "tenancy_invoice", matched_to_id: "ti1" });
		const withOrg = lookups({
			tenancyInvoices: new Map([["ti1", { reference: "INV-0231", organisation_name: "Home Start", tenancy_label: "Lounge" }]]),
		});
		expect(explain(t, withOrg)).toEqual(shape("tenancy_invoice", { ref: "INV-0231", description: "Home Start" }));
		const noOrg = lookups({
			tenancyInvoices: new Map([["ti1", { reference: "INV-0231", organisation_name: null, tenancy_label: "Lounge" }]]),
		});
		expect(explain(t, noOrg)).toEqual(shape("tenancy_invoice", { ref: "INV-0231", description: "Lounge" }));
	});

	it("booking payment: organisation named", () => {
		const t = tx({ matched_to_type: "booking_payment", matched_to_id: "bp1" });
		const l = lookups({
			bookingPayments: new Map([["bp1", { booking_reference: "BK-0412", organisation_name: "Choral Society", customer_organisation: null }]]),
		});
		expect(explain(t, l)).toEqual(shape("booking_payment", { ref: "BK-0412", description: "Choral Society" }));
	});

	it("booking payment: an individual hirer is not named", () => {
		const t = tx({ matched_to_type: "booking_payment", matched_to_id: "bp1", counterparty_name: "A Person" });
		const l = lookups({
			bookingPayments: new Map([["bp1", { booking_reference: "BK-0413", organisation_name: null, customer_organisation: null }]]),
		});
		const e = explain(t, l);
		expect(e).toEqual(shape("booking_payment", { ref: "BK-0413", description: "Individual booking" }));
		expect(JSON.stringify(e)).not.toContain("A Person");
	});

	it("ticket order: event title", () => {
		const t = tx({ matched_to_type: "ticket_order", matched_to_id: "to1" });
		const l = lookups({ ticketOrders: new Map([["to1", { reference: "TO-1", event_title: "Jazz Night" }]]) });
		expect(explain(t, l)).toEqual(shape("ticket_order", { ref: "TO-1", description: "Jazz Night" }));
	});

	it("manual invoice: organisation, else customer name", () => {
		const t = tx({ matched_to_type: "manual_invoice", matched_to_id: "mi1" });
		const withOrg = lookups({
			manualInvoices: new Map([["mi1", { reference: "MI-0042", organisation_name: "Acme Ltd", customer_name: "Other" }]]),
		});
		expect(explain(t, withOrg)).toEqual(shape("manual_invoice", { ref: "MI-0042", description: "Acme Ltd" }));
		const noOrg = lookups({
			manualInvoices: new Map([["mi1", { reference: "MI-0042", organisation_name: null, customer_name: "Ad hoc Co" }]]),
		});
		expect(explain(t, noOrg)).toEqual(shape("manual_invoice", { ref: "MI-0042", description: "Ad hoc Co" }));
	});

	it("expense: category and description with supplier", () => {
		const t = tx({ matched_to_type: "expense", matched_to_id: "e1" });
		const l = lookups({
			expenses: new Map([["e1", { description: "Weekly clean", supplier_name: "Sparkle", category_key: "cleaning", category_name: "Cleaning" }]]),
		});
		expect(explain(t, l)).toEqual(
			shape("expense", { category_key: "cleaning", category_name: "Cleaning", description: "Weekly clean · Sparkle" }),
		);
	});

	it("expense with no category or supplier", () => {
		const t = tx({ matched_to_type: "expense", matched_to_id: "e1" });
		const l = lookups({
			expenses: new Map([["e1", { description: "Bits", supplier_name: null, category_key: null, category_name: null }]]),
		});
		expect(explain(t, l)).toEqual(shape("expense", { description: "Bits" }));
	});

	it("recurring cost item", () => {
		const t = tx({ matched_to_type: "recurring_cost_item", matched_to_id: "r1" });
		const l = lookups({ recurringItems: new Map([["r1", { type: "utilities", label: "Electric" }]]) });
		expect(explain(t, l)).toEqual(
			shape("recurring_cost_item", { category_key: "recurring:utilities", category_name: "Electric", description: "Electric" }),
		);
	});

	it("stripe orphan", () => {
		expect(explain(tx({ source: "stripe", matched_to_type: "stripe_orphan" }), empty)).toEqual(
			shape("stripe_orphan", { description: "Card payment with no order behind it" }),
		);
	});

	it("otherwise null", () => {
		expect(explain(tx({}), empty)).toBeNull();
		expect(explain(tx({ source: "stripe", category_uid: "payment" }), empty)).toBeNull();
	});
});

describe("hirerName", () => {
	it("organisation, then the customer's organisation, then Individual booking", () => {
		expect(hirerName({ organisation_name: "Choral Society", customer_organisation: "X" })).toBe("Choral Society");
		expect(hirerName({ organisation_name: null, customer_organisation: "Scouts" })).toBe("Scouts");
		expect(hirerName({ organisation_name: null, customer_organisation: "  " })).toBe("Individual booking");
		expect(hirerName(undefined)).toBe("Individual booking");
	});
});

describe("cursor", () => {
	it("round-trips and keeps microseconds", () => {
		const c = encodeCursor("2026-12-10T08:00:00.123456Z", "0b7e0c3e-2f4a-4b8e-9c1d-1234567890ab");
		expect(decodeCursor(c)).toEqual({ updatedAt: "2026-12-10T08:00:00.123456Z", id: "0b7e0c3e-2f4a-4b8e-9c1d-1234567890ab" });
	});
	it("rejects junk", () => {
		expect(decodeCursor("nope")).toBeNull();
		expect(decodeCursor(Buffer.from("2026-12-10|x").toString("base64url"))).toBeNull();
	});
});
