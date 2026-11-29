ALTER TABLE "machine" ADD COLUMN "key_public" text;--> statement-breakpoint
ALTER TABLE "machine" ADD COLUMN "key_state" text;--> statement-breakpoint
ALTER TABLE "machine" ADD COLUMN "key_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "machine" ADD COLUMN "key_grant" text;--> statement-breakpoint
ALTER TABLE "machine" ADD COLUMN "key_record" text;--> statement-breakpoint
ALTER TABLE "machine" ADD COLUMN "key_granted_key_id" text;--> statement-breakpoint
ALTER TABLE "machine" ADD CONSTRAINT "machine_key_public_shape" CHECK ("machine"."key_public" ~ '^abq1[.][A-Za-z0-9_-]{87}$');--> statement-breakpoint
ALTER TABLE "machine" ADD CONSTRAINT "machine_key_state_known" CHECK ("machine"."key_state" in ('pending', 'granted', 'rejected'));--> statement-breakpoint
ALTER TABLE "machine" ADD CONSTRAINT "machine_key_request_all_or_nothing" CHECK (("machine"."key_state" is null) = ("machine"."key_public" is null) and ("machine"."key_state" is null) = ("machine"."key_requested_at" is null));--> statement-breakpoint
ALTER TABLE "machine" ADD CONSTRAINT "machine_key_grant_shape" CHECK ("machine"."key_grant" ~ '^abg1[.][A-Za-z0-9_-]{167}$');--> statement-breakpoint
ALTER TABLE "machine" ADD CONSTRAINT "machine_key_granted_key_id_shape" CHECK ("machine"."key_granted_key_id" ~ '^[0-9a-f]{16}$');--> statement-breakpoint
ALTER TABLE "machine" ADD CONSTRAINT "machine_key_record_sealed" CHECK ("machine"."key_record" ~ '^abe1[.][A-Za-z0-9_-]{38,}$');--> statement-breakpoint
ALTER TABLE "machine" ADD CONSTRAINT "machine_key_grant_all_or_nothing" CHECK (("machine"."key_grant" is null) = ("machine"."key_record" is null) and ("machine"."key_grant" is null) = ("machine"."key_granted_key_id" is null) and ("machine"."key_state" is distinct from 'granted' or "machine"."key_grant" is not null));