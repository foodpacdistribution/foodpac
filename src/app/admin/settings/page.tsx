import { GoogleAdsCard } from "./google-ads-card";
import { and, asc, desc, eq, like, ne } from "drizzle-orm";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { apiKeys, depots, orderFeeds, salesOrders, users } from "@/lib/db/schema";
import { geocoderName } from "@/lib/geo/geocode";
import { routingName } from "@/lib/geo/routing";
import { getSettings } from "@/lib/planning";
import { IntegrationsCard } from "./integrations";
import { SettingsClient } from "./settings-client";
import { ShopSettingsCard } from "./shop-settings";
import { BusinessDetailsCard } from "./business-details";
import { checkStripe, stripeEnabled } from "@/lib/stripe";
import { StripeCard } from "./stripe-card";
import { databaseUrl } from "@/lib/db/url";
import { emailDomainStatus, officeEmail, resendKeyHasExtra, senderAddress } from "@/lib/email";
import { customersDueRestock } from "@/lib/restock";
import { customersOverdue } from "@/lib/overdue";
import { aud } from "@/lib/money";
import { todayIn } from "@/lib/time";
import { EmailCard } from "./email-card";
import { cookies } from "next/headers";
import { T } from "@/components/i18n";
import { ThemeSwitch } from "@/components/theme-switch";
import { Card, CardHeader } from "@/components/ui";
import { isTheme, THEME_COOKIE } from "@/lib/theme";
import { SITE } from "@/app/(site)/site-info";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const me = await requireUser(["admin"]);
  const saved = (await cookies()).get(THEME_COOKIE)?.value;
  const db = await getDb();
  const s0 = await getSettings(db);
  const [s, userRows, depotRows, keyRows, feedRows, emailDomain, restockDue, overdue, stripeCheck, testPaid] = await Promise.all([
    Promise.resolve(s0),
    db.select({ id: users.id, name: users.name, email: users.email, role: users.role, extraRoles: users.extraRoles, driverId: users.driverId }).from(users).where(ne(users.role, "customer")).orderBy(asc(users.role), asc(users.name)),
    db.select().from(depots).orderBy(asc(depots.createdAt)),
    db.select().from(apiKeys).orderBy(desc(apiKeys.createdAt)),
    db.select().from(orderFeeds).orderBy(asc(orderFeeds.createdAt)),
    emailDomainStatus(),
    customersDueRestock(db),
    customersOverdue(db, todayIn(s0.timezone)),
    checkStripe(),
    // Counted as paid, though only test keys were used.
    db.select({ id: salesOrders.id, number: salesOrders.number }).from(salesOrders).where(and(like(salesOrders.stripeSessionId, "cs\\_test\\_%"), eq(salesOrders.paymentStatus, "paid"))).orderBy(desc(salesOrders.createdAt)).limit(50),
  ]);

  return (
    <SettingsClient
      settings={s}
      restockDue={restockDue.map((c) => c.name)}
      overdue={overdue.map((c) => `${c.name} ${aud(c.overdueCents)}`)}
      meId={me.id}
      users={userRows}
      depots={depotRows.map((d) => ({ id: d.id, name: d.name, address: d.address, located: d.lat !== null, active: d.active }))}
      services={{
        database: databaseUrl() ? "PostgreSQL (DATABASE_URL / POSTGRES_URL)" : "Embedded local database (.data/pglite) — set DATABASE_URL for production",
        geocoder: geocoderName() === "google" ? "Google Geocoding API" : "OpenStreetMap Nominatim (free, 1 request/sec)",
        "map display": process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ? "Google Maps" : "OpenStreetMap — set NEXT_PUBLIC_GOOGLE_MAPS_API_KEY for Google Maps",
        routing: routingName(),
        "card payments": stripeEnabled() ? "Stripe" : process.env.STRIPE_SECRET_KEY ? "Off — the Stripe keys aren't live ones" : "Off — set STRIPE_SECRET_KEY to accept cards",
        "scheduled sync": process.env.CRON_SECRET ? "Cron enabled (see vercel.json for the schedule)" : "Set CRON_SECRET to enable scheduled feed sync",
      }}
    >
      <Card>
        <CardHeader title={<T>{"Appearance"}</T>} subtitle={<T>{"Light or dark for the back office on this device. Auto follows the device's own setting. Invoices and other printable sheets stay light."}</T>} />
        <div className="px-4 pb-4">
          <ThemeSwitch current={isTheme(saved) ? saved : "light"} />
        </div>
      </Card>
      <BusinessDetailsCard contactPhone={s.contactPhone} contactEmail={s.contactEmail} contactAddress={s.contactAddress} abn={s.abn || SITE.abn} openingHours={s.openingHours} />
      <GoogleAdsCard id={s.googleAdsId} labels={s.googleAdsLabels} />
      <EmailCard sender={senderAddress()} office={officeEmail()} domain={emailDomain} keyHasExtra={resendKeyHasExtra()} myEmail={me.email} />
      <StripeCard check={stripeCheck} testPaid={testPaid} />
      <ShopSettingsCard
        deliveryFeeCents={s.deliveryFeeCents}
        freeDeliveryOverCents={s.freeDeliveryOverCents}
        minOrderCents={s.minOrderCents}
        orderCutoffMin={s.orderCutoffMin}
        deliveryDays={s.deliveryDays}
        bankDetails={s.bankDetails}
        stripe={stripeEnabled()}
      />
      <IntegrationsCard
        keys={keyRows.map((k) => ({
          id: k.id,
          name: k.name,
          prefix: k.prefix,
          createdAt: k.createdAt.toISOString(),
          lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
          revoked: !!k.revokedAt,
        }))}
        feeds={feedRows.map((f) => ({
          id: f.id,
          name: f.name,
          url: f.url,
          format: f.format,
          dateMode: f.dateMode,
          enabled: f.enabled,
          hasAuth: !!f.authHeader,
          mapping: f.mapping,
          lastResult: f.lastResult,
        }))}
      />
    </SettingsClient>
  );
}
