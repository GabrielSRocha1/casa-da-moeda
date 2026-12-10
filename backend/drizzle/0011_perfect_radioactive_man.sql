CREATE TYPE "public"."kusp_alert_severity" AS ENUM('INFO', 'WARNING', 'HIGH', 'CRITICAL');--> statement-breakpoint
CREATE TYPE "public"."kusp_alert_status" AS ENUM('OPEN', 'ACKNOWLEDGED', 'RESOLVED');--> statement-breakpoint
CREATE TYPE "public"."kusp_approval_status" AS ENUM('PENDING', 'APPROVED', 'REJECTED', 'EXECUTED', 'EXPIRED');--> statement-breakpoint
CREATE TYPE "public"."kusp_asset_status" AS ENUM('DRAFT', 'ACTIVE', 'PAUSED', 'RETIRED');--> statement-breakpoint
CREATE TYPE "public"."kusp_bank_account_status" AS ENUM('PENDING_VERIFICATION', 'VERIFIED', 'SUSPENDED');--> statement-breakpoint
CREATE TYPE "public"."kusp_chain_family" AS ENUM('solana', 'evm', 'other');--> statement-breakpoint
CREATE TYPE "public"."kusp_chain_status" AS ENUM('ACTIVE', 'DEGRADED', 'DISABLED');--> statement-breakpoint
CREATE TYPE "public"."kusp_deployment_status" AS ENUM('PLANNED', 'ACTIVE', 'PAUSED', 'RETIRED');--> statement-breakpoint
CREATE TYPE "public"."kusp_exception_status" AS ENUM('OPEN', 'INVESTIGATING', 'RESOLVED');--> statement-breakpoint
CREATE TYPE "public"."kusp_investment_event_kind" AS ENUM('APPLY', 'REDEEM', 'YIELD_RECEIVED', 'FEE', 'MARK', 'MATURITY');--> statement-breakpoint
CREATE TYPE "public"."kusp_investment_status" AS ENUM('ACTIVE', 'MATURED', 'REDEEMED', 'DEFAULTED');--> statement-breakpoint
CREATE TYPE "public"."kusp_issuer_status" AS ENUM('PENDING_KYB', 'ACTIVE', 'SUSPENDED');--> statement-breakpoint
CREATE TYPE "public"."kusp_liquidity_class" AS ENUM('IMMEDIATE', 'SCHEDULED', 'AT_MATURITY');--> statement-breakpoint
CREATE TYPE "public"."kusp_movement_direction" AS ENUM('IN', 'OUT');--> statement-breakpoint
CREATE TYPE "public"."kusp_movement_kind" AS ENUM('DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'YIELD', 'FEE', 'REDEMPTION_PAYOUT', 'ADJUSTMENT');--> statement-breakpoint
CREATE TYPE "public"."kusp_movement_status" AS ENUM('PENDING', 'CONFIRMED', 'RECONCILED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."kusp_price_status" AS ENUM('VALID', 'STALE', 'REVOKED');--> statement-breakpoint
CREATE TYPE "public"."kusp_rate_type" AS ENUM('CONTRACTED', 'ESTIMATED');--> statement-breakpoint
CREATE TYPE "public"."kusp_redemption_status" AS ENUM('REQUESTED', 'IN_REVIEW', 'AWAITING_APPROVAL', 'AWAITING_LIQUIDITY', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED', 'INVESTIGATING');--> statement-breakpoint
CREATE TYPE "public"."kusp_role" AS ENUM('SUPERADMIN', 'FINANCE_ADMIN', 'TREASURY_MANAGER', 'RESERVE_MANAGER', 'INVESTMENT_MANAGER', 'REDEMPTION_OPERATOR', 'AUDITOR', 'ANALYST', 'ISSUER_CLIENT');--> statement-breakpoint
CREATE TYPE "public"."kusp_verification_level" AS ENUM('DECLARED', 'ATTESTED', 'AUDITED');--> statement-breakpoint
CREATE TABLE "kusp_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"severity" "kusp_alert_severity" NOT NULL,
	"kind" varchar(60) NOT NULL,
	"asset_id" uuid,
	"message" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "kusp_alert_status" DEFAULT 'OPEN' NOT NULL,
	"dedupe_key" varchar(120),
	"acknowledged_by" varchar(254),
	"resolved_by" varchar(254),
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(60) NOT NULL,
	"payload" jsonb NOT NULL,
	"requested_by" varchar(254) NOT NULL,
	"required_approvals" integer DEFAULT 1 NOT NULL,
	"approvals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "kusp_approval_status" DEFAULT 'PENDING' NOT NULL,
	"result" jsonb,
	"expires_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_asset_deployments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"chain_id" uuid NOT NULL,
	"contract_address" varchar(100) NOT NULL,
	"token_standard" varchar(20) DEFAULT 'token-2022' NOT NULL,
	"decimals" integer NOT NULL,
	"is_canonical" boolean DEFAULT false NOT NULL,
	"status" "kusp_deployment_status" DEFAULT 'ACTIVE' NOT NULL,
	"treasury_address" varchar(100),
	"deployed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_asset_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"changed_by" varchar(254) NOT NULL,
	"changes" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_code" varchar(40) NOT NULL,
	"name" varchar(80) NOT NULL,
	"symbol" varchar(12) NOT NULL,
	"decimals" integer DEFAULT 6 NOT NULL,
	"description" text,
	"icon_url" text,
	"issuer_id" uuid,
	"status" "kusp_asset_status" DEFAULT 'DRAFT' NOT NULL,
	"reference_price" numeric(24, 8) DEFAULT '1' NOT NULL,
	"reference_currency" varchar(8) DEFAULT 'USD' NOT NULL,
	"redeemable" boolean DEFAULT true NOT NULL,
	"max_supply" numeric(38, 0),
	"issuance_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"redemption_policy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"legacy_token_symbol" varchar(10),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor" varchar(254) NOT NULL,
	"actor_type" varchar(20) NOT NULL,
	"action" varchar(80) NOT NULL,
	"entity" varchar(60) NOT NULL,
	"entity_id" varchar(80),
	"before" jsonb,
	"after" jsonb,
	"source" varchar(20) DEFAULT 'api' NOT NULL,
	"result" varchar(20) DEFAULT 'ok' NOT NULL,
	"onchain_tx" varchar(120),
	"request_id" varchar(80),
	"chain_hash" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"institution" varchar(120) NOT NULL,
	"institution_country" varchar(2) DEFAULT 'BR' NOT NULL,
	"agency" varchar(20),
	"account_number" varchar(40) NOT NULL,
	"currency" varchar(8) NOT NULL,
	"holder_name" varchar(160) NOT NULL,
	"holder_document" varchar(32) NOT NULL,
	"status" "kusp_bank_account_status" DEFAULT 'PENDING_VERIFICATION' NOT NULL,
	"verification_note" text,
	"verified_by" varchar(254),
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_chains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" varchar(40) NOT NULL,
	"name" varchar(60) NOT NULL,
	"family" "kusp_chain_family" NOT NULL,
	"chain_ref" varchar(100),
	"explorer_url" text,
	"status" "kusp_chain_status" DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_investment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"investment_id" uuid NOT NULL,
	"kind" "kusp_investment_event_kind" NOT NULL,
	"amount_base" numeric(30, 0) DEFAULT '0' NOT NULL,
	"note" text,
	"proof_ref" text,
	"actor" varchar(254) NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_investments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid,
	"account_id" uuid,
	"institution" varchar(120) NOT NULL,
	"instrument" varchar(120) NOT NULL,
	"principal_base" numeric(30, 0) NOT NULL,
	"currency" varchar(8) NOT NULL,
	"rate_bps" integer DEFAULT 0 NOT NULL,
	"rate_type" "kusp_rate_type" DEFAULT 'ESTIMATED' NOT NULL,
	"start_date" timestamp with time zone NOT NULL,
	"maturity_date" timestamp with time zone,
	"liquidity_class" "kusp_liquidity_class" NOT NULL,
	"liquidity_days" integer,
	"risk_grade" varchar(10) DEFAULT 'N/A' NOT NULL,
	"status" "kusp_investment_status" DEFAULT 'ACTIVE' NOT NULL,
	"received_yield_base" numeric(30, 0) DEFAULT '0' NOT NULL,
	"accrued_yield_base" numeric(30, 0) DEFAULT '0' NOT NULL,
	"costs_base" numeric(30, 0) DEFAULT '0' NOT NULL,
	"redeemed_base" numeric(30, 0) DEFAULT '0' NOT NULL,
	"notes" text,
	"created_by" varchar(254) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_issuers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(160) NOT NULL,
	"document" varchar(32) NOT NULL,
	"document_type" varchar(16) DEFAULT 'cnpj' NOT NULL,
	"country" varchar(2) DEFAULT 'BR' NOT NULL,
	"contact_email" varchar(254),
	"status" "kusp_issuer_status" DEFAULT 'PENDING_KYB' NOT NULL,
	"kyb" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_por_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"reserve_snapshot_id" uuid,
	"supply_snapshot_id" uuid,
	"circulating_supply" numeric(38, 0) NOT NULL,
	"redemption_obligations_base" numeric(30, 0) NOT NULL,
	"eligible_reserves_base" numeric(30, 0) NOT NULL,
	"immediate_liquidity_base" numeric(30, 0) NOT NULL,
	"investments_base" numeric(30, 0) NOT NULL,
	"in_transit_base" numeric(30, 0) NOT NULL,
	"currency" varchar(8) NOT NULL,
	"coverage_bps" integer,
	"verification_level" "kusp_verification_level" DEFAULT 'DECLARED' NOT NULL,
	"attestor" varchar(160),
	"auditor" varchar(160),
	"documents" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"payload_hash" varchar(64),
	"signature" varchar(128),
	"signer_pubkey" varchar(64),
	"published" boolean DEFAULT false NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" varchar(254) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_price_publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"price" numeric(24, 8) NOT NULL,
	"currency" varchar(8) DEFAULT 'USD' NOT NULL,
	"source" varchar(60) NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_until" timestamp with time zone,
	"payload_hash" varchar(64),
	"signature" varchar(128),
	"signer_pubkey" varchar(64),
	"status" "kusp_price_status" DEFAULT 'VALID' NOT NULL,
	"published_by" varchar(254) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_reconciliation_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(60) NOT NULL,
	"asset_id" uuid,
	"description" text NOT NULL,
	"expected" jsonb,
	"actual" jsonb,
	"status" "kusp_exception_status" DEFAULT 'OPEN' NOT NULL,
	"resolution" text,
	"resolved_by" varchar(254),
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_redemption_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"redemption_id" uuid NOT NULL,
	"from_status" "kusp_redemption_status",
	"to_status" "kusp_redemption_status" NOT NULL,
	"actor" varchar(254) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"user_id" uuid,
	"requester_name" varchar(160) NOT NULL,
	"requester_document" varchar(32) NOT NULL,
	"token_amount_base" numeric(38, 0) NOT NULL,
	"reference_price" numeric(24, 8) NOT NULL,
	"fiat_amount_base" numeric(30, 0) NOT NULL,
	"currency" varchar(8) NOT NULL,
	"destination" jsonb NOT NULL,
	"source_wallet" varchar(100),
	"token_return_tx" varchar(120),
	"status" "kusp_redemption_status" DEFAULT 'REQUESTED' NOT NULL,
	"reserved_movement_id" uuid,
	"payout_movement_id" uuid,
	"payment_proof_ref" text,
	"rejection_reason" text,
	"idempotency_key" varchar(80),
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" varchar(254),
	"approved_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_reserve_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"min_coverage_bps" integer DEFAULT 10000 NOT NULL,
	"min_immediate_liquidity_bps" integer DEFAULT 2000 NOT NULL,
	"critical_coverage_bps" integer DEFAULT 9500 NOT NULL,
	"eligible_classes" jsonb DEFAULT '["cash","investment_immediate","investment_scheduled"]'::jsonb NOT NULL,
	"max_institution_exposure_bps" integer DEFAULT 5000 NOT NULL,
	"updated_by" varchar(254) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_reserve_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"currency" varchar(8) NOT NULL,
	"redemption_obligations_base" numeric(30, 0) NOT NULL,
	"eligible_reserves_base" numeric(30, 0) NOT NULL,
	"immediate_liquidity_base" numeric(30, 0) NOT NULL,
	"redeemable_investments_base" numeric(30, 0) NOT NULL,
	"maturing_investments_base" numeric(30, 0) NOT NULL,
	"in_transit_base" numeric(30, 0) NOT NULL,
	"committed_to_redemptions_base" numeric(30, 0) NOT NULL,
	"coverage_bps" integer,
	"open_exceptions" integer DEFAULT 0 NOT NULL,
	"data_complete" boolean NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_rpc_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain_id" uuid NOT NULL,
	"url" text NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_checked_at" timestamp with time zone,
	"last_latency_ms" integer,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_supply_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"deployment_id" uuid,
	"total_supply" numeric(38, 0) NOT NULL,
	"circulating_supply" numeric(38, 0) NOT NULL,
	"treasury_inventory" numeric(38, 0) DEFAULT '0' NOT NULL,
	"locked_supply" numeric(38, 0) DEFAULT '0' NOT NULL,
	"custody_supply" numeric(38, 0) DEFAULT '0' NOT NULL,
	"source" varchar(20) NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_treasury_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"direction" "kusp_movement_direction" NOT NULL,
	"kind" "kusp_movement_kind" NOT NULL,
	"amount_base" numeric(30, 0) NOT NULL,
	"currency" varchar(8) NOT NULL,
	"asset_id" uuid,
	"reference" varchar(160),
	"counterparty" varchar(160),
	"status" "kusp_movement_status" DEFAULT 'PENDING' NOT NULL,
	"proof_ref" text,
	"idempotency_key" varchar(80),
	"created_by" varchar(254) NOT NULL,
	"confirmed_by" varchar(254),
	"confirmed_at" timestamp with time zone,
	"occurred_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kusp_user_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "kusp_role" NOT NULL,
	"granted_by" varchar(254) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kusp_alerts" ADD CONSTRAINT "kusp_alerts_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_asset_deployments" ADD CONSTRAINT "kusp_asset_deployments_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_asset_deployments" ADD CONSTRAINT "kusp_asset_deployments_chain_id_kusp_chains_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."kusp_chains"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_asset_revisions" ADD CONSTRAINT "kusp_asset_revisions_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_assets" ADD CONSTRAINT "kusp_assets_issuer_id_kusp_issuers_id_fk" FOREIGN KEY ("issuer_id") REFERENCES "public"."kusp_issuers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_investment_events" ADD CONSTRAINT "kusp_investment_events_investment_id_kusp_investments_id_fk" FOREIGN KEY ("investment_id") REFERENCES "public"."kusp_investments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_investments" ADD CONSTRAINT "kusp_investments_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_investments" ADD CONSTRAINT "kusp_investments_account_id_kusp_bank_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."kusp_bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_por_reports" ADD CONSTRAINT "kusp_por_reports_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_por_reports" ADD CONSTRAINT "kusp_por_reports_reserve_snapshot_id_kusp_reserve_snapshots_id_fk" FOREIGN KEY ("reserve_snapshot_id") REFERENCES "public"."kusp_reserve_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_por_reports" ADD CONSTRAINT "kusp_por_reports_supply_snapshot_id_kusp_supply_snapshots_id_fk" FOREIGN KEY ("supply_snapshot_id") REFERENCES "public"."kusp_supply_snapshots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_price_publications" ADD CONSTRAINT "kusp_price_publications_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_reconciliation_exceptions" ADD CONSTRAINT "kusp_reconciliation_exceptions_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_redemption_events" ADD CONSTRAINT "kusp_redemption_events_redemption_id_kusp_redemptions_id_fk" FOREIGN KEY ("redemption_id") REFERENCES "public"."kusp_redemptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_redemptions" ADD CONSTRAINT "kusp_redemptions_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_redemptions" ADD CONSTRAINT "kusp_redemptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_redemptions" ADD CONSTRAINT "kusp_redemptions_reserved_movement_id_kusp_treasury_movements_id_fk" FOREIGN KEY ("reserved_movement_id") REFERENCES "public"."kusp_treasury_movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_redemptions" ADD CONSTRAINT "kusp_redemptions_payout_movement_id_kusp_treasury_movements_id_fk" FOREIGN KEY ("payout_movement_id") REFERENCES "public"."kusp_treasury_movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_reserve_policies" ADD CONSTRAINT "kusp_reserve_policies_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_reserve_snapshots" ADD CONSTRAINT "kusp_reserve_snapshots_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_rpc_endpoints" ADD CONSTRAINT "kusp_rpc_endpoints_chain_id_kusp_chains_id_fk" FOREIGN KEY ("chain_id") REFERENCES "public"."kusp_chains"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_supply_snapshots" ADD CONSTRAINT "kusp_supply_snapshots_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_supply_snapshots" ADD CONSTRAINT "kusp_supply_snapshots_deployment_id_kusp_asset_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."kusp_asset_deployments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_treasury_movements" ADD CONSTRAINT "kusp_treasury_movements_account_id_kusp_bank_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."kusp_bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_treasury_movements" ADD CONSTRAINT "kusp_treasury_movements_asset_id_kusp_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."kusp_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kusp_user_roles" ADD CONSTRAINT "kusp_user_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kusp_alerts_status_idx" ON "kusp_alerts" USING btree ("status","severity");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_alerts_dedupe_uq" ON "kusp_alerts" USING btree ("kind","dedupe_key") WHERE "kusp_alerts"."status" = 'OPEN';--> statement-breakpoint
CREATE INDEX "kusp_approvals_status_idx" ON "kusp_approvals" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_deployments_asset_chain_uq" ON "kusp_asset_deployments" USING btree ("asset_id","chain_id");--> statement-breakpoint
CREATE INDEX "kusp_deployments_contract_idx" ON "kusp_asset_deployments" USING btree ("contract_address");--> statement-breakpoint
CREATE INDEX "kusp_asset_revisions_asset_idx" ON "kusp_asset_revisions" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_assets_code_uq" ON "kusp_assets" USING btree ("asset_code");--> statement-breakpoint
CREATE INDEX "kusp_assets_symbol_idx" ON "kusp_assets" USING btree ("symbol");--> statement-breakpoint
CREATE INDEX "kusp_audit_log_entity_idx" ON "kusp_audit_log" USING btree ("entity","entity_id");--> statement-breakpoint
CREATE INDEX "kusp_audit_log_actor_idx" ON "kusp_audit_log" USING btree ("actor","created_at");--> statement-breakpoint
CREATE INDEX "kusp_bank_accounts_institution_idx" ON "kusp_bank_accounts" USING btree ("institution");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_chains_key_uq" ON "kusp_chains" USING btree ("key");--> statement-breakpoint
CREATE INDEX "kusp_investment_events_inv_idx" ON "kusp_investment_events" USING btree ("investment_id");--> statement-breakpoint
CREATE INDEX "kusp_investments_asset_idx" ON "kusp_investments" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "kusp_investments_status_idx" ON "kusp_investments" USING btree ("status","maturity_date");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_issuers_document_uq" ON "kusp_issuers" USING btree ("document");--> statement-breakpoint
CREATE INDEX "kusp_por_reports_asset_idx" ON "kusp_por_reports" USING btree ("asset_id","reported_at");--> statement-breakpoint
CREATE INDEX "kusp_price_publications_asset_idx" ON "kusp_price_publications" USING btree ("asset_id","published_at");--> statement-breakpoint
CREATE INDEX "kusp_recon_exceptions_status_idx" ON "kusp_reconciliation_exceptions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "kusp_redemption_events_red_idx" ON "kusp_redemption_events" USING btree ("redemption_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_redemptions_idem_uq" ON "kusp_redemptions" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "kusp_redemptions_asset_status_idx" ON "kusp_redemptions" USING btree ("asset_id","status");--> statement-breakpoint
CREATE INDEX "kusp_redemptions_user_idx" ON "kusp_redemptions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_reserve_policies_asset_uq" ON "kusp_reserve_policies" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "kusp_reserve_snapshots_asset_idx" ON "kusp_reserve_snapshots" USING btree ("asset_id","computed_at");--> statement-breakpoint
CREATE INDEX "kusp_rpc_endpoints_chain_idx" ON "kusp_rpc_endpoints" USING btree ("chain_id");--> statement-breakpoint
CREATE INDEX "kusp_supply_snapshots_asset_idx" ON "kusp_supply_snapshots" USING btree ("asset_id","captured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_treasury_movements_idem_uq" ON "kusp_treasury_movements" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "kusp_treasury_movements_account_idx" ON "kusp_treasury_movements" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "kusp_treasury_movements_asset_idx" ON "kusp_treasury_movements" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kusp_user_roles_uq" ON "kusp_user_roles" USING btree ("user_id","role");