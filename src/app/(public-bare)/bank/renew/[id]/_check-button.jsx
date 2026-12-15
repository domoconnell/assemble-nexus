"use client";

import { useState } from "react";
import Link from "next/link";
import { checkRenewedConnectionAction } from "./actions";

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });

export default function CheckButton({ accountId }) {
	const [busy, setBusy] = useState(false);
	const [result, setResult] = useState(null);

	async function check() {
		setBusy(true);
		try {
			setResult(await checkRenewedConnectionAction({ id: accountId }));
		} catch (err) {
			setResult({ ok: false, error: err?.message || "Something went wrong." });
		} finally {
			setBusy(false);
		}
	}

	if (result?.ok) {
		return (
			<div className="space-y-3">
				<p className="font-medium text-emerald-600 dark:text-emerald-400">All done. It&apos;s syncing again.</p>
				<p className="text-sm text-muted-foreground">
					{result.inserted} new payment{result.inserted === 1 ? "" : "s"} pulled in
					{result.gap_filled ? `, ${result.gap_filled} missing day${result.gap_filled === 1 ? "" : "s"} of balance rebuilt` : ""}
					{result.balance_minor != null ? `. Balance ${gbp.format(result.balance_minor / 100)}.` : "."}
				</p>
				<Link href="/admin/ledger/banking" className="text-sm underline underline-offset-2">
					Open Banking
				</Link>
			</div>
		);
	}

	return (
		<div className="space-y-3">
			{result && !result.ok && (
				<p className={result.waiting ? "text-amber-600 dark:text-amber-400 text-sm" : "text-destructive text-sm"}>
					{result.error}
				</p>
			)}
			<button
				type="button"
				onClick={check}
				disabled={busy}
				className="block w-full text-center rounded-lg bg-foreground text-background font-semibold py-4 text-lg disabled:opacity-60"
			>
				{busy ? "Checking…" : "I've approved it"}
			</button>
		</div>
	);
}
