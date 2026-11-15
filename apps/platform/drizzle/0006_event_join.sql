ALTER TABLE "events" ADD COLUMN "join_pin" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "join_opened_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "join_failures" integer DEFAULT 0 NOT NULL;