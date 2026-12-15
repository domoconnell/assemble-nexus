"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/shadcn/components/ui/button";
import { Input } from "@/shadcn/components/ui/input";
import { Label } from "@/shadcn/components/ui/label";
import { Textarea } from "@/shadcn/components/ui/textarea";
import { Checkbox } from "@/shadcn/components/ui/checkbox";
import { DatePicker } from "@/site/booking/date-picker";
import { TimePicker } from "@/site/booking/time-picker";
import { formatDate, formatTimeRange } from "@/lib/church/describe";
import {
	createChurchBookingAction,
	previewChurchBookingAction,
	updateChurchBookingAction,
} from "../actions";

const WEEKDAYS = [
	{ key: "MO", label: "Mon" },
	{ key: "TU", label: "Tue" },
	{ key: "WE", label: "Wed" },
	{ key: "TH", label: "Thu" },
	{ key: "FR", label: "Fri" },
	{ key: "SA", label: "Sat" },
	{ key: "SU", label: "Sun" },
];

const REPEATS = [
	{ key: "none", title: "Just once", blurb: "A single date." },
	{ key: "weekly", title: "Every week", blurb: "Ongoing, or until a date you choose." },
	{ key: "weeks", title: "For a set number of weeks", blurb: "e.g. a 6-week course." },
];

function weekdayOf(ymd) {
	if (!ymd) return null;
	return ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][new Date(`${ymd}T00:00:00Z`).getUTCDay()];
}

/**
 * New / edit form for a church booking. The booker checks the dates
 * first (every date the booking makes, and which are already taken),
 * then confirms. Editing anything after the check asks for a fresh one,
 * so what they confirm is what they saw.
 */
