import { pgTable, uuid, text, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { venue } from "./venue.js";
import { bank_transaction } from "./bank_transaction.js";
import { file } from "./file.js";

export const RECEIPT_ORIGINS = ["monzo", "nexus"];

/**
 * A receipt (or other attachment) on a bank line, kept in both Nexus and
 * the bank until it's clear which one is the year-end source of truth.
 *
 * `origin` says where it was first added. Monzo receipts are copied into
 * S3 on sync (`monzo_attachment_id` set from the start); receipts added in
 * Nexus, on the bank line or on the expense it's matched to, are pushed to
 * Monzo and get their `monzo_attachment_id` once Monzo accepts them.
 * `push_error` holds the last failed push, retried on every sync.
 */
export const bank_transaction_attachment = pgTable(
	"bank_transaction_attachment",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		venue_id: uuid("venue_id").notNull().references(() => venue.id, { onDelete: "cascade" }),
		bank_transaction_id: uuid("bank_transaction_id")
			.notNull()
			.references(() => bank_transaction.id, { onDelete: "cascade" }),
		file_id: uuid("file_id").references(() => file.id, { onDelete: "set null" }),
		origin: text("origin").notNull(),
		monzo_attachment_id: text("monzo_attachment_id"),
		push_error: text("push_error"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().$onUpdate(() => new Date()).notNull(),
		deletedAt: timestamp("deleted_at", { withTimezone: true }),
	},
	(t) => [
		index("bank_transaction_attachment_tx_idx").on(t.bank_transaction_id),
		uniqueIndex("bank_transaction_attachment_monzo_unique").on(t.monzo_attachment_id),
	],
);
