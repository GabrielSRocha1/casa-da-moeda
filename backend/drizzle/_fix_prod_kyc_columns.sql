-- Correção de produção: aplica manualmente as migrations 0007–0010 (KYC) que o
-- migrate() do boot serverless não concluiu (instância congela após a resposta na Vercel).
-- Causa do login 500: "column users.cpf_cnpj does not exist".
-- 100% idempotente — pode rodar mais de uma vez sem erro. Rodar no SQL Editor do Supabase.

-- 0007: enum kyc_status + colunas de KYC em users
DO $$ BEGIN
  CREATE TYPE "public"."kyc_status" AS ENUM('none', 'pending', 'approved', 'rejected');
EXCEPTION WHEN duplicate_object THEN null; END $$;

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "cpf_cnpj" varchar(14);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kyc_status" "kyc_status" DEFAULT 'none' NOT NULL;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kyc_submitted_at" timestamp with time zone;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kyc_reviewed_at" timestamp with time zone;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kyc_provider_ref" varchar(120);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kyc_doc_sha256" varchar(64);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kyc_doc_mime" varchar(50);

-- 0008: tabela kyc_documents + FK
CREATE TABLE IF NOT EXISTS "kyc_documents" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"mime" varchar(50) NOT NULL,
	"data_base64" text NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
DO $$ BEGIN
  ALTER TABLE "kyc_documents" ADD CONSTRAINT "kyc_documents_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- 0009: tipo de documento declarado
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "kyc_doc_type" varchar(8);

-- 0010: selfie no kyc_documents
ALTER TABLE "kyc_documents" ADD COLUMN IF NOT EXISTS "selfie_mime" varchar(50);
ALTER TABLE "kyc_documents" ADD COLUMN IF NOT EXISTS "selfie_data_base64" text;
ALTER TABLE "kyc_documents" ADD COLUMN IF NOT EXISTS "selfie_sha256" varchar(64);