export default function BookingForm({ rooms, initial }) {
	const router = useRouter();
	const isEdit = !!initial?.id;

	const [reason, setReason] = useState(initial?.reason ?? "");
	const [roomIds, setRoomIds] = useState(initial?.room_ids ?? []);
	const [date, setDate] = useState(initial?.date ?? "");
	const [timeStart, setTimeStart] = useState(initial?.time_start ?? "");
	const [timeEnd, setTimeEnd] = useState(initial?.time_end ?? "");
	const [repeat, setRepeat] = useState(initial?.repeat ?? "none");
	const [byWeekday, setByWeekday] = useState(initial?.by_weekday ?? []);
	const [endsOn, setEndsOn] = useState(initial?.ends_on ?? "");
	const [weeks, setWeeks] = useState(initial?.weeks ?? 6);
	const [contactName, setContactName] = useState(initial?.contact_name ?? "");
	const [contactEmail, setContactEmail] = useState(initial?.contact_email ?? "");
	const [notes, setNotes] = useState(initial?.notes ?? "");

	const [preview, setPreview] = useState(null);
	const [busy, setBusy] = useState(false);

	const payload = {
		...(isEdit ? { id: initial.id } : {}),
		reason,
		notes,
		contact_name: contactName,
		contact_email: contactEmail,
		room_ids: roomIds,
		repeat,
		date,
		time_start: timeStart,
		time_end: timeEnd,
		by_weekday: repeat === "weekly" ? (byWeekday.length ? byWeekday : [weekdayOf(date)].filter(Boolean)) : [],
		ends_on: repeat === "weekly" ? endsOn : "",
		weeks: Number(weeks),
	};
	const payloadKey = JSON.stringify(payload);
	const fresh = preview && preview.key === payloadKey;

	function toggle(list, setList, value) {
		setList(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
	}

	function missing() {
		if (!reason.trim()) return "Say what the booking is for.";
		if (roomIds.length === 0) return "Pick at least one room.";
		if (!date) return "Pick a date.";
		if (!timeStart || !timeEnd) return "Pick a start and end time.";
		return null;
	}

	async function check() {
		const m = missing();
		if (m) return toast.error(m);
		setBusy(true);
		try {
			const res = await previewChurchBookingAction(payload);
			if (res.error) {
				setPreview(null);
				toast.error(res.error);
				return;
			}
			setPreview({ key: payloadKey, ...res });
		} catch {
			toast.error("Couldn't check the dates. Try again.");
		} finally {
			setBusy(false);
		}
	}

	async function confirm() {
		setBusy(true);
		try {
			const res = isEdit ? await updateChurchBookingAction(payload) : await createChurchBookingAction(payload);
			if (res.error) {
				toast.error(res.error);
				return;
			}
			toast.success(
				`${isEdit ? "Booking updated" : "Booking confirmed"}${res.skipped ? ` - ${res.skipped} taken ${res.skipped === 1 ? "date" : "dates"} left out` : ""}. Confirmation emails are on their way.`,
			);
			router.push(`/assemble/bookings/${res.id}`);
			router.refresh();
		} catch {
			toast.error("Couldn't save the booking. Try again.");
		} finally {
			setBusy(false);
		}
	}

	const free = preview?.occurrences.filter((o) => o.clashes.length === 0) ?? [];
	const taken = preview?.occurrences.filter((o) => o.clashes.length > 0) ?? [];

	return (
		<div className="space-y-6">
			<section className="rounded-xl border border-foreground/10 bg-card p-6 space-y-5">
				<div className="space-y-2">
					<Label htmlFor="reason">What&apos;s it for?</Label>
					<Input
						id="reason"
						value={reason}
						onChange={(e) => setReason(e.target.value)}
						placeholder="e.g. Ignite youth, Prayer meeting, Alpha"
						maxLength={200}
					/>
				</div>

				<div className="space-y-2">
					<Label>Rooms</Label>
					<div className="grid gap-2 sm:grid-cols-2">
						{rooms.map((r) => (
							<label key={r.id} className="flex items-center gap-3 rounded-md border px-3 py-2 cursor-pointer">
								<Checkbox checked={roomIds.includes(r.id)} onCheckedChange={() => toggle(roomIds, setRoomIds, r.id)} />
								<span className="text-sm">{r.name}</span>
							</label>
						))}
					</div>
				</div>
			</section>

			<section className="rounded-xl border border-foreground/10 bg-card p-6 space-y-5">
				<div className="grid gap-4 sm:grid-cols-3">
					<div className="space-y-2">
						<Label>{repeat === "none" ? "Date" : "First date"}</Label>
						<DatePicker value={date} onChange={setDate} allowPast />
					</div>
					<div className="space-y-2">
						<Label>Start</Label>
						<TimePicker value={timeStart} onChange={setTimeStart} />
					</div>
					<div className="space-y-2">
						<Label>End</Label>
						<TimePicker value={timeEnd} onChange={setTimeEnd} />
					</div>
				</div>

				<div className="space-y-2">
					<Label>Repeat</Label>
					<div className="grid gap-3 sm:grid-cols-3">
						{REPEATS.map((r) => (
							<button
								key={r.key}
								type="button"
								onClick={() => setRepeat(r.key)}
								className={`text-left rounded-lg border px-4 py-3 transition ${
									repeat === r.key ? "border-primary bg-primary/5" : "border-foreground/10 hover:border-foreground/30"
								}`}
							>
								<div className="font-medium text-sm">{r.title}</div>
								<p className="text-xs text-muted-foreground mt-0.5">{r.blurb}</p>
							</button>
						))}
					</div>
				</div>

				{repeat === "weekly" && (
					<div className="grid gap-4 sm:grid-cols-2">
						<div className="space-y-2">
							<Label>On</Label>
							<div className="flex flex-wrap gap-2">
								{WEEKDAYS.map((d) => {
									const active = byWeekday.length ? byWeekday.includes(d.key) : weekdayOf(date) === d.key;
									return (
										<button
											key={d.key}
											type="button"
											onClick={() =>
												toggle(byWeekday.length ? byWeekday : [weekdayOf(date)].filter(Boolean), setByWeekday, d.key)
											}
											className={`rounded-md border px-3 py-1.5 text-sm transition ${
												active ? "border-primary bg-primary/10 text-primary" : "border-foreground/15 hover:border-foreground/30"
											}`}
										>
											{d.label}
										</button>
									);
								})}
							</div>
						</div>
						<div className="space-y-2">
							<Label>Last date (optional)</Label>
							<DatePicker value={endsOn} onChange={setEndsOn} placeholder="Keeps going" allowPast />
							{endsOn && (
								<button type="button" onClick={() => setEndsOn("")} className="text-xs text-muted-foreground underline">
									Clear - keep it going
								</button>
							)}
						</div>
					</div>
				)}

				{repeat === "weeks" && (
					<div className="space-y-2 max-w-40">
						<Label htmlFor="weeks">Number of weeks</Label>
						<Input id="weeks" type="number" min={1} max={104} value={weeks} onChange={(e) => setWeeks(e.target.value)} />
					</div>
				)}
			</section>

			<section className="rounded-xl border border-foreground/10 bg-card p-6 space-y-5">
				<div className="grid gap-4 sm:grid-cols-2">
					<div className="space-y-2">
						<Label htmlFor="contact_name">Who&apos;s running it? (optional)</Label>
						<Input id="contact_name" value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Name" />
					</div>
					<div className="space-y-2">
						<Label htmlFor="contact_email">Their email (optional)</Label>
						<Input
							id="contact_email"
							type="email"
							value={contactEmail}
							onChange={(e) => setContactEmail(e.target.value)}
							placeholder="They'll get a copy of the confirmation"
						/>
					</div>
				</div>
				<div className="space-y-2">
					<Label htmlFor="notes">Notes (optional)</Label>
					<Textarea
						id="notes"
						rows={3}
						value={notes}
						onChange={(e) => setNotes(e.target.value)}
						placeholder="Anything the venue team should know - layout, equipment, access."
					/>
				</div>
			</section>

			{fresh && (
				<section className="rounded-xl border border-foreground/10 bg-card p-6 space-y-4">
					<div>
						<h2 className="font-medium">
							{free.length} {free.length === 1 ? "date" : "dates"} free
							{taken.length > 0 && `, ${taken.length} already taken`}
						</h2>
						<p className="text-sm text-muted-foreground">
							{taken.length > 0
								? repeat === "none"
									? "That time is taken - pick another."
									: "Taken dates are left out; the rest will be booked."
								: "Everything is free."}
							{repeat !== "none" && ` Showing the next ${Math.round(preview.horizon_days / 30)} months.`}
						</p>
					</div>
					<ul className="max-h-80 overflow-y-auto divide-y rounded-md border text-sm">
						{preview.occurrences.map((o) => (
							<li key={o.ymd} className="px-3 py-2 flex items-start justify-between gap-3">
								<span className={o.clashes.length ? "line-through text-muted-foreground" : ""}>
									{formatDate(o.starts_at)}, {formatTimeRange(o.starts_at, o.ends_at)}
								</span>
								{o.clashes.length > 0 ? (
									<span className="text-xs text-destructive text-right">
										{o.clashes.map((c) => `${c.room_name}: ${c.label}`).join(" · ")}
									</span>
								) : (
									<span className="text-xs text-primary">Free</span>
								)}
							</li>
						))}
					</ul>
				</section>
			)}

			<div className="flex items-center justify-end gap-3">
				{fresh ? (
					<>
						<Button type="button" variant="outline" onClick={check} disabled={busy}>
							Check again
						</Button>
						<Button
							type="button"
							onClick={confirm}
							disabled={busy || free.length === 0 || (repeat === "none" && taken.length > 0)}
						>
							{busy ? "Saving…" : isEdit ? "Save changes" : "Confirm booking"}
						</Button>
					</>
				) : (
					<Button type="button" onClick={check} disabled={busy}>
						{busy ? "Checking…" : "Check dates"}
					</Button>
				)}
			</div>
		</div>
	);
}
