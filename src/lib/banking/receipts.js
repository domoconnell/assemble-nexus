import path from "node:path";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db/index.js";
import { bank_transaction } from "@/db/schema/entities/bank_transaction.js";
import { bank_transaction_attachment } from "@/db/schema/entities/bank_transaction_attachment.js";
import { expense } from "@/db/schema/entities/expense.js";
import { readFileBytes, uploadFile } from "@/utils/files/files.server.js";
import { monzoAttachmentsOf, pushMonzoAttachment } from "./providers/monzo.js";

/**
 * Receipts, kept in both Nexus and Monzo (see `bank_transaction_attachment`).
 *
 * Every Monzo sync runs `syncMonzoReceipts`: pull receipts added in the
 * Monzo app into S3, then push receipts added in Nexus to Monzo. A receipt
 * on the expense a bank line is matched to counts as a receipt on the line.
 * Receipts are stored private (`is_public = false`) and served through
 * `/api/files/[id]/download`.
 */

const MAX_RECEIPT_BYTES = 15 * 1024 * 1024;

export async function syncMonzoReceipts(account) {
	const pulled = await pullMonzoReceipts(account);
	await adoptExpenseReceipts(account);
	const pushed = await pushPendingReceipts(account);
	return { pulled, ...pushed };
}

/**
 * Copy receipts attached in the Monzo app into Nexus. Every Monzo
 * attachment id we've seen is remembered (even if since removed in Nexus)
 * so a removed receipt isn't pulled back in.
 */
async function pullMonzoReceipts(account) {
	const txs = await db
		.select({
			id: bank_transaction.id,
			venue_id: bank_transaction.venue_id,
			raw_payload: bank_transaction.raw_payload,
			matched_to_id: bank_transaction.matched_to_id,
			matched_to_type: bank_transaction.matched_to_type,
		})
		.from(bank_transaction)
		.where(
			and(
				eq(bank_transaction.bank_account_id, account.id),
				sql`jsonb_typeof(${bank_transaction.raw_payload}->'attachments') = 'array'`,
			),
		);
	const wanted = txs.flatMap((tx) => monzoAttachmentsOf(tx.raw_payload).map((a) => ({ tx, a })));
	if (wanted.length === 0) return 0;

	const known = await db
		.select({ id: bank_transaction_attachment.monzo_attachment_id })
		.from(bank_transaction_attachment)
		.where(inArray(bank_transaction_attachment.monzo_attachment_id, wanted.map((w) => w.a.id)));
	const knownIds = new Set(known.map((k) => k.id));

	let pulled = 0;
	for (const { tx, a } of wanted) {
		if (knownIds.has(a.id)) continue;
		try {
			const res = await fetch(a.url);
			if (!res.ok) throw new Error(`download ${res.status}`);
			const buffer = Buffer.from(await res.arrayBuffer());
			if (buffer.length === 0 || buffer.length > MAX_RECEIPT_BYTES) continue;
			const stored = await uploadFile(buffer, {
				originalName: receiptName(a.url, a.type),
				mimeType: res.headers.get("content-type") || a.type,
				fileType: "receipt",
				isPublic: false,
			});
			await db.insert(bank_transaction_attachment).values({
				venue_id: tx.venue_id,
				bank_transaction_id: tx.id,
				file_id: stored.id,
				origin: "monzo",
				monzo_attachment_id: a.id,
			});
			await fillExpenseReceipt(tx, stored.id);
			pulled++;
		} catch (err) {
			console.error("[receipts.pull]", a.id, err?.message || err);
		}
	}
	return pulled;
}

/**
 * Receipts attached to an expense (on the Expenses page) whose bank line
 * is on this account become receipts on the line, so they get pushed.
 */
async function adoptExpenseReceipts(account) {
	await db.execute(sql`
		INSERT INTO bank_transaction_attachment (venue_id, bank_transaction_id, file_id, origin)
		SELECT t.venue_id, t.id, e.attachment_file_id, 'nexus'
		FROM bank_transaction t
		JOIN expense e ON t.matched_to_type = 'expense' AND e.id = t.matched_to_id
		WHERE t.bank_account_id = ${account.id}
			AND e.attachment_file_id IS NOT NULL
			AND e.deleted_at IS NULL
			AND NOT EXISTS (
				SELECT 1 FROM bank_transaction_attachment x
				WHERE x.bank_transaction_id = t.id AND x.file_id = e.attachment_file_id
			)
	`);
}

