"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/shadcn/components/ui/button";
import MonthGrid from "@/site/calendar/month-grid";
import WeekGrid from "@/site/calendar/week-grid";

const monthFmt = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const weekRangeFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function pad(n) {
	return String(n).padStart(2, "0");
}

function parseYmd(s) {
	const [y, m, d] = s.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d));
}

function formatYmd(d) {
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function addDays(d, n) {
	const out = new Date(d);
	out.setUTCDate(out.getUTCDate() + n);
	return out;
}

function mondayOf(d) {
	return addDays(d, -((d.getUTCDay() + 6) % 7));
}

/**
 * Month / week calendar for the church portal. State lives in the URL
 * (?view, ?d, ?r) like the public calendar, so a view can be shared.
 * Clicking a free hour opens the booking form at that time - with the
 * room filled in when exactly one room is being shown.
 */
export default function ChurchCalendar({ view, anchorYmd, todayYmd, rooms, selectedRoomIds, items }) {
	const router = useRouter();
	const anchor = parseYmd(anchorYmd);
	const selected = new Set(selectedRoomIds);

	function go({ v = view, d = anchorYmd, r = selectedRoomIds } = {}) {
		const params = new URLSearchParams();
		if (v !== "month") params.set("view", v);
		if (d !== todayYmd) params.set("d", d);
		if (r.length) params.set("r", r.join(","));
		const qs = params.toString();
		router.push(qs ? `/assemble?${qs}` : "/assemble");
	}

	function shift(delta) {
		if (view === "week") go({ d: formatYmd(addDays(anchor, 7 * delta)) });
		else go({ d: formatYmd(new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + delta, 1))) });
	}

	function toggleRoom(id) {
		const next = new Set(selected);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		go({ r: next.size === rooms.length ? [] : [...next] });
	}

	function bookAt(ymd, time) {
		const params = new URLSearchParams({ date: ymd, start: time });
		if (selectedRoomIds.length === 1) params.set("room", selectedRoomIds[0]);
		router.push(`/assemble/new?${params}`);
	}

	const title =
		view === "week"
			? `${weekRangeFmt.format(mondayOf(anchor))} – ${weekRangeFmt.format(addDays(mondayOf(anchor), 6))} ${addDays(mondayOf(anchor), 6).getUTCFullYear()}`
			: monthFmt.format(anchor);

	const chip = (active) =>
		`text-xs rounded-full border px-2.5 py-1 ${
			active
				? "border-primary/40 bg-primary/10 text-primary"
				: "border-foreground/15 text-muted-foreground hover:text-foreground"
		}`;

	return (
		<div className="space-y-4">
			<div className="flex items-center justify-between gap-3 flex-wrap">
				<div className="flex items-center gap-2">
					<Button variant="outline" size="sm" onClick={() => shift(-1)} aria-label="Previous">←</Button>
					<Button variant="outline" size="sm" onClick={() => go({ d: todayYmd })}>Today</Button>
					<Button variant="outline" size="sm" onClick={() => shift(1)} aria-label="Next">→</Button>
					<div className="ml-2 text-sm font-medium">{title}</div>
				</div>
				<div className="inline-flex rounded-md border bg-card overflow-hidden">
					{["month", "week"].map((v) => (
						<button
							key={v}
							type="button"
							onClick={() => go({ v })}
							className={`px-3 py-1.5 text-xs uppercase tracking-[0.18em] ${
								view === v ? "bg-primary text-primary-foreground" : "hover:bg-accent text-muted-foreground"
							}`}
						>
							{v}
						</button>
					))}
				</div>
			</div>

			<div className="flex items-center gap-2 flex-wrap">
				<span className="text-[10px] uppercase tracking-[0.22em] text-muted-foreground">Rooms</span>
				<button type="button" onClick={() => go({ r: [] })} className={chip(selected.size === 0)}>
					All
				</button>
				{rooms.map((r) => (
					<button
						key={r.id}
						type="button"
						onClick={() => toggleRoom(r.id)}
						className={chip(selected.size === 0 || selected.has(r.id))}
						aria-pressed={selected.size === 0 || selected.has(r.id)}
					>
						{r.name}
					</button>
				))}
			</div>

			<Legend />

			<div className="rounded-lg border bg-card overflow-x-auto">
				<div className={view === "week" ? "min-w-[760px]" : "min-w-[640px]"}>
					{view === "week" ? (
						<WeekGrid anchor={anchor} items={items} todayYmd={todayYmd} onSlotClick={bookAt} />
					) : (
						<MonthGrid
							anchor={anchor}
							items={items}
							todayYmd={todayYmd}
							onDayClick={(ymd) => go({ v: "week", d: ymd })}
						/>
					)}
				</div>
			</div>
			<p className="text-xs text-muted-foreground">
				{view === "week"
					? "Click an empty hour to book it. Click a church booking to see or change it."
					: "Click a date to see that week hour by hour."}
			</p>
		</div>
	);
}

function Legend() {
	const dot = "inline-block w-2.5 h-2.5 rounded-full";
	return (
		<div className="flex items-center gap-4 flex-wrap text-[11px] text-muted-foreground">
			<span className="inline-flex items-center gap-1.5"><span className={`${dot} bg-primary`} /> Church booking</span>
			<span className="inline-flex items-center gap-1.5"><span className={`${dot} bg-sky-500`} /> Booked by a hirer</span>
			<span className="inline-flex items-center gap-1.5"><span className={`${dot} bg-amber-500`} /> Event</span>
			<span className="inline-flex items-center gap-1.5"><span className={`${dot} bg-muted-foreground/40`} /> Closed</span>
			<span className="inline-flex items-center gap-1.5">
				<span className="inline-block w-3 h-2.5 rounded border border-dashed border-foreground/60 opacity-70" /> Pending
			</span>
		</div>
	);
}
