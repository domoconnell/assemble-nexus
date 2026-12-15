"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/shadcn/components/ui/button";
import ConfirmDialog from "@/global/ui/components/confirm-dialog";
import { formatYmd } from "@/lib/church/describe";
import { cancelChurchBookingAction, cancelChurchDateAction } from "../actions";

/** Change / cancel buttons at the top of a church booking. */
export default function BookingActions({ id, recurring }) {
	const router = useRouter();
	const [open, setOpen] = useState(false);

	async function cancel() {
		const res = await cancelChurchBookingAction({ id });
		if (res?.error) {
			toast.error(res.error);
			return;
		}
		toast.success("Booking cancelled. Everyone on it has been emailed.");
		router.push("/assemble/bookings");
		router.refresh();
	}

	return (
		<div className="flex items-center gap-2">
			<Button asChild variant="outline">
				<Link href={`/assemble/bookings/${id}/edit`}>Change</Link>
			</Button>
			<Button variant="outline" className="text-destructive" onClick={() => setOpen(true)}>
				{recurring ? "Cancel all dates" : "Cancel booking"}
			</Button>
			<ConfirmDialog
				open={open}
				onOpenChange={setOpen}
				title={recurring ? "Cancel every upcoming date?" : "Cancel this booking?"}
				description={
					recurring
						? "The rooms are released for every date from today on. Past dates stay on the record. Everyone on the booking will get an email."
						: "The rooms are released and everyone on the booking will get an email."
				}
				confirmLabel="Cancel booking"
				cancelLabel="Keep it"
				destructive
				onConfirm={cancel}
			/>
		</div>
	);
}

/** "Cancel this date" for one occurrence of a recurring booking. */
export function CancelDateButton({ id, ymd }) {
	const router = useRouter();
	const [open, setOpen] = useState(false);

	async function cancel() {
		const res = await cancelChurchDateAction({ id, ymd });
		if (res?.error) {
			toast.error(res.error);
			return;
		}
		toast.success(`${formatYmd(ymd)} cancelled.`);
		router.refresh();
	}

	return (
		<>
			<button type="button" onClick={() => setOpen(true)} className="text-xs text-muted-foreground hover:text-destructive underline">
				Cancel this date
			</button>
			<ConfirmDialog
				open={open}
				onOpenChange={setOpen}
				title={`Cancel ${formatYmd(ymd)}?`}
				description="Just this date is released; the rest of the booking stays. Everyone on the booking will get an email."
				confirmLabel="Cancel this date"
				cancelLabel="Keep it"
				destructive
				onConfirm={cancel}
			/>
		</>
	);
}
