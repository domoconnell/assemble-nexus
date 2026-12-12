import { requireExportToken, exportJson } from "@/lib/export/auth.js";
import { requireCurrentVenue } from "@/db/queries/venue.js";
import { listRecentChurchTransfers } from "@/db/queries/bank.js";
import { listMonthlyPnlForRange, getAvailableToTransferToChurch } from "@/db/queries/finance.js";
import { currentMonthLondon } from "@/lib/finance/months.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * GET /api/export/pnl?months=12&end=YYYY-MM - the monthly P&L the
 * ledger dashboard shows, trimmed to the fields Assemble Data reads,
 * plus what is available to transfer to the church. See
 * docs/export-api.md.
 */
export async function GET(request) {
	const denied = requireExportToken(request);
	if (denied) return denied;
	const venue = await requireCurrentVenue();

	const params = new URL(request.url).searchParams;
	const rawMonths = Number.parseInt(params.get("months") ?? "", 10);
	const monthsBack = Number.isFinite(rawMonths) ? Math.min(24, Math.max(1, rawMonths)) : 12;
	const end = params.get("end");
	if (end && !YM_RE.test(end)) return exportJson(400, { error: "end must be YYYY-MM" });
	const endYm = end || currentMonthLondon().ym;

	const [months, available, transfers] = await Promise.all([
		listMonthlyPnlForRange(venue.id, { endYm, monthsBack }),
		getAvailableToTransferToChurch(venue.id),
		listRecentChurchTransfers(venue.id, { limit: 6 }),
	]);

	return exportJson(200, {
		months: months.map((m) => ({
			ym: m.ym,
			income: {
				tickets: m.income.tickets,
				tickets_gross: m.income.tickets_gross,
				stripe_fees: m.income.stripe_fees,
				bookings: m.income.bookings,
				pos_net: m.income.pos_net,
				manual: m.income.manual,
				manual_invoices: m.income.manual_invoices,
				tenancy: m.income.tenancy,
				tenancy_issued: m.income.tenancy_issued,
				total: m.income.total,
			},
			cost_of_delivery: m.cost_of_delivery,
			cost_of_delivery_breakdown: m.cost_of_delivery_breakdown,
			fixed: m.fixed,
			business_net: m.business_net,
			building_net: m.building_net,
			ministry_net: m.ministry_net,
			cash_in_net: m.cash_in_net,
			outstanding: m.outstanding,
			psp_held: m.psp_held,
		})),
		available_to_transfer: available,
		recent_church_transfers: transfers.map((t) => ({
			id: t.id,
			amount_minor: t.amount_minor,
			settled_at: t.settled_at ? new Date(t.settled_at).toISOString() : null,
			reference: t.reference,
		})),
	});
}
