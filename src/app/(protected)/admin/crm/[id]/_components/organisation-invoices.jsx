"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/shadcn/components/ui/button";
import { chargeTenancyInvoiceAction } from "../../../tenancies/actions";

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
const fmtGbp = (c) => gbp.format((c ?? 0) / 100);

const dateFmt = new Intl.DateTimeFormat("en-GB", {
	day: "numeric",
	month: "short",
	year: "numeric",
	timeZone: "Europe/London",
});
const monthFmt = new Intl.DateTimeFormat("en-GB", {
	month: "long",
	year: "numeric",
	timeZone: "Europe/London",
});

const STATUS_STYLES = {
	draft: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
	pending: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
	issued: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
	confirmed: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
	approved: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
	paid: "border-primary/30 bg-primary/10 text-primary",
	completed: "border-primary/30 bg-primary/10 text-primary",
	void: "border-foreground/15 text-muted-foreground",
	cancelled: "border-foreground/15 text-muted-foreground",
	rejected: "border-destructive/30 bg-destructive/10 text-destructive",
};

const DD_CHARGE_STYLES = {
	pending: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
	processing: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
	succeeded: "border-primary/30 bg-primary/10 text-primary",
	failed: "border-destructive/30 bg-destructive/10 text-destructive",
};

const TYPE_STYLES = {
	tenancy: "border-primary/30 bg-primary/10 text-primary",
	booking: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
	manual: "border-foreground/15 bg-muted/60 text-muted-foreground",
};

function Pill({ text, className }) {
	return (
		<span
			className={`text-[10px] uppercase tracking-[0.18em] rounded-full border px-2 py-0.5 ${className}`}
		>
			{text}
		</span>
	);
}

/**
 * Flatten the three invoice-shaped sources (tenancy_invoice, manual_invoice,
 * booking) into a single sortable list. Each row carries just the fields
 * the render needs — `type` drives the pill colour + which action is
 * available.
 */
function buildRows({ tenancyInvoices, manualInvoices, bookings }) {
	const rows = [];

	for (const inv of tenancyInvoices) {
		const periodDate = new Date(`${inv.period_ym}-01T00:00:00Z`);
		rows.push({
			id: `t-${inv.id}`,
			type: "tenancy",
			title: monthFmt.format(periodDate),
			subtitle: `${inv.reference}${inv.tenancy_label ? ` · ${inv.tenancy_label}` : ""}`,
			date: inv.issued_at ? new Date(inv.issued_at) : periodDate,
			status: inv.status,
			total_cents: inv.total_cents,
			pdf_url: `/api/admin/tenancy-invoices/${inv.id}/pdf`,
			link_url: `/admin/tenancies/${inv.tenancy_id}`,
			dd_charge_status: inv.dd_charge_status,
			tenancy_invoice_id: inv.id,
			paid: inv.status === "paid",
			voidish: inv.status === "void",
		});
	}

	for (const mi of manualInvoices) {
		rows.push({
			id: `m-${mi.id}`,
			type: "manual",
			title: mi.description
				? mi.description.length > 60
					? `${mi.description.slice(0, 57)}…`
					: mi.description
				: "Ad-hoc invoice",
			subtitle: mi.reference,
			date: mi.issued_at ? new Date(mi.issued_at) : null,
			status: mi.paid_at ? "paid" : "issued",
			total_cents: mi.total_cents,
			pdf_url: `/api/admin/manual-invoices/${mi.id}/pdf`,
			link_url: null,
			paid: !!mi.paid_at,
		});
	}

	for (const b of bookings) {
		const outstanding =
			(b.total_cents ?? 0) -
			(b.deposit_paid_cents ?? 0) -
			(b.balance_paid_cents ?? 0);
		rows.push({
			id: `b-${b.id}`,
			type: "booking",
			title: `Booking ${b.reference}`,
			subtitle:
				outstanding > 0
					? `${fmtGbp(outstanding)} outstanding`
					: "Fully paid",
			date: b.submitted_at ? new Date(b.submitted_at) : null,
			status: b.status,
			total_cents: b.total_cents,
			pdf_url: `/api/admin/bookings/${b.id}/invoice`,
			link_url: `/admin/bookings/${b.id}`,
			paid: outstanding <= 0 && (b.total_cents ?? 0) > 0,
		});
	}

	// Newest first; rows with no date sink to the bottom.
	rows.sort((a, b) => {
		if (!a.date && !b.date) return 0;
		if (!a.date) return 1;
		if (!b.date) return -1;
		return b.date.getTime() - a.date.getTime();
	});

	return rows;
}

