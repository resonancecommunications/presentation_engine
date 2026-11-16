ALTER TABLE "events" ALTER COLUMN "transition_mode" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "transition_mode" SET DEFAULT 'off'::text;--> statement-breakpoint
-- No global default video any more: events that used it play their own video if they have one, otherwise none.
UPDATE "events" SET "transition_mode" = CASE WHEN EXISTS (SELECT 1 FROM "transition_videos" t WHERE t."event_id" = "events"."id") THEN 'custom' ELSE 'off' END WHERE "transition_mode" = 'default';--> statement-breakpoint
DELETE FROM "transition_videos" WHERE "event_id" IS NULL;--> statement-breakpoint
DROP TYPE "public"."transition_mode";--> statement-breakpoint
CREATE TYPE "public"."transition_mode" AS ENUM('custom', 'off');--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "transition_mode" SET DEFAULT 'off'::"public"."transition_mode";--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "transition_mode" SET DATA TYPE "public"."transition_mode" USING "transition_mode"::"public"."transition_mode";