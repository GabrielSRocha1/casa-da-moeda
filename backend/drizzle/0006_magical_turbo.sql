CREATE TYPE "public"."cofre_fee_model" AS ENUM('off', 'unica', 'evolutiva');--> statement-breakpoint
CREATE TABLE "cofre_fee_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_mint" varchar(100) NOT NULL,
	"model" "cofre_fee_model" DEFAULT 'off' NOT NULL,
	"evo_step" integer DEFAULT 0 NOT NULL,
	"casa_recipient" varchar(100),
	"casa_bps" integer DEFAULT 150 NOT NULL,
	"holders_bps" integer DEFAULT 400 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cofre_fee_configs_token_mint_unique" UNIQUE("token_mint")
);
