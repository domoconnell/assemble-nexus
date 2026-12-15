CREATE TABLE "bank_transaction_attachment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"venue_id" uuid NOT NULL,
	"bank_transaction_id" uuid NOT NULL,
	"file_id" uuid,
	"origin" text NOT NULL,
	"monzo_attachment_id" text,
	"push_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "bank_account" ADD COLUMN "auth_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bank_account" ADD COLUMN "auth_reminders_sent" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_transaction_attachment" ADD CONSTRAINT "bank_transaction_attachment_venue_id_venue_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venue"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transaction_attachment" ADD CONSTRAINT "bank_transaction_attachment_bank_transaction_id_bank_transaction_id_fk" FOREIGN KEY ("bank_transaction_id") REFERENCES "public"."bank_transaction"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_transaction_attachment" ADD CONSTRAINT "bank_transaction_attachment_file_id_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."file"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bank_transaction_attachment_tx_idx" ON "bank_transaction_attachment" USING btree ("bank_transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_transaction_attachment_monzo_unique" ON "bank_transaction_attachment" USING btree ("monzo_attachment_id");