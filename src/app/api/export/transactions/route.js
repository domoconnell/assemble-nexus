import { requireExportToken, exportJson } from "@/lib/export/auth.js";
import { encodeCursor, decodeCursor } from "@/lib/export/cursor.js";
import { explain } from "@/lib/export/explain.js";
import { requireCurrentVenue } from "@/db/queries/venue.js";
import { listTransactionsForExport, loadExplanationLookups } from "@/db/queries/export.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const iso = (d) => (d ? new Date(d).toISOString() : null);

/**
 * GET /api/export/transactions?cursor=&limit= - every bank line of the
 * venue, oldest change first, each with its explanation. A line that is
 * re-explained gets a new `updated_at` and comes round again, so the
 * consumer upserts. See docs/export-api.md.
 */
export async function GET(request) {
	const denied = requireExportToken(request);
	if (denied) return denied;
	const venue = await requireCurrentVenue();

	const params = new URL(request.url).searchParams;
	const rawLimit = Number.parseInt(params.get("limit") ?? "", 10);
	const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, rawLimit)) : 500;

	let cursor = null;
	const rawCursor = params.get("cursor");
	if (rawCursor) {
		cursor = decodeCursor(rawCursor);
		if (!cursor) return exportJson(400, { error: "Bad cursor" });
	}

	const rows = await listTransactionsForExport(venue.id, { cursor, limit });
	const lookups = await loadExplanationLookups(rows);

	const items = rows.map((r) => ({
		id: r.id,
		external_id: r.external_id,
		bank_account_id: r.bank_account_id,
		account_label: r.account_label ?? null,
		source: r.source,
		direction: r.direction,
		amount_minor: r.amount_minor,
		currency: r.currency,
		counterparty_name: r.counterparty_name,
		reference: r.reference,
		transaction_time: iso(r.transaction_time),
		settled_at: iso(r.settled_at),
		is_transfer: r.is_transfer,
		is_church_transfer: r.is_church_transfer,
		updated_at: iso(r.updated_at),
		explanation: explain(r, lookups),
	}));

	const last = rows.at(-1);
	const next_cursor = rows.length === limit && last ? encodeCursor(last.cursor_at, last.id) : null;

	return exportJson(200, { items, next_cursor });
}
