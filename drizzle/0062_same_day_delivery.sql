ALTER TABLE "settings" ALTER COLUMN "order_cutoff_min" SET DEFAULT 480;--> statement-breakpoint
-- Same-day delivery: orders before 8am go out that day, later ones on the next delivery day.
UPDATE "settings" SET "order_cutoff_min" = 480;
