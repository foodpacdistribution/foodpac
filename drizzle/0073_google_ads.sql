ALTER TABLE "settings" ADD COLUMN "google_ads_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "google_ads_labels" jsonb DEFAULT '{}'::jsonb NOT NULL;