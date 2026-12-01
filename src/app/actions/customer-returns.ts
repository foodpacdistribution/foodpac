"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { attempt } from "@/lib/action";
import { assertUser, STAFF } from "@/lib/auth/dal";
import { adjustCredit } from "@/lib/credit";
import { CUSTOMER_RETURN_REASON, REFUND_METHOD } from "@/lib/customer-return-labels";
import { cancelCustomerReturn, completeCustomerReturn, createCustomerReturn, receiveCustomerReturn, receivedValue, returnFacts } from "@/lib/customer-returns";
import { getDb } from "@/lib/db";
import type { CustomerRefundMethod, CustomerReturnReason, CustomerReturnResolution, ReturnedCondition } from "@/lib/db/schema";
import { UserError } from "@/lib/planning";
import { answerReturnRequest, returnAnswered } from "@/lib/return-requests";
import { dollars, isUuid, text, wholeQty } from "@/lib/purchasing/common";
import { describeFilled } from "@/lib/stock-allocation";

function revalidate(...paths: string[]) {
  for (const p of ["/admin/customer-returns", "/admin/customer-credit", "/admin/customers", "/admin/sales", "/admin/inventory", "/portal/invoices", ...paths]) revalidatePath(p);
}

const id = (v: unknown) => {
  const s = String(v ?? "");
  if (!isUuid(s)) throw new UserError("Not found.");
  return s;
};

export type CustomerReturnPayload = { salesOrderId: string; reason: string; resolution: string; notes: string; lines: { salesOrderItemId: string; qty: string }[] };

export async function createReturnForCustomer(p: CustomerReturnPayload) {
  return attempt<{ id: string }>(async () => {
    const user = await assertUser(STAFF);
    if (!(p.reason in CUSTOMER_RETURN_REASON)) throw new UserError("Choose why it's coming back.");
    const r = await createCustomerReturn(await getDb(), user.id, {
      salesOrderId: id(p.salesOrderId),
      reason: p.reason as CustomerReturnReason,
      resolution: p.resolution as CustomerReturnResolution,
      notes: text(p.notes, 2000),
      lines: (p.lines ?? []).slice(0, 300).map((l) => ({ salesOrderItemId: id(l.salesOrderItemId), qty: wholeQty(l.qty, "Quantities", { allowZero: true }) })),
    });
    revalidate(`/admin/sales/${p.salesOrderId}`);
    return { message: `Return ${r.returnNumber} created`, data: { id: r.id } };
  });
}

/** `payNow`: the money goes back (or the credit on) in the same step, for what came back. */
export async function checkInCustomerReturn(returnId: string, lines: { id: string; receivedQty: string; condition: string }[], payNow = false) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    const { r, filled } = await receiveCustomerReturn(
      await getDb(),
      user.id,
      id(returnId),
      (lines ?? []).map((l) => ({ id: id(l.id), receivedQty: wholeQty(l.receivedQty, "Quantities received", { allowZero: true }), condition: l.condition as ReturnedCondition })),
    );
    revalidate(`/admin/customer-returns/${returnId}`, "/admin/products", "/");
    const extra = describeFilled(filled);
    if (payNow) {
      const db = await getDb();
      const [items, so] = await returnFacts(db, r.id);
      const done = await completeCustomerReturn(db, user.id, r.id, r.resolution === "refund" ? { method: so?.paymentMethod === "card" ? "card" : "bank_transfer", reference: null } : undefined, receivedValue(r, items));
      return { message: paidBack(done) };
    }
    return { message: extra ? `${r.returnNumber}: goods checked in. ${extra}` : `${r.returnNumber}: goods checked in` };
  });
}

export async function completeReturnForCustomer(returnId: string, refund?: { method: string; reference: string }, amount?: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (refund && !(refund.method in REFUND_METHOD)) throw new UserError("Choose how the money went back.");
    const r = await completeCustomerReturn(await getDb(), user.id, id(returnId), refund ? { method: refund.method as CustomerRefundMethod, reference: text(refund.reference, 100) } : undefined, amount === undefined ? undefined : dollars(amount, "Amount"));
    revalidate(`/admin/customer-returns/${returnId}`, `/admin/customers/${r.customerId}`);
    return { message: paidBack(r) };
  });
}

function paidBack(r: { returnNumber: string; resolution: string; sent: { ok: boolean } | null }) {
  if (r.sent && !r.sent.ok) return `${r.returnNumber}: the refund didn't go through. Send it again on the order.`;
  return r.sent ? `${r.returnNumber}: refund sent` : r.resolution === "refund" ? `${r.returnNumber}: refund recorded` : `${r.returnNumber}: store credit added to the customer's account`;
}

/** The office's answer to a return a customer asked for online. They're emailed. */
export async function answerReturn(returnId: string, yes: boolean, note: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    const said = text(note, 500);
    if (!yes && !said) throw new UserError("Say why, so the customer knows.");
    const r = await answerReturnRequest(await getDb(), id(returnId), yes, said);
    after(() => returnAnswered(r.id));
    revalidate(`/admin/customer-returns/${returnId}`, `/portal/orders/${r.salesOrderId}`);
    return { message: yes ? `${r.returnNumber}: the customer has been told to send it back` : `${r.returnNumber}: turned down, and the customer told why` };
  });
}

export async function cancelReturnForCustomer(returnId: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    const r = await cancelCustomerReturn(await getDb(), id(returnId));
    revalidate(`/admin/customer-returns/${returnId}`);
    return { message: `${r.returnNumber} cancelled` };
  });
}

/** Admins and sales staff: give credit (goodwill / promotion / to order with) or take back credit given in error. */
export async function adjustCustomerCredit(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const user = await assertUser(["admin", "sales"]);
    const kind = String(form.get("kind"));
    if (kind !== "manual_credit" && kind !== "promotion_credit" && kind !== "credit_reversal") throw new UserError("Choose what kind of change this is.");
    const customerId = id(form.get("customerId"));
    const t = await adjustCredit(await getDb(), user.id, customerId, kind, dollars(form.get("amount"), "Amount"), String(form.get("reason") ?? "").slice(0, 300));
    revalidate(`/admin/customers/${customerId}`);
    return { message: `${t.transactionNumber}: store credit now ${new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(t.balanceAfter)}` };
  });
}
