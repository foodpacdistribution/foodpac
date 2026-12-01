CREATE TABLE "user_shops" (
	"user_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_shops_user_id_customer_id_pk" PRIMARY KEY("user_id","customer_id")
);
--> statement-breakpoint
ALTER TABLE "user_shops" ADD CONSTRAINT "user_shops_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_shops" ADD CONSTRAINT "user_shops_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_shops_customer_idx" ON "user_shops" USING btree ("customer_id");--> statement-breakpoint
-- Every shop each customer login opens: its own, and the owner's others. Read-only.
CREATE VIEW "customer_logins" WITH (security_invoker = true) AS
  SELECT id AS user_id, customer_id, true AS home FROM "users" WHERE role = 'customer' AND customer_id IS NOT NULL
  UNION
  SELECT s.user_id, s.customer_id, false FROM "user_shops" s JOIN "users" u ON u.id = s.user_id
  WHERE u.role = 'customer' AND s.customer_id IS DISTINCT FROM u.customer_id;
--> statement-breakpoint
-- Like every table: out of reach of Supabase's public API (see 0007).
ALTER TABLE "user_shops" ENABLE ROW LEVEL SECURITY;
