"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action";
import { assertUser, STAFF } from "@/lib/auth/dal";
import { getDb } from "@/lib/db";
import { settings } from "@/lib/db/schema";
import { getSettings, UserError } from "@/lib/planning";
import { todayIn } from "@/lib/time";
import { exportToXero, markInXero, undoXeroBatch, xeroBatchCsv, xeroFixed } from "@/lib/xero";

const UUID = /^[0-9a-f-]{36}$/i;
const clean = (ids: string[]) => (Array.isArray(ids) ? ids : []).map(String).filter((x) => UUID.test(x)).slice(0, 5000);

async function staff() {
  await assertUser(STAFF);
  const db = await getDb();
  return { db, s: await getSettings(db) };
}

function batchTime(at: string) {
  const d = new Date(String(at));
  if (Number.isNaN(d.getTime())) throw new UserError("Export not found.");
  return d;
}

/** The export file for these invoices, which are marked as exported. */
export async function exportXero(ids: string[]) {
  return attempt<{ csv: string; filename: string }>(async () => {
    const { db, s } = await staff();
    const r = await exportToXero(db, clean(ids), s.xeroAccount, s.timezone);
    revalidatePath("/admin/xero");
    return { message: `${r.count} invoice${r.count === 1 ? "" : "s"} exported`, data: { csv: r.csv, filename: `xero-invoices-${todayIn(s.timezone)}.csv` } };
  });
}

/** An earlier export's file again. */
export async function downloadXeroBatch(at: string) {
  return attempt<{ csv: string; filename: string }>(async () => {
    const { db, s } = await staff();
    const when = batchTime(at);
    const r = await xeroBatchCsv(db, when, s.xeroAccount, s.timezone);
    return { data: { csv: r.csv, filename: `xero-invoices-${todayIn(s.timezone, when)}.csv` } };
  });
}

export async function undoXero(at: string) {
  return attempt<undefined>(async () => {
    const { db } = await staff();
    const n = await undoXeroBatch(db, batchTime(at));
    revalidatePath("/admin/xero");
    return { message: `${n} invoice${n === 1 ? "" : "s"} put back` };
  });
}

/** Already in Xero (entered by hand): no file, just off the waiting list. */
export async function markXero(ids: string[]) {
  return attempt<undefined>(async () => {
    const { db } = await staff();
    const n = await markInXero(db, clean(ids));
    revalidatePath("/admin/xero");
    return { message: `${n} invoice${n === 1 ? "" : "s"} marked as already in Xero` };
  });
}

export async function fixedInXero(id: string) {
  return attempt<undefined>(async () => {
    const { db } = await staff();
    if (!UUID.test(String(id))) throw new UserError("Order not found.");
    await xeroFixed(db, id);
    revalidatePath("/admin/xero");
    return { message: "Done" };
  });
}

export async function saveXeroAccount(account: string) {
  return attempt<undefined>(async () => {
    const { db } = await staff();
    const code = String(account ?? "").trim();
    if (!/^[A-Za-z0-9.-]{1,10}$/.test(code)) throw new UserError("Enter the account code from Xero, e.g. 200.");
    await db.update(settings).set({ xeroAccount: code }).where(eq(settings.id, 1));
    revalidatePath("/admin/xero");
    return { message: "Account code saved" };
  });
}
