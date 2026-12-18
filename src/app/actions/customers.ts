"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { attempt } from "@/lib/action";
import { assertUser, PIPELINE, STAFF } from "@/lib/auth/dal";
import { loginId } from "@/lib/auth/login-id";
import { clearAttempts } from "@/lib/auth/throttle";
import { type BulkLoginResult, createCustomerLogins, emailOwner, nameTwin, removeShopLogins, sameContactEmail, setCustomerLogin } from "@/lib/customer-account";
import { assertCodeFree, codeOwner, codeTaken } from "@/lib/customer-code";
import { cleanCode, type CustomerImportRow, MAX_CUSTOMER_ROWS } from "@/lib/customer-import";
import { applyCustomerImport, type CustomerImportResult, linkOrdersToCustomer, removeCustomer } from "@/lib/customers";
import { locateCustomersLater } from "@/lib/customer-locations";
import { holdCustomer, holdWithOtherShops, releaseCustomer } from "@/lib/holds";
import { type DB, getDb } from "@/lib/db";
import { accountApproved, accountOpened, customerCodeChanged, loginWelcomes } from "@/lib/notify";
import { emailEnabled } from "@/lib/email";
import { customers, type PaymentTerms } from "@/lib/db/schema";
import { parseDollars } from "@/lib/money";
import { isSalesStage } from "@/lib/sales-stage";
import { FieldError, UserError } from "@/lib/planning";

/** What only the office sets: the account code and switching a customer off. Sales staff open accounts, so terms, credit limit and approval are theirs too. */
const OFFICE_ONLY = ["code", "active"] as const;

export async function saveCustomer(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const me = await assertUser(PIPELINE);
    // Sales staff add and edit customers, terms, credit and logins included; code and active stay with the office.
    const sales = me.role === "sales";
    const db = await getDb();
    const get = (k: string) => String(form.get(k) ?? "").trim();
    const id = get("id") || null;
    const name = get("name");
    if (!name) throw new UserError("Business name is required.");
    // Blank: a new customer gets the next C-number; an existing one keeps its code.
    let code: string | undefined;
    try {
      code = get("code") && !sales ? cleanCode(get("code")) : undefined;
    } catch (e) {
      throw new UserError(`${(e as Error).message}.`);
    }
    if (code) await assertCodeFree(db, code, id);
    const all = {
      ...(code ? { code } : {}),
      name,
      phone: get("phone") || null,
      email: get("email").toLowerCase() || null,
      address: get("address") || null,
      abn: get("abn") || null,
      active: form.get("active") === "on",
      approved: form.get("approved") === "on",
      paymentTerms: (["prepay", "net7", "net14", "net30"].includes(get("paymentTerms")) ? get("paymentTerms") : "prepay") as PaymentTerms,
      creditLimitCents: get("creditLimit") ? parseDollars(get("creditLimit")) : null,
      // Only from a form that shows the box, so other forms leave it as it is.
      ...(form.get("mustPayFirstSet") ? { mustPayFirst: form.get("mustPayFirst") === "on" } : {}),
      // Only from a form that shows the day picker, so other forms leave the days as they are.
      ...(form.get("deliveryDaysSet")
        ? { deliveryDays: [...new Set(form.getAll("deliveryDays").map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort() }
        : {}),
    };
    // From sales staff the office's fields are ignored, whatever the form sent.
    const values = sales ? Object.fromEntries(Object.entries(all).filter(([k]) => !(OFFICE_ONLY as readonly string[]).includes(k))) as Omit<typeof all, (typeof OFFICE_ONLY)[number]> : all;
    const stage = get("salesStage");
    if (get("creditLimit") && all.creditLimitCents === null) throw new UserError("Credit limit must be an amount, e.g. 5000.");

    const loginEmail = get("loginEmail").toLowerCase();
    const loginName = get("loginName") || name;
    // Added to its owner's login: that password stays, whatever was typed.
    const attach = form.get("attach") === "on";
    const password = attach ? "" : get("password");
    if (password && password.length < 8) throw new UserError("Password must be at least 8 characters.");
    // A login is kept by its email; a password on its own would be lost without a word.
    if (password && !loginEmail) throw new FieldError("Enter the login email too: the password can't be saved without it.", "loginEmail");

    const [before] = id ? await db.select({ name: customers.name, code: customers.code, approved: customers.approved, stage: customers.salesStage, rep: customers.salesRepId }).from(customers).where(eq(customers.id, id)).limit(1) : [];
    // Orders are matched to customers by name. (Ones that already share a name can still be edited.)
    const twin = before?.name === name ? null : await nameTwin(db, name, id);
    if (twin) throw new FieldError(`There's already a customer called “${twin.name}” (${twin.code}). Orders are linked by name, so give this one its own: add the suburb, for example.`, "name");
    // The office form can move the sales stage too; the date only changes when the stage does.
    const stageFields = isSalesStage(stage) && stage !== before?.stage ? { salesStage: stage, salesStageAt: new Date(), ...(stage !== "not_now" ? { notNowReason: null } : {}) } : {};
    // As on the pipeline: a salesperson who moves an unassigned customer along takes it on.
    const repFields = sales && "salesStage" in stageFields && !before?.rep ? { salesRepId: me.id } : {};
    let loginCreated = false;
    const customerId = await db.transaction(async (tx) => {
      let customerId = id;
      if (id) await tx.update(customers).set({ ...values, ...stageFields, ...repFields }).where(eq(customers.id, id));
      // A customer a salesperson adds is theirs to look after.
      else customerId = (await tx.insert(customers).values({ ...values, ...stageFields, ...(sales ? { salesRepId: me.id } : {}) }).returning({ id: customers.id }))[0].id;

      if (loginEmail) {
        const r = await setCustomerLogin(tx as unknown as DB, customerId!, { email: loginEmail, name: loginName, password, attach, scope: get("loginScope") === "all" ? "all" : get("loginScope") === "own" ? "own" : undefined });
        // Added to the owner's login is as new to this shop as a login of its own.
        loginCreated = r.created || r.attached;
      }
      return customerId!;
    }).catch((err) => codeTaken(err, code));

    await linkOrdersToCustomer(db, { id: customerId, name, phone: values.phone });
    const [saved] = await db.select({ code: customers.code, approved: customers.approved, email: customers.email }).from(customers).where(eq(customers.id, customerId)).limit(1);
    // Wrong tries before the code or password was set don't keep them locked out.
    if (password || (before && saved.code !== before.code)) {
      const ids = [loginId(saved.code), ...(loginEmail ? [loginEmail] : [])];
      await clearAttempts(db, ids.flatMap((i) => [`email:${i}`, `reset:${i}`]));
    }
    // Registration promises an email once the account can order.
    if (before && !before.approved && saved.approved) after(() => accountApproved(customerId));
    // A new customer, or one given its first login: their customer code and how to sign in.
    else if (loginCreated || (!id && saved.email)) after(() => accountOpened(customerId, { pending: !saved.approved }));
    // Sign-in with the old code stops working, so they're told (unless the office would rather not).
    else if (before && saved.code !== before.code && form.get("emailCode") === "on") after(() => customerCodeChanged(customerId, before.code, { newPassword: !!password }));
    locateCustomersLater();
    revalidatePath("/admin/customers");
    revalidatePath("/admin/pipeline");
    return { message: id ? "Customer updated" : `Customer added: ${saved.code}` };
  });
}

