CREATE TYPE "public"."token_category" AS ENUM('crypto_currency', 'utility_token');--> statement-breakpoint
CREATE TYPE "public"."token_config_status" AS ENUM('LOCKED');--> statement-breakpoint
CREATE TYPE "public"."token_standard" AS ENUM('spl', 'token-2022');--> statement-breakpoint
CREATE TABLE "token_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(60) NOT NULL,
	"symbol" varchar(10) NOT NULL,
	"image_url" text,
	"image_locked" boolean DEFAULT true NOT NULL,
	"category" "token_category" NOT NULL,
	"standard" "token_standard" DEFAULT 'spl' NOT NULL,
	"revoke_mint" boolean DEFAULT false NOT NULL,
	"revoke_freeze" boolean DEFAULT false NOT NULL,
	"revoke_update" boolean DEFAULT false NOT NULL,
	"transfer_fee_bps" integer DEFAULT 0 NOT NULL,
	"fee_recipients" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deflation_enabled" boolean DEFAULT false NOT NULL,
	"deflation_burn_bps" integer DEFAULT 0 NOT NULL,
	"reflection_enabled" boolean DEFAULT false NOT NULL,
	"reflection_bps" integer DEFAULT 0 NOT NULL,
	"reflection_min_hold" numeric(30, 0) DEFAULT '0' NOT NULL,
	"anti_whale_enabled" boolean DEFAULT false NOT NULL,
	"max_wallet_bps" integer DEFAULT 0 NOT NULL,
	"max_tx_bps" integer DEFAULT 0 NOT NULL,
	"anti_bot_enabled" boolean DEFAULT false NOT NULL,
	"anti_bot_window_blocks" integer DEFAULT 0 NOT NULL,
	"blacklist_enabled" boolean DEFAULT false NOT NULL,
	"blacklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"creator_wallet" varchar(100),
	"onchain_mint" varchar(100),
	"status" "token_config_status" DEFAULT 'LOCKED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "token_configs_symbol_idx" ON "token_configs" USING btree ("symbol");--> statement-breakpoint
CREATE INDEX "token_configs_creator_idx" ON "token_configs" USING btree ("creator_wallet");