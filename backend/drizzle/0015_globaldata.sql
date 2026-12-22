CREATE TABLE "gd_api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"partner" varchar(80) NOT NULL,
	"key_hash" varchar(64) NOT NULL,
	"key_prefix" varchar(12) NOT NULL,
	"scopes" varchar(120) DEFAULT 'read' NOT NULL,
	"limit_per_minute" integer DEFAULT 600 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);

--> statement-breakpoint
CREATE TABLE "gd_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mint" varchar(44) NOT NULL,
	"slot" bigint NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"status" varchar(20) NOT NULL,
	"status_reason" varchar(60),
	"total_supply" text,
	"locked_in_pool" text,
	"available_for_sale" text,
	"circulating" text,
	"reserve" text,
	"coverage_bps" text,
	"decimals" integer,
	"reserve_decimals" integer
);

--> statement-breakpoint
CREATE TABLE "gd_token_state" (
	"mint" varchar(44) PRIMARY KEY NOT NULL,
	"slot" bigint NOT NULL,
	"observation" jsonb NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint
CREATE TABLE "gd_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"event_id" varchar(160) NOT NULL,
	"event_type" varchar(60) NOT NULL,
	"payload" jsonb NOT NULL,
	"status" varchar(12) DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);

--> statement-breakpoint
CREATE TABLE "gd_webhooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key_id" uuid NOT NULL,
	"url" text NOT NULL,
	"events" varchar(240) NOT NULL,
	"secret_enc" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);

--> statement-breakpoint
CREATE UNIQUE INDEX "gd_api_keys_hash_uq" ON "gd_api_keys" USING btree ("key_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX "gd_history_mint_slot_uq" ON "gd_history" USING btree ("mint","slot");
--> statement-breakpoint
CREATE INDEX "gd_history_mint_time_idx" ON "gd_history" USING btree ("mint","observed_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "gd_deliveries_event_uq" ON "gd_webhook_deliveries" USING btree ("webhook_id","event_id");
--> statement-breakpoint
CREATE INDEX "gd_deliveries_due_idx" ON "gd_webhook_deliveries" USING btree ("status","next_attempt_at");
--> statement-breakpoint
CREATE INDEX "gd_webhooks_key_idx" ON "gd_webhooks" USING btree ("key_id");
--> statement-breakpoint
ALTER TABLE "gd_token_state" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "gd_history" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "gd_api_keys" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "gd_webhooks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "gd_webhook_deliveries" ENABLE ROW LEVEL SECURITY;
