CREATE TYPE "public"."kyc_status" AS ENUM('none', 'pending', 'approved', 'rejected');--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "cpf_cnpj" varchar(14);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kyc_status" "kyc_status" DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kyc_submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kyc_reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kyc_provider_ref" varchar(120);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kyc_doc_sha256" varchar(64);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "kyc_doc_mime" varchar(50);