function revalidateHold(id: string) {
  for (const p of ["/admin", "/admin/customers", `/admin/customers/${id}`, "/admin/sales", "/admin/shipments", "/admin/carts"]) revalidatePath(p);
  // What the customer sees: the notice, and Checkout.
  revalidatePath("/", "layout");
}

/** The office locks a customer's account: no new orders, nothing shipped, until it's unlocked. */
export async function lockCustomer(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const me = await assertUser(STAFF);
    const id = String(form.get("id") ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new UserError("Customer not found.");
    const reason = String(form.get("reason") ?? "").trim().slice(0, 300) || null;
    const db = await getDb();
    const r = form.get("otherShops") === "on" ? await holdWithOtherShops(db, id, reason, me.id) : { ...(await holdCustomer(db, id, reason, me.id)), others: 0 };
    revalidateHold(id);
    const who = r.others ? `${r.name} and ${r.others} more of their shops` : r.name;
    return { message: r.out ? `${who} locked. ${r.out} of their deliveries already with a driver: call the driver if they shouldn't go.` : `${who} locked: no new orders, nothing shipped` };
  });
}

export async function unlockCustomer(id: string) {
  return attempt(async () => {
    await assertUser(STAFF);
    if (!/^[0-9a-f-]{36}$/i.test(String(id))) throw new UserError("Customer not found.");
    const c = await releaseCustomer(await getDb(), id);
    revalidateHold(id);
    return { message: `${c.name} unlocked` };
  });
}

