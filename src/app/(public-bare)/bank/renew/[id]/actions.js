"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireServerRole } from "@/utils/auth/server-guard.js";
import { requireCurrentVenue } from "@/db/queries/venue.js";
import { getBankAccountById } from "@/db/queries/bank.js";
import { syncBankAccount } from "@/lib/banking/sync.js";
import { autoMatchInboundTransactions } from "@/lib/banking/auto-match.js";
import { autoCategoriseOutbound } from "@/lib/banking/categorise.js";

/**
 * "I've approved it": sync the account now. Success means Monzo has the
 * approval; Monzo's "verification required" error means the app card is
 * still waiting. A successful sync also catches up the payments and
 * rebuilds the balances for the days it was down.
 */
export async function checkRenewedConnectionAction(input) {
	await requireServerRole(["admin", "staff"]);
	const { id } = z.object({ id: z.string().uuid() }).parse(input);
	const venue = await requireCurrentVenue();
	const account = await getBankAccountById(id, { venueId: venue.id });
	if (!account) return { ok: false, error: "Account not found." };

	const res = await syncBankAccount(account);
	if (!res.ok) {
		const waiting = /Strong Customer Authentication|verification/i.test(res.error || "");
		return {
			ok: false,
			waiting,
			error: waiting
				? "Monzo is still waiting for you to tap Approve in the app."
				: res.error || "It didn't sync.",
		};
	}
	await autoMatchInboundTransactions(venue.id).catch(() => null);
	await autoCategoriseOutbound(venue.id).catch(() => null);
	revalidatePath("/admin/ledger/banking");
	revalidatePath("/admin");
	return {
		ok: true,
		inserted: res.inserted,
		gap_filled: res.gap_filled ?? 0,
		balance_minor: res.balance?.cleared_minor ?? null,
	};
}
