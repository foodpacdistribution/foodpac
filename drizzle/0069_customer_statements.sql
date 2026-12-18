CREATE TABLE "customer_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"sent_on" date NOT NULL,
	"sent_to" text NOT NULL,
	"owing_cents" integer NOT NULL,
	"overdue_cents" integer NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "monthly_statements" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_statements" ADD CONSTRAINT "customer_statements_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_statements" ADD CONSTRAINT "customer_statements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_statements_customer_idx" ON "customer_statements" USING btree ("customer_id","sent_on");--> statement-breakpoint
-- Like every table: out of reach of Supabase's public API (see 0007).
ALTER TABLE "customer_statements" ENABLE ROW LEVEL SECURITY;