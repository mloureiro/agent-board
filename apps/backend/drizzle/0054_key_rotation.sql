ALTER TABLE "app_user" ADD COLUMN "key_index" text;--> statement-breakpoint
ALTER TABLE "app_user" ADD COLUMN "previous_key_id" text;--> statement-breakpoint
ALTER TABLE "app_user" ADD COLUMN "rotation" jsonb;--> statement-breakpoint
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_key_index_sealed" CHECK ("app_user"."key_index" ~ '^abe1[.][A-Za-z0-9_-]{38,}$');--> statement-breakpoint
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_previous_key_id_shape" CHECK ("app_user"."previous_key_id" ~ '^[0-9a-f]{16}$');--> statement-breakpoint
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_rotation_needs_key" CHECK ("app_user"."rotation" is null or "app_user"."key_id" is not null);