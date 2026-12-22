"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { attempt } from "@/lib/action";
import { assertUser } from "@/lib/auth/dal";
import { hashPassword } from "@/lib/auth/password";
import { getDb } from "@/lib/db";
import { apiKeys, depots, orderFeeds, settings, users } from "@/lib/db/schema";
import { geocodeAddress } from "@/lib/geo/geocode";
import { createApiKey, geocodeOrderIds, runFeed } from "@/lib/sync";
import { getSettings, UserError } from "@/lib/planning";
import { parseDollars } from "@/lib/money";
import { inputToMinutes } from "@/lib/time";
import { CONVERSION_KINDS, parseAdsId, parseAdsLabel } from "@/lib/google-ads";
import type { GoogleAdsLabels } from "@/lib/db/schema";

export async function saveSettings(_prev: unknown, form: FormData) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const db = await getDb();
    const current = await getSettings(db);
    const get = (k: string) => String(form.get(k) ?? "").trim();

    const timezone = get("timezone");
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone });
    } catch {
      throw new UserError("Unknown timezone.");
    }
    const num = (k: string, min: number, max: number) => {
      const n = Number(get(k));
      if (!Number.isFinite(n) || n < min || n > max) throw new UserError(`${k} must be between ${min} and ${max}.`);
      return n;
    };

    await db
      .update(settings)
      .set({
        companyName: get("companyName") || current.companyName,
        timezone,
        defaultServiceMin: Math.round(num("defaultServiceMin", 0, 240)),
        defaultStartMin: inputToMinutes(get("defaultStart")) ?? current.defaultStartMin,
        defaultMaxShiftMin: Math.round(num("defaultMaxShiftHours", 1, 16) * 60),
        trafficFactor: num("trafficFactor", 1, 2),
        returnToDepot: form.get("returnToDepot") === "on",
        reloadMin: Math.round(num("reloadMin", 0, 120)),
        closeBufferMin: Math.round(num("closeBufferMin", 0, 180)),
        beforeOpenMin: Math.round(num("beforeOpenMin", 0, 240)),
        requirePhoto: form.get("requirePhoto") === "on",
        requireSignature: form.get("requireSignature") === "on",
        notifyCustomers: form.get("notifyCustomers") === "on",
        restockReminders: form.get("restockReminders") === "on",
        overdueReminders: form.get("overdueReminders") === "on",
        monthlyStatements: form.get("monthlyStatements") === "on",
      })
      .where(eq(settings.id, 1));
    const message = "Settings saved";
    revalidatePath("/admin", "layout");
    return { message };
  });
}

export async function createStaffUser(_prev: unknown, form: FormData) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const db = await getDb();
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    const name = String(form.get("name") ?? "").trim();
    const role = String(form.get("role"));
    const password = String(form.get("password") ?? "");
    if (!email || !name) throw new UserError("Name and email are required.");
    if (role !== "admin" && role !== "dispatcher" && role !== "sales") throw new UserError("Choose a role.");
    if (password.length < 8) throw new UserError("Password must be at least 8 characters.");
    // One round trip: the unique email decides whether it's taken (no separate look-up first).
    const created = await db.insert(users).values({ email, name, role, passwordHash: await hashPassword(password) }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
    if (!created.length) throw new UserError("That email already has a login.");
    revalidatePath("/admin/settings");
    return { message: `Login created for ${name}` };
  });
}

/** Jobs that can be added to a login on top of its own (never admin or customer). */
const EXTRA_ROLES = ["dispatcher", "sales", "driver"] as const;

/**
 * Gives a staff or driver login more jobs to switch between (e.g. a driver who also sells).
 * Driving needs the login to be linked to a driver profile.
 */
export async function setExtraRoles(userId: string, roles: string[]) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const db = await getDb();
    const [u] = await db.select({ role: users.role, driverId: users.driverId, name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u || u.role === "customer") throw new UserError("Login not found.");
    const extra = EXTRA_ROLES.filter((r) => roles.includes(r) && r !== u.role);
    if (extra.includes("driver") && !u.driverId) throw new UserError("Only a login linked to a driver profile can drive. Add them on the Drivers page first.");
    await db.update(users).set({ extraRoles: extra }).where(eq(users.id, userId));
    revalidatePath("/admin/settings");
    return { message: "Roles saved" };
  });
}

export async function deleteUser(userId: string) {
  return attempt(async () => {
    const me = await assertUser(["admin"]);
    if (me.id === userId) throw new UserError("You can't remove your own login.");
    await (await getDb()).delete(users).where(eq(users.id, userId));
    revalidatePath("/admin/settings");
    return { message: "Login removed" };
  });
}

