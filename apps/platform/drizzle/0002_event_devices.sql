CREATE TABLE "event_devices" (
	"event_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_devices_event_id_device_id_pk" PRIMARY KEY("event_id","device_id")
);
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "control_urls" jsonb;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "app_version" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "last_status" jsonb;--> statement-breakpoint
ALTER TABLE "event_devices" ADD CONSTRAINT "event_devices_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_devices" ADD CONSTRAINT "event_devices_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_devices_device_idx" ON "event_devices" USING btree ("device_id");