import { describe, it, expect } from "vitest";
import { expandRecurrence } from "@/lib/church-events/recurrence.js";
import { findClashes, occurrencesFor, ruleFromRequest } from "@/lib/church/plan.js";

const window = (from, until) => ({ from: new Date(from), until: new Date(until) });

describe("expandRecurrence", () => {
	it("reads times as London wall-clock in BST and GMT", () => {
		const rule = {
			kind: "weekly", by_weekday: ["SU"], time_start: "08:00", time_end: "14:00",
			starts_on: "2026-06-01", ends_on: null,
		};
		const [summer] = expandRecurrence(rule, window("2026-06-07T00:00:00Z", "2026-06-08T00:00:00Z"));
		expect(summer.starts_at.toISOString()).toBe("2026-06-07T07:00:00.000Z");
		const [winter] = expandRecurrence(rule, window("2026-12-13T00:00:00Z", "2026-12-14T00:00:00Z"));
		expect(winter.starts_at.toISOString()).toBe("2026-12-13T08:00:00.000Z");
		expect(winter.ymd).toBe("2026-12-13");
	});

	it("drops skipped dates", () => {
		const rule = {
			kind: "weekly", by_weekday: ["TU"], time_start: "19:00", time_end: "21:00",
			starts_on: "2026-12-01", ends_on: "2026-12-31", skip_dates: ["2026-12-22"],
		};
		const ymds = expandRecurrence(rule, window("2026-12-01T00:00:00Z", "2027-01-31T00:00:00Z")).map((o) => o.ymd);
		expect(ymds).toEqual(["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-29"]);
	});

	it("stops a run at ends_on", () => {
		const rule = {
			kind: "run", weekday: "WE", time_start: "10:00", time_end: "11:00",
			starts_on: "2027-01-06", weeks: 6, ends_on: "2027-01-20",
		};
		const ymds = expandRecurrence(rule, window("2027-01-01T00:00:00Z", "2027-03-01T00:00:00Z")).map((o) => o.ymd);
		expect(ymds).toEqual(["2027-01-06", "2027-01-13", "2027-01-20"]);
	});
});

describe("portal requests", () => {
	it("defaults a weekly booking to the weekday of its date", () => {
		const rule = ruleFromRequest({ repeat: "weekly", date: "2027-01-05", time_start: "19:00", time_end: "21:00" });
		expect(rule.by_weekday).toEqual(["TU"]);
		expect(rule.ends_on).toBe(null);
	});

	it("makes a one-off occurrence in London time", () => {
		const occ = occurrencesFor(
			{ repeat: "none", date: "2027-07-10", time_start: "18:30", time_end: "22:00" },
			window("2027-01-01T00:00:00Z", "2028-01-01T00:00:00Z"),
		);
		expect(occ).toHaveLength(1);
		expect(occ[0].starts_at.toISOString()).toBe("2027-07-10T17:30:00.000Z");
	});
});

describe("findClashes", () => {
	const occ = [{
		starts_at: new Date("2027-01-05T19:00:00Z"),
		ends_at: new Date("2027-01-05T21:00:00Z"),
		ymd: "2027-01-05",
	}];

	it("flags overlaps only on the chosen rooms, and venue-wide rows everywhere", () => {
		const busy = [
			{ room_id: "hall", starts_at: new Date("2027-01-05T20:00:00Z"), ends_at: new Date("2027-01-05T22:00:00Z"), kind: "booking", label: "Booked" },
			{ room_id: "studio", starts_at: new Date("2027-01-05T19:00:00Z"), ends_at: new Date("2027-01-05T21:00:00Z"), kind: "booking", label: "Booked" },
			{ room_id: null, starts_at: new Date("2027-01-05T18:00:00Z"), ends_at: new Date("2027-01-05T19:30:00Z"), kind: "closure", label: "Closed" },
		];
		const [result] = findClashes(occ, ["hall"], busy);
		expect(result.clashes.map((c) => c.kind)).toEqual(["booking", "closure"]);
	});

	it("treats back-to-back as free", () => {
		const busy = [
			{ room_id: "hall", starts_at: new Date("2027-01-05T21:00:00Z"), ends_at: new Date("2027-01-05T22:00:00Z"), kind: "church", label: "Prayer" },
		];
		expect(findClashes(occ, ["hall"], busy)[0].clashes).toEqual([]);
	});
});