/** Push Nexus receipts Monzo doesn't have yet. Failures are kept and retried next sync. */
async function pushPendingReceipts(account) {
	const pending = await db
		.select({
			id: bank_transaction_attachment.id,
			file_id: bank_transaction_attachment.file_id,
			external_id: bank_transaction.external_id,
		})
		.from(bank_transaction_attachment)
		.innerJoin(bank_transaction, eq(bank_transaction.id, bank_transaction_attachment.bank_transaction_id))
		.where(
			and(
				eq(bank_transaction.bank_account_id, account.id),
				eq(bank_transaction_attachment.origin, "nexus"),
				isNull(bank_transaction_attachment.monzo_attachment_id),
				isNull(bank_transaction_attachment.deletedAt),
				isNotNull(bank_transaction_attachment.file_id),
			),
		);
	let pushed = 0;
	let failed = 0;
	for (const p of pending) {
		const { attachmentId } = await pushOne(account, p);
		if (attachmentId) pushed++;
		else failed++;
	}
	return { pushed, push_failed: failed };
}

async function pushOne(account, { id, file_id, external_id }) {
	let error = null;
	let attachmentId = null;
	try {
		const bytes = await readFileBytes(file_id);
		if (!bytes) {
			error = "The receipt file is missing.";
		} else {
			const res = await pushMonzoAttachment(account, {
				externalTxId: external_id,
				buffer: bytes.buffer,
				fileName: bytes.record.original_name,
				mimeType: bytes.record.mime_type,
			});
			if (res.ok) attachmentId = res.attachment_id;
			else error = res.error;
		}
	} catch (err) {
		error = err?.message || String(err);
	}
	await db
		.update(bank_transaction_attachment)
		.set({ monzo_attachment_id: attachmentId, push_error: error })
		.where(eq(bank_transaction_attachment.id, id));
	return { attachmentId, error };
}

/** Give the matched expense this receipt if it has none, so the Expenses page shows it too. */
async function fillExpenseReceipt(tx, fileId) {
	if (tx.matched_to_type !== "expense" || !tx.matched_to_id) return;
	await db
		.update(expense)
		.set({ attachment_file_id: fileId })
		.where(and(eq(expense.id, tx.matched_to_id), isNull(expense.attachment_file_id)));
}

/**
 * Add a receipt to a bank line from Nexus. Stored straight away; pushed to
 * Monzo now when `account` (freshly refreshed) is given, otherwise on the
 * next sync.
 */
export async function addReceiptToTransaction(tx, { buffer, originalName, mimeType, uploadedBy, account }) {
	if (buffer.length > MAX_RECEIPT_BYTES) throw new Error("That file is over 15 MB.");
	const stored = await uploadFile(buffer, {
		originalName,
		mimeType,
		fileType: "receipt",
		uploadedBy,
		isPublic: false,
	});
	const [row] = await db
		.insert(bank_transaction_attachment)
		.values({
			venue_id: tx.venue_id,
			bank_transaction_id: tx.id,
			file_id: stored.id,
			origin: "nexus",
		})
		.returning();
	await fillExpenseReceipt(tx, stored.id);
	if (account && tx.source === "monzo") {
		const pushed = await pushOne(account, { id: row.id, file_id: stored.id, external_id: tx.external_id });
		return { ...row, in_monzo: Boolean(pushed.attachmentId), push_error: pushed.error };
	}
	return { ...row, in_monzo: false, push_error: null };
}

/** Receipts on the given bank lines, for the Banking page. */
export async function listReceiptsFor(transactionIds) {
	if (!transactionIds.length) return [];
	const rows = await db
		.select({
			id: bank_transaction_attachment.id,
			bank_transaction_id: bank_transaction_attachment.bank_transaction_id,
			file_id: bank_transaction_attachment.file_id,
			origin: bank_transaction_attachment.origin,
			in_monzo: sql`${bank_transaction_attachment.monzo_attachment_id} IS NOT NULL`,
			push_error: bank_transaction_attachment.push_error,
			createdAt: bank_transaction_attachment.createdAt,
		})
		.from(bank_transaction_attachment)
		.where(
			and(
				inArray(bank_transaction_attachment.bank_transaction_id, transactionIds),
				isNull(bank_transaction_attachment.deletedAt),
				isNotNull(bank_transaction_attachment.file_id),
			),
		);
	return rows;
}

function receiptName(url, mimeType) {
	let base = "";
	try {
		base = decodeURIComponent(path.basename(new URL(url).pathname));
	} catch { /* */ }
	// Monzo prefixes names with a random key: "Exy3I0…-0000B9…_August_2026.pdf".
	base = base.replace(/^[A-Za-z0-9]+-[A-Za-z0-9]+_/, "");
	if (base && path.extname(base)) return base;
	const ext = { "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg", "image/heic": ".heic" }[mimeType] ?? "";
	return `receipt${ext}`;
}