// ---------------------------------------------------------------------------
// Depots
// ---------------------------------------------------------------------------

export async function saveDepot(_prev: unknown, form: FormData) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const db = await getDb();
    const id = String(form.get("id") ?? "") || null;
    const name = String(form.get("name") ?? "").trim();
    const address = String(form.get("address") ?? "").trim();
    if (!name || !address) throw new UserError("Depot name and address are required.");
    const active = form.get("active") === "on";
    const [prev] = id ? await db.select().from(depots).where(eq(depots.id, id)).limit(1) : [];
    let coords = { lat: prev?.lat ?? null, lng: prev?.lng ?? null };
    let message = id ? "Depot updated" : "Depot added";
    if (!prev || prev.address !== address || prev.lat === null) {
      const r = await geocodeAddress(db, address);
      if (r.status === "failed") throw new UserError("Couldn't find that address. Try adding the suburb and postcode.");
      coords = { lat: r.lat, lng: r.lng };
      message += ` · located at ${r.label}`;
    }
    if (id) await db.update(depots).set({ name, address, active, ...coords }).where(eq(depots.id, id));
    else await db.insert(depots).values({ name, address, active, ...coords });
    revalidatePath("/admin", "layout");
    return { message };
  });
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

export async function createKey(name: string) {
  return attempt(async () => {
    await assertUser(["admin"]);
    if (!name.trim()) throw new UserError("Give the key a name, e.g. the system that will use it.");
    const key = await createApiKey(await getDb(), name.trim().slice(0, 60));
    revalidatePath("/admin/settings");
    return { data: key, message: "Key created. Copy it now — it won't be shown again." };
  });
}

export async function revokeKey(id: string) {
  return attempt(async () => {
    await assertUser(["admin"]);
    await (await getDb()).update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, id));
    revalidatePath("/admin/settings");
    return { message: "Key revoked" };
  });
}

export async function saveFeed(_prev: unknown, form: FormData) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const db = await getDb();
    const get = (k: string) => String(form.get(k) ?? "").trim();
    const id = get("id") || null;
    const name = get("name");
    const url = get("url");
    if (!name) throw new UserError("Name the feed.");
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    } catch {
      throw new UserError("Enter a valid http(s) URL.");
    }
    let mapping: Record<string, string> = {};
    if (get("mapping")) {
      try {
        mapping = JSON.parse(get("mapping"));
        if (typeof mapping !== "object" || Array.isArray(mapping)) throw new Error();
      } catch {
        throw new UserError('Column mapping must be JSON like {"orderNumber": "Order No", "address": "Ship To"}.');
      }
    }
    const values = {
      name,
      url,
      format: get("format") === "json" ? ("json" as const) : ("csv" as const),
      // Blank keeps the saved header when editing; "-" removes it.
      ...(get("authHeader") ? { authHeader: get("authHeader") === "-" ? null : get("authHeader") } : id ? {} : { authHeader: null }),
      mapping,
      dateMode: get("dateMode") === "tomorrow" ? ("tomorrow" as const) : ("today" as const),
      enabled: form.get("enabled") === "on",
    };
    if (id) await db.update(orderFeeds).set(values).where(eq(orderFeeds.id, id));
    else await db.insert(orderFeeds).values(values);
    revalidatePath("/admin/settings");
    return { message: id ? "Feed updated" : "Feed added" };
  });
}

export async function deleteFeed(id: string) {
  return attempt(async () => {
    await assertUser(["admin"]);
    await (await getDb()).delete(orderFeeds).where(eq(orderFeeds.id, id));
    revalidatePath("/admin/settings");
    return { message: "Feed removed" };
  });
}

export async function syncFeedNow(id: string) {
  return attempt(async () => {
    await assertUser(["admin", "dispatcher"]);
    const db = await getDb();
    const s = await getSettings(db);
    const r = await runFeed(db, id, s.timezone);
    if (r.geocodeIds.length) after(() => geocodeOrderIds(db, r.geocodeIds));
    revalidatePath("/admin/settings");
    revalidatePath("/admin/orders");
    if (!r.ok) throw new UserError(`Sync failed: ${r.message}`);
    return { message: `Synced: ${r.inserted} new, ${r.updated} updated, ${r.skipped} locked (already planned) · ${r.message}` };
  });
}

