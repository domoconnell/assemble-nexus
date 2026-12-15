import { pgTable, uuid, text, jsonb, boolean, integer, timestamp, index } from "drizzle-orm/pg-core";
import { venue } from "./venue.js";

export const BANK_PROVIDERS = ["starling", "revolut"];

/**
 * One row per connected bank account. A venue may have multiple - Revolut +
 * Starling, GBP + EUR, etc. The `provider` field selects which plugin
 * handles balance/transaction sync. The `credentials` JSONB is shaped
 * differently per provider (see each provider's plugin docs) so the
 * settings UI knows what to render.
 */
export const bank_account = pgTable(
	"bank_account",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		venue_id: uuid("venue_id").notNull().references(() => venue.id, { onDelete: "cascade" }),
		provider: text("provider").notNull(),
		label: text("label").notNull(),
		// Provider's stable identifier for this specific account (Starling
		// `accountUid`, Revolut account id, etc). Stored separately from the
		// jsonb credentials so the sync service can index/filter on it.
		external_account_uid: text("external_account_uid"),
		credentials: jsonb("credentials").default({}).notNull(),
		currency: text("currency").notNull().default("GBP"),
		is_active: boolean("is_active").notNull().default(true),
		sort_order: integer("sort_order").default(0).notNull(),
		last_synced_at: timestamp("last_synced_at", { withTimezone: true }),
		last_sync_error: text("last_sync_error"),
		// When the bank's consent runs out and the admin has to approve the
		// connection again (Monzo: about 89 days after authorising, observed
		// twice; the API docs don't say). Null for providers with keys that
		// don't lapse. Drives the reminder emails and the /bank/renew page.
		auth_expires_at: timestamp("auth_expires_at", { withTimezone: true }),
		// Which expiry reminders went out for the current consent, as
		// { "<stage>": ISO time }, so the daily run doesn't repeat one.
		// Cleared whenever the account is authorised again.
		auth_reminders_sent: jsonb("auth_reminders_sent").default({}).notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().$onUpdate(() => new Date()).notNull(),
		deletedAt: timestamp("deleted_at", { withTimezone: true }),
	},
	(t) => [
		index("bank_account_venue_active_idx").on(t.venue_id, t.is_active),
	],
);