export default function OrganisationInvoices({
	tenancyInvoices = [],
	manualInvoices = [],
	bookings = [],
	ddReady,
}) {
	const router = useRouter();
	const [busyId, setBusyId] = useState(null);
	const rows = buildRows({ tenancyInvoices, manualInvoices, bookings });

	async function takeByDirectDebit(tenancyInvoiceId) {
		setBusyId(tenancyInvoiceId);
		try {
			const res = await chargeTenancyInvoiceAction(tenancyInvoiceId);
			toast.success(`DD charge submitted (${res.status})`);
			router.refresh();
		} catch (err) {
			toast.error(err?.message || "Could not submit DD charge.");
		} finally {
			setBusyId(null);
		}
	}

	if (rows.length === 0) {
		return (
			<div className="rounded-lg border border-dashed bg-muted/30 p-8 text-center text-sm text-muted-foreground">
				No invoices for this organisation yet.
			</div>
		);
	}

	return (
		<ul className="rounded-lg border bg-card divide-y divide-foreground/10 overflow-hidden">
			{rows.map((r) => {
				const canCharge =
					r.type === "tenancy" &&
					ddReady &&
					!r.paid &&
					!r.voidish &&
					!["pending", "processing", "succeeded"].includes(r.dd_charge_status ?? "");
				const isBusy = busyId === r.tenancy_invoice_id;
				return (
					<li
						key={r.id}
						className="p-4 flex items-center justify-between gap-3 flex-wrap"
					>
						<div className="min-w-0 space-y-1">
							<div className="flex items-center gap-2 flex-wrap">
								<Pill text={r.type} className={TYPE_STYLES[r.type]} />
								{r.link_url ? (
									<Link
										href={r.link_url}
										className="text-sm font-medium hover:text-primary"
									>
										{r.title}
									</Link>
								) : (
									<span className="text-sm font-medium">{r.title}</span>
								)}
								<Pill
									text={r.status}
									className={STATUS_STYLES[r.status] || STATUS_STYLES.void}
								/>
								{r.dd_charge_status && (
									<Pill
										text={`DD · ${r.dd_charge_status}`}
										className={
											DD_CHARGE_STYLES[r.dd_charge_status] ||
											"border-foreground/15 text-muted-foreground"
										}
									/>
								)}
							</div>
							<div className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
								{r.subtitle}
								{r.date ? ` · ${dateFmt.format(r.date)}` : ""}
							</div>
						</div>
						<div className="flex items-center gap-3 flex-wrap">
							{r.pdf_url && (
								<a
									href={r.pdf_url}
									target="_blank"
									rel="noreferrer"
									className="text-xs text-primary hover:underline"
								>
									Download PDF →
								</a>
							)}
							{canCharge && (
								<Button
									size="sm"
									variant="outline"
									onClick={() => takeByDirectDebit(r.tenancy_invoice_id)}
									disabled={isBusy}
								>
									{isBusy ? "Submitting…" : "Take by direct debit"}
								</Button>
							)}
							<span className="text-sm font-mono tabular-nums">
								{fmtGbp(r.total_cents)}
							</span>
						</div>
					</li>
				);
			})}
		</ul>
	);
}
