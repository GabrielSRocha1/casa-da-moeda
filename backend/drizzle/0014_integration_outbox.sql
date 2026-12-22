CREATE TABLE "integration_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" varchar(200) NOT NULL,
	"event_type" varchar(80) NOT NULL,
	"destination" varchar(40) NOT NULL,
	"asset_id" varchar(120) NOT NULL,
	"payload" jsonb NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);

--> statement-breakpoint
CREATE UNIQUE INDEX "integration_outbox_event_uq" ON "integration_outbox" USING btree ("destination","event_id");
--> statement-breakpoint
CREATE INDEX "integration_outbox_due_idx" ON "integration_outbox" USING btree ("status","next_attempt_at");
--> statement-breakpoint
CREATE INDEX "integration_outbox_asset_idx" ON "integration_outbox" USING btree ("asset_id");
--> statement-breakpoint
ALTER TABLE "integration_outbox" ENABLE ROW LEVEL SECURITY;
