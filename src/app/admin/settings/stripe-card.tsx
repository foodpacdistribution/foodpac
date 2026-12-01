import { BadgeCheck, CreditCard, TriangleAlert } from "lucide-react";
import { T } from "@/components/i18n";
import { Badge, Card, CardHeader } from "@/components/ui";
import type { StripeCheck } from "@/lib/stripe";

const MODE = { live: "Real payments", test: "Test keys: no real money", unknown: "Unknown kind of key", off: "Off" } as const;

/** Whether online payments are real, and what stands in the way. */
export function StripeCard({ check, testPaid }: { check: StripeCheck; testPaid: { id: string; number: string }[] }) {
  const real = check.mode === "live" && check.taking && check.account?.charges !== false;
  return (
    <Card id="payments">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <CreditCard className="size-4 text-slate-400" /> <T>{"Online payments (Stripe)"}</T>
          </span>
        }
        action={<Badge tone={real ? "green" : check.mode === "off" ? "slate" : "red"}>{MODE[check.mode]}</Badge>}
      />
      <div className="space-y-2 p-4 text-sm">
        {real && (
          <p className="flex items-start gap-2 text-emerald-800">
            <BadgeCheck className="mt-0.5 size-4 shrink-0" /> <T>{"Customers are really charged, and an order is only marked paid once Stripe confirms the full amount."}</T>
          </p>
        )}
        {check.problems.map((p) => (
          <p key={p} className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" /> <T>{p}</T>
          </p>
        ))}
        {testPaid.length > 0 && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-red-800 ring-1 ring-red-200">
            <T>{"Marked paid by a test payment, so no money came in:"}</T>{" "}
            {testPaid.map((o, i) => (
              <span key={o.id}>
                {i > 0 && ", "}
                <a href={`/admin/sales/${o.id}`} className="font-medium underline">{o.number}</a>
              </span>
            ))}
          </p>
        )}
      </div>
    </Card>
  );
}
