ALTER TABLE "customers" ADD COLUMN "overdue_reminded_on" date;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "overdue_reminders" boolean DEFAULT false NOT NULL;