import Link from "next/link";
import { requireCurrentVenue } from "@/db/queries/venue";
import { listTenancies } from "@/db/queries/tenancies";

export const dynamic = "force-dynamic";

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
const fmtGbp = (c) => gbp.format((c ?? 0) / 100);

const dateFmt = new Intl.DateTimeFormat("en-GB", {
	day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London",
});

function linesSummary(t) {
	const n = t.line_count ?? 0;
	if (n === 0) return "(no lines yet)";
	return `${n} line${n === 1 ? "" : "s"}`;
}

function rateLabel(t) {
	if (t.monthly_override_cents != null) {
		return `${fmtGbp(t.monthly_override_cents)} / month (fixed)`;
	}
	const fixed = t.fixed_monthly_cents ?? 0;
	if (fixed > 0 && !t.has_variable_lines) {
		return `${fmtGbp(fixed)} / month`;
	}
	if (fixed > 0 && t.has_variable_lines) {
		return `${fmtGbp(fixed)} / month + usage`;
	}
	if (t.has_variable_lines) {
		return "Varies with usage";
	}
	return null;
}

export default async function TenanciesPage({ searchParams }) {
	const venue = await requireCurrentVenue();
	const sp = await searchParams;
	const includeEnded = sp?.show === "all";
	const rows = await listTenancies(venue.id, { includeEnded });

	const active = rows.filter((r) => r.status === "active");
	const paused = rows.filter((r) => r.status === "paused");
	const ended = rows.filter((r) => r.status === "ended");

	return (
		<div className="mx-auto p-6 lg:p-10 max-w-5xl space-y-8">
			<div className="flex items-baseline justify-between gap-3 flex-wrap">
				<div>
					<h1 className="text-2xl font-semibold">Tenancies</h1>
					<p className="text-sm text-muted-foreground mt-1">
						Ongoing room-use arrangements with monthly invoicing. Private rentals
						(flat monthly rate) and scheduled recurring bookings (per-session,
						billed monthly).
					</p>
				</div>
				<Link
					href="/admin/tenancies/new"
					className="rounded-md bg-primary text-primary-foreground px-3 py-1.5 text-sm font-medium hover:opacity-90"
				>
					New tenancy
				</Link>
			</div>

			<TenancyGroup title="Active" rows={active} />
			{paused.length > 0 && <TenancyGroup title="Paused" rows={paused} />}

			<div className="flex items-baseline justify-between gap-3 pt-2">
				<Link
					href={includeEnded ? "/admin/tenancies" : "/admin/tenancies?show=all"}
					className="text-xs text-muted-foreground hover:text-foreground"
				>
					{includeEnded ? "Hide ended" : "Show ended"} →
				</Link>
			</div>
			{includeEnded && ended.length > 0 && (
				<TenancyGroup title="Ended" rows={ended} muted />
			)}
		</div>
	);
}

function TenancyGroup({ title, rows, muted }) {
	if (rows.length === 0) {
		return (
			<section className="space-y-3">
				<h2 className="text-xs uppercase tracking-[0.22em] text-muted-foreground">
					{title}
				</h2>
				<div className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">
					Nothing here yet.
				</div>
			</section>
		);
	}
	return (
		<section className="space-y-3">
			<h2 className="text-xs uppercase tracking-[0.22em] text-muted-foreground">
				{title} · {rows.length}
			</h2>
			<ul className="rounded-lg border bg-card divide-y divide-foreground/10 overflow-hidden">
				{rows.map((t) => (
					<li key={t.id}>
						<Link
							href={`/admin/tenancies/${t.id}`}
							className={`flex items-baseline justify-between gap-4 px-4 py-3 hover:bg-accent/40 transition ${muted ? "opacity-70" : ""}`}
						>
							<div className="min-w-0 flex-1">
								<div className="flex items-center gap-2 flex-wrap">
									<span className="text-sm font-medium truncate">
										{t.label || t.organisation_name || "(unnamed)"}
									</span>
									<StatusPill
										ok={!!t.agreement_signed_at}
										okLabel="Agreement signed"
										warnLabel="Agreement not signed"
									/>
									<StatusPill
										ok={!!t.org_direct_debit_ready_at}
										okLabel="DD ready"
										warnLabel="DD not set up"
									/>
								</div>
								<div className="text-xs text-muted-foreground mt-0.5">
									{t.organisation_name ?? "-"} · {linesSummary(t)}
									{" · "}
									from {dateFmt.format(new Date(t.starts_on))}
									{t.ends_on && <> → {dateFmt.format(new Date(t.ends_on))}</>}
								</div>
							</div>
							<div className="text-right text-sm shrink-0">
								{rateLabel(t) && <div className="font-mono">{rateLabel(t)}</div>}
								<div className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
									Invoice on the {t.invoice_day_of_month}
									{t.invoice_day_of_month === 1
										? "st"
										: t.invoice_day_of_month === 2
											? "nd"
											: t.invoice_day_of_month === 3
												? "rd"
												: "th"}
								</div>
							</div>
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}

function StatusPill({ ok, okLabel, warnLabel }) {
	return (
		<span
			className={
				"inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.12em] " +
				(ok
					? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
					: "bg-amber-500/15 text-amber-800 dark:text-amber-300")
			}
		>
			{ok ? okLabel : warnLabel}
		</span>
	);
}
