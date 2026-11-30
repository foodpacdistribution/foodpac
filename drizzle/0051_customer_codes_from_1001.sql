-- New customers are numbered from C1001. The next number that nobody has is given, whatever codes
-- were imported or typed in (C10001… from before, or an old system's C1005), ignoring case.
CREATE OR REPLACE FUNCTION public.next_customer_code() RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = public AS $$
DECLARE
  candidate text;
BEGIN
  LOOP
    candidate := 'C' || nextval('public.customer_code_no');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.customers WHERE lower(code) = lower(candidate));
  END LOOP;
  RETURN candidate;
END $$;--> statement-breakpoint
ALTER SEQUENCE "public"."customer_code_no" START WITH 1001 RESTART WITH 1001;--> statement-breakpoint
ALTER TABLE "customers" ALTER COLUMN "code" SET DEFAULT next_customer_code();
