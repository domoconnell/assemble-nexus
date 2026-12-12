import { requireExportToken, exportJson } from "@/lib/export/auth.js";
import { requireCurrentVenue } from "@/db/queries/venue.js";
import {
	listBankAccounts,
	listLatestBalanceSnapshots,
	getCombinedLatestBalance,
} from "@/db/queries/bank.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const iso = (d) => (d ? new Date(d).toISOString() : null);

/**
 * GET /api/export/balances - the latest balance of each active bank
 * account and their sum. See docs/export-api.md.
 */
export async function GET(request) {
	const denied = requireExportToken(request);
	if (denied) return denied;
	const venue = await requireCurrentVenue();

	const accounts = await listBankAccounts(venue.id);
	const accountIds = accounts.map((a) => a.id);
	const [snapshots, combined] = accountIds.length
		? await Promise.all([
				listLatestBalanceSnapshots(venue.id, { accountIds }),
				getCombinedLatestBalance(venue.id, { accountIds }),
			])
		: [[], null];
	const byAccount = new Map(snapshots.map((s) => [s.bank_account_id, s]));

	return exportJson(200, {
		accounts: accounts.map((a) => {
			const s = byAccount.get(a.id);
			return {
				id: a.id,
				label: a.label,
				provider: a.provider,
				currency: s?.currency ?? a.currency,
				cleared_minor: s ? s.cleared_minor : null,
				effective_minor: s ? s.effective_minor : null,
				pending_minor: s ? s.pending_minor : null,
				captured_at: iso(s?.captured_at),
				last_synced_at: iso(a.last_synced_at),
				last_sync_error: a.last_sync_error ?? null,
			};
		}),
		combined: combined ? { ...combined, captured_at: iso(combined.captured_at) } : null,
	});
}
