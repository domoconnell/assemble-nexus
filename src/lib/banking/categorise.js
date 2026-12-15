import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db/index.js";
import { bank_transaction } from "@/db/schema/entities/bank_transaction.js";
import { expense } from "@/db/schema/entities/expense.js";
import { bank_transaction_attachment } from "@/db/schema/entities/bank_transaction_attachment.js";
import { recurring_cost_item } from "@/db/schema/entities/recurring_cost_item.js";
import { expense_category } from "@/db/schema/entities/expense_category.js";
import { learnPayeeRules, payeeKeys, ruleFor } from "./match-rules.js";

function ymdLondon(d) {
	return new Intl.DateTimeFormat("en-CA", {
		year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/London",
	}).format(d);
}

/**
 * Record a bank line as a variable expense: create the `expense` row from
 * the line's amount and date, then link the line to it. Shared by the
 * Categorise dialog and the "same payee as last time" pass, so both write
 * the same shape. The line's first receipt, if it has one, goes on the
 * expense.
 */
export async function createExpenseForTransaction(tx, {
	kind = "spend",
	expense_category_id,
	description,
	supplier_name = null,
	notes = null,
	vat_cents = 0,
	attachment_file_id = null,
}) {
	// The line's receipt (pulled from Monzo or added on the Banking page)
	// becomes the expense's receipt, so the Expenses page has it too.
	if (!attachment_file_id) {
		const [receipt] = await db
			.select({ file_id: bank_transaction_attachment.file_id })
			.from(bank_transaction_attachment)
			.where(
				and(
					eq(bank_transaction_attachment.bank_transaction_id, tx.id),
					isNull(bank_transaction_attachment.deletedAt),
					isNotNull(bank_transaction_attachment.file_id),
				),
			)
			.orderBy(asc(bank_transaction_attachment.createdAt))
			.limit(1);
		attachment_file_id = receipt?.file_id ?? null;
	}
	const [created] = await db
		.insert(expense)
		.values({
			venue_id: tx.venue_id,
			kind,
			expense_category_id,
			date: ymdLondon(tx.transaction_time ?? tx.settled_at ?? new Date()),
			description: description.trim(),
			amount_cents: tx.amount_minor,
			vat_cents: vat_cents ?? 0,
			supplier_name: supplier_name?.trim() || null,
			notes: notes?.trim() || null,
			attachment_file_id,
		})
		.returning();
	await db
		.update(bank_transaction)
		.set({ matched_to_id: created.id, matched_to_type: "expense" })
		.where(eq(bank_transaction.id, tx.id));
	return created;
}

/**
 * Explain outgoing bank lines the way the admin explained the same payee
 * last time (Olilo → Utilities · Internet, Adfin → an expense in its
 * category). Runs after every sync. Only touches unexplained, non-PSP,
 * non-transfer OUT lines, and only when the payee's recent lines all agree
 * (`learnPayeeRules`), so a payee that's been categorised two different
 * ways is left for the admin.
 *
 * An expense created here copies the previous one's category, description
 * and supplier, and its VAT at the same rate.
 *
 * Returns `{ checked, recurring, expenses }`.
 */
export async function autoCategoriseOutbound(venueId) {
	const outFilter = and(
		eq(bank_transaction.venue_id, venueId),
		eq(bank_transaction.direction, "OUT"),
		eq(bank_transaction.is_transfer, false),
		eq(bank_transaction.is_church_transfer, false),
		sql`${bank_transaction.source} NOT IN ('stripe', 'square')`,
	);

	const unmatched = await db
		.select()
		.from(bank_transaction)
		.where(and(outFilter, isNull(bank_transaction.matched_to_type)));
	if (unmatched.length === 0) return { checked: 0, recurring: 0, expenses: 0 };

	const explained = await db
		.select({
			counterparty_account: bank_transaction.counterparty_account,
			counterparty_name: bank_transaction.counterparty_name,
			raw_payload: bank_transaction.raw_payload,
			at: sql`COALESCE(${bank_transaction.transaction_time}, ${bank_transaction.settled_at})`,
			matched_to_type: bank_transaction.matched_to_type,
			matched_to_id: bank_transaction.matched_to_id,
			amount_minor: bank_transaction.amount_minor,
			expense_kind: expense.kind,
			expense_category_id: expense.expense_category_id,
			expense_description: expense.description,
			expense_supplier: expense.supplier_name,
			expense_vat_cents: expense.vat_cents,
			expense_amount_cents: expense.amount_cents,
		})
		.from(bank_transaction)
		.leftJoin(
			expense,
			and(
				eq(bank_transaction.matched_to_type, "expense"),
				eq(expense.id, bank_transaction.matched_to_id),
				isNull(expense.deletedAt),
			),
		)
		.where(
			and(
				outFilter,
				inArray(bank_transaction.matched_to_type, ["recurring_cost_item", "expense"]),
			),
		)
		.orderBy(desc(sql`COALESCE(${bank_transaction.transaction_time}, ${bank_transaction.settled_at})`));

	// Only learn from targets that still exist.
	const [liveItems, liveCategories] = await Promise.all([
		db
			.select({ id: recurring_cost_item.id })
			.from(recurring_cost_item)
			.where(and(eq(recurring_cost_item.venue_id, venueId), isNull(recurring_cost_item.deletedAt))),
		db
			.select({ id: expense_category.id })
			.from(expense_category)
			.where(and(eq(expense_category.venue_id, venueId), isNull(expense_category.deletedAt))),
	]);
	const itemIds = new Set(liveItems.map((r) => r.id));
	const categoryIds = new Set(liveCategories.map((r) => r.id));

	const history = [];
	for (const h of explained) {
		let target = null;
		if (h.matched_to_type === "recurring_cost_item" && itemIds.has(h.matched_to_id)) {
			target = { kind: "recurring", id: h.matched_to_id };
		} else if (
			h.matched_to_type === "expense" &&
			h.expense_kind === "spend" &&
			categoryIds.has(h.expense_category_id)
		) {
			target = {
				kind: "expense",
				id: h.expense_category_id,
				description: h.expense_description,
				supplier_name: h.expense_supplier,
				vat_rate: h.expense_amount_cents > 0 ? (h.expense_vat_cents ?? 0) / h.expense_amount_cents : 0,
				from: h.at,
			};
		}
		if (target) history.push({ keys: payeeKeys(h), at: h.at, target });
	}
	const rules = learnPayeeRules(history);
	if (rules.size === 0) return { checked: unmatched.length, recurring: 0, expenses: 0 };

	let recurring = 0;
	let expenses = 0;
	for (const tx of unmatched) {
		const rule = ruleFor(tx, rules);
		if (!rule) continue;
		if (rule.kind === "recurring") {
			await db
				.update(bank_transaction)
				.set({ matched_to_id: rule.id, matched_to_type: "recurring_cost_item" })
				.where(and(eq(bank_transaction.id, tx.id), isNull(bank_transaction.matched_to_type)));
			recurring++;
			continue;
		}
		const since = rule.from ? ymdLondon(new Date(rule.from)) : null;
		await createExpenseForTransaction(tx, {
			expense_category_id: rule.id,
			description: rule.description,
			supplier_name: rule.supplier_name,
			vat_cents: Math.round(tx.amount_minor * rule.vat_rate),
			notes: since ? `Categorised automatically: same payee as ${since}.` : "Categorised automatically.",
		});
		expenses++;
	}
	return { checked: unmatched.length, recurring, expenses };
}
