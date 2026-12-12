import { requireExportToken, exportJson } from "@/lib/export/auth.js";
import { requireCurrentVenue } from "@/db/queries/venue.js";
import { listBankAccounts } from "@/db/queries/bank.js";
import { countTransactions, countExplained, latestTransactionAt } from "@/db/queries/export.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/export/ping - who we are, which bank accounts feed the
 * ledger, and how much of it is explained. Assemble Data's Test button
 * reads this. See docs/export-api.md.
 */
export async function GET(request) {
	const denied = requireExportToken(request);
	if (denied) return denied;
	const venue = await requireCurrentVenue();

	const [accounts, transactions, explained, latest] = await Promise.all([
		listBankAccounts(venue.id),
		countTransactions(venue.id),
		countExplained(venue.id),
		latestTransactionAt(venue.id),
	]);

	return exportJson(200, {
		venue: venue.name,
		accounts: accounts.map((a) => ({
			id: a.id,
			label: a.label,
			provider: a.provider,
			currency: a.currency,
			last_synced_at: a.last_synced_at ? new Date(a.last_synced_at).toISOString() : null,
		})),
		transactions,
		explained,
		latest_transaction_at: latest ? latest.toISOString() : null,
	});
}