/** While a code is being typed on the customer form: the other customer who already has it, if any. */
export async function checkCustomerCode(code: string, customerId: string | null) {
  return attempt<{ code: string; name: string } | null>(async () => {
    await assertUser(STAFF);
    let clean: string;
    try {
      clean = cleanCode(String(code ?? ""));
    } catch (e) {
      throw new UserError(`${(e as Error).message}.`);
    }
    if (!clean) return { data: null };
    const owner = await codeOwner(await getDb(), clean, customerId);
    return { data: owner && { code: owner.code, name: owner.name } };
  });
}

/**
 * While an email is being typed: whose login it already is (an owner and their shops, or staff), if
 * not this customer's, and the other customers with it as their contact email.
 */
export async function checkEmail(email: string, customerId: string | null) {
  return attempt<{ owner: Awaited<ReturnType<typeof emailOwner>>; contactOf: { code: string; name: string }[] }>(async () => {
    await assertUser(PIPELINE);
    const db = await getDb();
    const [owner, contactOf] = await Promise.all([emailOwner(db, String(email ?? ""), customerId), sameContactEmail(db, String(email ?? ""), customerId)]);
    return { data: { owner, contactOf } };
  });
}

/** While a business name is being typed: another customer with the same one, if any. */
export async function checkCustomerName(name: string, customerId: string | null) {
  return attempt<{ code: string; name: string } | null>(async () => {
    await assertUser(PIPELINE);
    return { data: String(name ?? "").trim() ? await nameTwin(await getDb(), String(name), customerId) : null };
  });
}

/** Takes a login off this customer. An owner's login that opens other shops too keeps those. */
export async function removeCustomerLogin(customerId: string, email: string) {
  return attempt(async () => {
    await assertUser(PIPELINE);
    const db = await getDb();
    await db.transaction((tx) => removeShopLogins(tx as unknown as DB, customerId, email));
    revalidatePath("/admin/customers");
    return { message: "Portal login removed" };
  });
}

/** Portal logins for every customer with an email and none yet, all with one starting password. Without `apply`, only shows who would get one. */
export async function createAllCustomerLogins(password: string, apply: boolean, emailThem = false) {
  return attempt<BulkLoginResult & { emailOn: boolean }>(async () => {
    await assertUser(STAFF);
    const db = await getDb();
    const r = await createCustomerLogins(db, { password: String(password ?? ""), apply: !!apply });
    const emailOn = emailEnabled();
    if (apply) {
      revalidatePath("/admin/customers");
      // Each customer hears where to sign in and with what; after the response, as hundreds can take a while.
      if (emailThem && emailOn && r.logins.length) {
        const pw = String(password);
        after(() => loginWelcomes(r.logins, pw));
      }
      return { message: emailThem && emailOn && r.logins.length ? `Portal logins created for ${r.created} customers, emailing them now` : `Portal logins created for ${r.created} customers`, data: { ...r, emailOn } };
    }
    return { data: { ...r, emailOn } };
  });
}

/** Admin only. Their login, addresses, cart and price list go too; delivery orders stay but are unlinked. */
export async function deleteCustomer(id: string) {
  return attempt(async () => {
    const user = await assertUser(STAFF);
    if (user.role !== "admin") throw new UserError("Only an admin can delete customers.");
    const c = await removeCustomer(await getDb(), id);
    revalidatePath("/admin/customers");
    revalidatePath("/admin/pipeline");
    return { message: c.quotes ? `${c.name} deleted, with ${c.quotes} quote${c.quotes === 1 ? "" : "s"}` : `${c.name} deleted` };
  });
}

export type { CustomerImportResult };

/**
 * Adds and updates customers from a spreadsheet (see applyCustomerImport). Nothing is saved if
 * any row has a problem.
 */
export async function importCustomers(rows: CustomerImportRow[], stage?: string) {
  return attempt<CustomerImportResult>(async () => {
    await assertUser(STAFF);
    if (!Array.isArray(rows) || !rows.length) throw new UserError("The file has no rows.");
    if (rows.length > MAX_CUSTOMER_ROWS) throw new UserError(`Import at most ${MAX_CUSTOMER_ROWS} customers at a time.`);
    if (stage && !isSalesStage(stage)) throw new UserError("Unknown sales stage.");
    const db = await getDb();
    const { result, created } = await applyCustomerImport(db, rows, { stage: stage && isSalesStage(stage) ? stage : undefined });
    if (result.errors.length) return { data: result };
    // Delivery orders already in the system find their customer by name or phone.
    after(async () => {
      const db = await getDb();
      for (const c of created) await linkOrdersToCustomer(db, c);
    });
    // New and changed addresses go on the customer map (a big import finishes when the map is opened).
    locateCustomersLater(240_000);
    revalidatePath("/admin/customers");
    revalidatePath("/admin/pipeline");
    return { data: result };
  });
}
