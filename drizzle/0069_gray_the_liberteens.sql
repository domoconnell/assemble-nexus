ALTER TABLE "room_blockout" ADD COLUMN "booked_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "room_blockout" ADD COLUMN "contact_name" text;--> statement-breakpoint
ALTER TABLE "room_blockout" ADD COLUMN "contact_email" text;--> statement-breakpoint
ALTER TABLE "room_blockout" ADD CONSTRAINT "room_blockout_booked_by_user_id_user_id_fk" FOREIGN KEY ("booked_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;