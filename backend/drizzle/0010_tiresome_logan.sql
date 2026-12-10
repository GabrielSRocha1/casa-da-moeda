ALTER TABLE "kyc_documents" ADD COLUMN "selfie_mime" varchar(50);--> statement-breakpoint
ALTER TABLE "kyc_documents" ADD COLUMN "selfie_data_base64" text;--> statement-breakpoint
ALTER TABLE "kyc_documents" ADD COLUMN "selfie_sha256" varchar(64);