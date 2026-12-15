"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/shadcn/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogDescription,
} from "@/shadcn/components/ui/dialog";

const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * Receipts on one bank line: a paperclip with a count, opening a list of
 * the receipts (view, where it came from, whether Monzo has it) and an
 * upload that takes a photo or a PDF. Monzo lines push to Monzo on upload;
 * anything that didn't go is retried on the next sync.
 */
export default function ReceiptsButton({ transaction, receipts = [] }) {
	const router = useRouter();
	const inputRef = useRef(null);
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const isMonzo = transaction.source === "monzo";
	const count = receipts.length;

	async function upload(file) {
		if (!file) return;
		setBusy(true);
		try {
			const body = new FormData();
			body.set("file", file);
			const res = await fetch(`/api/bank-transactions/${transaction.id}/receipts`, { method: "POST", body });
			const out = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(out.error || "Upload failed");
			if (!isMonzo || out.in_monzo) toast.success(isMonzo ? "Receipt saved here and in Monzo." : "Receipt saved.");
			else toast.warning(`Saved here. Monzo didn't take it yet (${out.push_error || "unknown error"}); it'll retry on the next sync.`);
			router.refresh();
		} catch (err) {
			toast.error(err.message);
		} finally {
			setBusy(false);
			if (inputRef.current) inputRef.current.value = "";
		}
	}

	return (
		<>
			<button
				type="button"
				onClick={() => setOpen(true)}
				title={count ? `${count} receipt${count === 1 ? "" : "s"}` : "Add a receipt"}
				className={`inline-flex items-center gap-0.5 text-xs rounded px-1 py-0.5 ${
					count ? "text-foreground" : "text-muted-foreground/50 hover:text-muted-foreground"
				}`}
			>
				<svg aria-hidden viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
				</svg>
				{count > 0 && <span>{count}</span>}
			</button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Receipts</DialogTitle>
						<DialogDescription>
							{transaction.counterparty_name || "This payment"}
							{isMonzo ? " · kept here and in Monzo" : ""}
						</DialogDescription>
					</DialogHeader>
					{count === 0 ? (
						<p className="text-sm text-muted-foreground">No receipts yet.</p>
					) : (
						<ul className="divide-y divide-foreground/5 text-sm">
							{receipts.map((r) => (
								<li key={r.id} className="py-2 flex items-center justify-between gap-3">
									<a
										href={`/api/files/${r.file_id}/download?inline=1`}
										target="_blank"
										rel="noreferrer"
										className="underline underline-offset-2"
									>
										View · {dateFmt.format(new Date(r.createdAt))}
									</a>
									<span className="text-xs text-muted-foreground text-right">
										{r.origin === "monzo" ? "From Monzo" : "Added here"}
										{isMonzo && r.origin === "nexus" && (
											r.in_monzo
												? " · in Monzo"
												: <span className="text-amber-600 dark:text-amber-400" title={r.push_error ?? ""}> · not in Monzo yet</span>
										)}
									</span>
								</li>
							))}
						</ul>
					)}
					<input
						ref={inputRef}
						type="file"
						accept="image/*,application/pdf"
						className="hidden"
						onChange={(e) => upload(e.target.files?.[0])}
					/>
					<Button type="button" disabled={busy} onClick={() => inputRef.current?.click()}>
						{busy ? "Uploading…" : "Add a receipt"}
					</Button>
				</DialogContent>
			</Dialog>
		</>
	);
}