/** Online shop: delivery fee, free-delivery threshold, minimum order, order cut-off, delivery days, bank details. */
export async function saveShopSettings(_prev: unknown, form: FormData) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const db = await getDb();
    const get = (k: string) => String(form.get(k) ?? "").trim();
    const dollars = (k: string, label: string) => {
      const v = parseDollars(get(k) || "0");
      if (v === null) throw new UserError(`${label} must be an amount, e.g. 15.`);
      return v;
    };
    const cutoff = inputToMinutes(get("orderCutoff"));
    if (cutoff === null) throw new UserError("Enter the order cut-off time.");
    const deliveryDays = form.getAll("deliveryDays").map(Number).filter((d) => d >= 1 && d <= 7);
    if (!deliveryDays.length) throw new UserError("Pick at least one delivery day.");
    await db
      .update(settings)
      .set({
        deliveryFeeCents: dollars("deliveryFee", "Delivery fee"),
        freeDeliveryOverCents: dollars("freeDeliveryOver", "Free delivery threshold"),
        minOrderCents: dollars("minOrder", "Minimum order"),
        orderCutoffMin: cutoff,
        deliveryDays,
        bankDetails: get("bankDetails").slice(0, 1000),
      })
      .where(eq(settings.id, 1));
    revalidatePath("/admin/settings");
    return { message: "Shop settings saved" };
  });
}

/** Phone, email, address, ABN and hours shown on the website, invoices and emails. */
export async function saveBusinessDetails(_prev: unknown, form: FormData) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const db = await getDb();
    const get = (k: string, max: number) => String(form.get(k) ?? "").trim().slice(0, max);
    const contactEmail = get("contactEmail", 120);
    if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) throw new UserError("Enter a valid email address.");
    const contactPhone = get("contactPhone", 40);
    if (contactPhone && !/^[+\d][\d\s()-]{5,}$/.test(contactPhone)) throw new UserError("Enter a phone number using digits, spaces and + ( ) - only.");
    const abn = get("abn", 20);
    if (abn && abn.replace(/\s/g, "").length !== 11) throw new UserError("An ABN has 11 digits.");
    if (abn && !/^[\d\s]+$/.test(abn)) throw new UserError("An ABN has 11 digits.");
    await db
      .update(settings)
      .set({ contactPhone, contactEmail, contactAddress: get("contactAddress", 200), abn, openingHours: get("openingHours", 80) })
      .where(eq(settings.id, 1));
    // Footer, contact section, invoices: everything that shows these.
    revalidatePath("/", "layout");
    return { message: "Business details saved" };
  });
}

/** Google Ads conversion tracking: the tag id and each conversion's label, as pasted from Google Ads. */
export async function saveGoogleAds(_prev: unknown, form: FormData) {
  return attempt(async () => {
    await assertUser(["admin"]);
    const id = parseAdsId(String(form.get("googleAdsId") ?? "").slice(0, 300));
    if (id === null) throw new UserError("The conversion ID looks like AW-123456789.");
    const labels: GoogleAdsLabels = {};
    for (const k of CONVERSION_KINDS) {
      const raw = String(form.get(k) ?? "").slice(0, 300);
      const label = parseAdsLabel(raw);
      if (label === null) throw new UserError("A conversion label is letters, numbers, - and _ (the part after the slash in AW-123456789/AbC-D_efG).");
      // Pasted as a whole "AW-…/label": it has to be this account's.
      const pastedId = parseAdsId(raw.includes("/") ? raw.slice(0, raw.lastIndexOf("/")) : "");
      if (label && pastedId && id && pastedId !== id) throw new UserError(`That label belongs to ${pastedId}, not ${id}.`);
      if (label) labels[k] = label;
    }
    if (!id && Object.keys(labels).length) throw new UserError("Enter the conversion ID as well (AW-123456789).");
    await (await getDb()).update(settings).set({ googleAdsId: id, googleAdsLabels: labels }).where(eq(settings.id, 1));
    // Every shop page carries the tag (or stops carrying it).
    revalidatePath("/", "layout");
    return { message: id ? "Google Ads tracking saved" : "Google Ads tracking turned off" };
  });
}

/** Sends a test email and reports exactly what Resend said, so email problems can be fixed from here. */
export async function sendTestEmail(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const me = await assertUser(["admin"]);
    const to = String(form.get("to") ?? "").trim() || me.email;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new UserError("Enter an email address to send the test to.");
    const { layout, senderAddress, sendEmailResult } = await import("@/lib/email");
    const result = await sendEmailResult({
      to,
      subject: "Foodpac test email",
      html: layout({ heading: "Email is working", body: `<p style="margin:0">This test was sent from Settings in the Foodpac back office. Password resets, order confirmations and invoices go out the same way.</p>` }),
      text: "Email is working. This test was sent from Settings in the Foodpac back office.",
    });
    if (!result.ok) throw new UserError(result.error);
    return { message: `Resend accepted it (from ${senderAddress()} to ${to}). It should arrive within a minute; check spam if not.` };
  });
}
