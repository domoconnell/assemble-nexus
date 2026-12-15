import { Buffer } from "node:buffer";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/index.js";
import { bank_transaction } from "@/db/schema/entities/bank_transaction.js";
import { requireAuth, json } from "@/utils/auth/auth-guard.js";
import { requireCurrentVenue } from "@/db/queries/venue.js";
import { addReceiptToTransaction } from "@/lib/banking/receipts.js";
import { loadFreshAccount } from "@/lib/banking/sync.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACCEPTED = /^(image\/|application\/pdf$)/;

/**
 * POST /api/bank-transactions/:id/receipts (multipart, field `file`).
 * Adds a receipt to a bank line and, for Monzo lines, pushes it to Monzo
 * straight away. A route rather than a server action because phone
 * photos are bigger than a server action's 1 MB body.
 */
export async function POST(request, { params }) {
	const gate = await requireAuth(request, { role: ["admin", "staff"] });
	if (!gate.ok) return gate.response;

	const { id } = await params;
	const venue = await requireCurrentVenue();
	const [tx] = await db
		.select()
		.from(bank_transaction)
		.where(and(eq(bank_transaction.id, id), eq(bank_transaction.venue_id, venue.id)))
		.limit(1);
	if (!tx) return json(404, { error: "Transaction not found" });

	const formData = await request.formData();
	const upload = formData.get("file");
	if (!upload || typeof upload === "string") return json(400, { error: "file is required" });
	const mimeType = upload.type || "application/octet-stream";
	if (!ACCEPTED.test(mimeType)) return json(400, { error: "Receipts must be a photo or a PDF." });

	try {
		const account = tx.source === "monzo" && tx.bank_account_id
			? await loadFreshAccount(tx.bank_account_id)
			: null;
		const row = await addReceiptToTransaction(tx, {
			buffer: Buffer.from(await upload.arrayBuffer()),
			originalName: upload.name || "receipt",
			mimeType,
			uploadedBy: gate.user?.id ?? null,
			account,
		});
		return json(201, { id: row.id, in_monzo: row.in_monzo, push_error: row.push_error });
	} catch (err) {
		return json(500, { error: err?.message || "Upload failed" });
	}
}
