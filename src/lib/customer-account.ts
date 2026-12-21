import "server-only";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { hashPassword, verifyPassword } from "./auth/password";
import { postCredit } from "./credit";
import { checkOffer } from "./first-order-offer";
import type { DB } from "./db";
import { customerLogins, customers, type PaymentTerms, type Role, users, userShops } from "./db/schema";
import { FieldError, UserError } from "./planning";

// Opening a trade account: what a salesperson does once a store signs. One step takes the
// business, its portal login, how it pays and any credit to start with, and leaves it ready to order.

export const PAYMENT_TERMS: readonly PaymentTerms[] = ["prepay", "net7", "net14", "net30"];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Another customer with this name (whatever its case and spacing), or null. */
export async function nameTwin(db: DB, name: string, exceptId?: string | null) {
  const [twin] = await db
    .select({ code: customers.code, name: customers.name })
    .from(customers)
    .where(and(sql`lower(regexp_replace(trim(${customers.name}), '\\s+', ' ', 'g')) = ${name.trim().replace(/\s+/g, " ").toLowerCase()}`, ...(exceptId ? [ne(customers.id, exceptId)] : [])))
    .limit(1);
  return twin ?? null;
}

/** Orders are matched to customers by name, so two customers with one name would muddle them. */
export async function assertNameFree(db: DB, name: string, exceptId?: string | null) {
  const twin = await nameTwin(db, name, exceptId);
  if (twin) throw new UserError(`There's already a customer called “${twin.name}”. Search for it and update that one instead.`);
}

/**
 * Whether this is a starting password many customers were given at once. Logins made together share
 * a password and a creation time, so a few from each batch are enough to tell.
 */
async function isStartingPassword(tx: DB, password: string) {
  const rows = await tx
    .select({ hash: users.passwordHash, at: users.createdAt })
    .from(users)
    .where(and(eq(users.mustChangePassword, true), eq(users.role, "customer")));
  const perBatch = new Map<number, number>();
  const sample = rows.filter((r) => {
    const n = (perBatch.get(r.at.getTime()) ?? 0) + 1;
    perBatch.set(r.at.getTime(), n);
    return n <= 3;
  });
  for (let i = 0; i < sample.length; i += 8) {
    if ((await Promise.all(sample.slice(i, i + 8).map((r) => verifyPassword(password, r.hash)))).some(Boolean)) return true;
  }
  return false;
}

async function assertOwnPassword(tx: DB, password: string | null | undefined) {
  if (password && (await isStartingPassword(tx, password))) {
    throw new FieldError("That's the starting password other customers were given. Choose a different one for this customer, so nobody else can sign in with their code.", "password");
  }
}

/** The shops a login opens, by name. */
export async function shopsOf(db: DB, userId: string) {
  return db
    .select({ id: customers.id, code: customers.code, name: customers.name })
    .from(customerLogins)
    .innerJoin(customers, eq(customers.id, customerLogins.customerId))
    .where(eq(customerLogins.userId, userId))
    .orderBy(asc(customers.name), asc(customers.code));
}

/** A shop's login (its own before one it shares with the owner's other shops, oldest first), or undefined. */
export async function loginOf(db: DB, customerId: string) {
  const [row] = await db
    .select({ user: users })
    .from(customerLogins)
    .innerJoin(users, eq(users.id, customerLogins.userId))
    .where(eq(customerLogins.customerId, customerId))
    .orderBy(desc(customerLogins.home), asc(users.createdAt))
    .limit(1);
  return row?.user;
}

export type ShopLogin = {
  email: string;
  name: string;
  startingPassword: boolean;
  /** The same owner's other shops, on the same login. */
  otherShops: { id: string; code: string; name: string }[];
  /** More logins for this shop (a manager's beside the owner's). */
  alsoLogins: { email: string; name: string }[];
};

/** Every shop's login (as loginOf picks it), with the other shops it opens, for the office's lists. */
export async function loginsByShop(db: DB): Promise<Map<string, ShopLogin>> {
  const rows = await db
    .select({ userId: users.id, email: users.email, name: users.name, startingPassword: users.mustChangePassword, id: customers.id, code: customers.code, shop: customers.name })
    .from(customerLogins)
    .innerJoin(users, eq(users.id, customerLogins.userId))
    .innerJoin(customers, eq(customers.id, customerLogins.customerId))
    .orderBy(desc(customerLogins.home), asc(users.createdAt), asc(customers.name));
  const shops = new Map<string, { id: string; code: string; name: string }[]>();
  for (const r of rows) shops.set(r.userId, [...(shops.get(r.userId) ?? []), { id: r.id, code: r.code, name: r.shop }]);
  const out = new Map<string, ShopLogin>();
  for (const r of rows) {
    const first = out.get(r.id);
    if (first) first.alsoLogins.push({ email: r.email, name: r.name });
    else out.set(r.id, { email: r.email, name: r.name, startingPassword: r.startingPassword, otherShops: shops.get(r.userId)!.filter((x) => x.id !== r.id), alsoLogins: [] });
  }
  return out;
}

/** Who already signs in with this email, other than this customer's own login: an owner (with their shops) or someone else (staff). */
export async function emailOwner(db: DB, email: string, customerId: string | null) {
  const [u] = await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);
  if (!u) return null;
  if (u.role !== "customer") return { kind: "staff" as const };
  const shops = await shopsOf(db, u.id);
  if (customerId && shops.some((s) => s.id === customerId)) return null;
  return { kind: "customer" as const, id: u.id, name: u.name, shops };
}

/** Other customers with this contact email (the owner's other shops, or the same one added twice). */
export async function sameContactEmail(db: DB, email: string, customerId: string | null) {
  return db
    .select({ code: customers.code, name: customers.name })
    .from(customers)
    .where(and(sql`lower(trim(${customers.email})) = ${email.trim().toLowerCase()}`, ...(customerId ? [ne(customers.id, customerId)] : [])))
    .orderBy(asc(customers.name), asc(customers.code))
    .limit(6);
}

/**
 * Takes a shop's logins away (or only the one with this email). A login that opens other shops too keeps them (and stays); one that
 * only opened this shop is deleted.
 */
export async function removeShopLogins(tx: DB, customerId: string, email?: string) {
  const logins = await tx
    .select({ userId: customerLogins.userId, home: customerLogins.home })
    .from(customerLogins)
    .innerJoin(users, eq(users.id, customerLogins.userId))
    .where(and(eq(customerLogins.customerId, customerId), ...(email ? [eq(users.email, email)] : [])));
  for (const l of logins) {
    const others = (await shopsOf(tx, l.userId)).filter((s) => s.id !== customerId);
    if (!others.length) {
      await tx.delete(users).where(eq(users.id, l.userId));
      continue;
    }
    // Its own shop goes: one of the others takes that place.
    if (l.home) await tx.update(users).set({ customerId: others[0].id }).where(eq(users.id, l.userId));
    await tx.delete(userShops).where(and(eq(userShops.userId, l.userId), inArray(userShops.customerId, l.home ? [customerId, others[0].id] : [customerId])));
  }
}

/**
 * Gives a customer its portal login, or changes the one it has. A new login needs a password;
 * an existing one keeps its password unless a new one is given. A password set here is this
 * customer's own, so their customer code signs them in with it straight away (see findLogin), which
 * is why the shared starting password isn't accepted.
 *
 * An email that's already an owner's login: with `attach`, this shop is added to that login (same
 * password, whatever was typed), so they order for both from one account. A login that opens several
 * shops changes its email for all of them (`scope` "all"), or this shop gets a login of its own beside
 * it, for a manager say ("own"); which one has to be said.
 */
export async function setCustomerLogin(tx: DB, customerId: string, l: { email: string; name: string; password?: string | null; attach?: boolean; scope?: "all" | "own" }): Promise<{ created: boolean; attached: boolean }> {
  const email = l.email.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new UserError("The login email doesn't look right.");
  if (l.password && l.password.length < 8) throw new UserError("Password must be at least 8 characters.");
  const login = await loginOf(tx, customerId);
  const owner = login?.email === email ? null : await emailOwner(tx, email, customerId);
  if (owner?.kind === "staff") throw new FieldError("That email is already used by another login.", "loginEmail");
  if (owner) {
    const theirs = owner.shops.map((s) => `${s.name} (${s.code})`).join(", ");
    if (login) throw new FieldError(`That email is already the login for ${theirs}. To add this shop to it, remove this shop's own login first.`, "loginEmail");
    if (!l.attach) throw new FieldError(`That email is already the login for ${theirs}. Same owner? Tick “Same owner” to add this shop to it.`, "loginEmail");
    await tx.insert(userShops).values({ userId: owner.id, customerId }).onConflictDoNothing();
    return { created: false, attached: true };
  }
  const shared = login && login.email !== email ? (await shopsOf(tx, login.id)).length : 0;
  if (shared > 1 && l.scope === "own") {
    await assertOwnPassword(tx, l.password);
    if (!l.password) throw new FieldError("Set a password to create the customer's portal login.", "password");
    await tx.insert(users).values({ email, name: l.name, role: "customer", customerId, passwordHash: await hashPassword(l.password) });
    return { created: true, attached: false };
  }
  if (shared > 1 && l.scope !== "all") throw new FieldError(`This login opens ${shared} shops. Choose whether the new email is for this shop only or for all of them.`, "loginEmail");
  // Another login this customer has uses that email.
  const [taken] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, email), ...(login ? [ne(users.id, login.id)] : [])))
    .limit(1);
  if (taken) throw new FieldError("That email is already used by another login.", "loginEmail");
  await assertOwnPassword(tx, l.password);
  if (login) {
    await tx
      .update(users)
      .set({ email, name: l.name, ...(l.password ? { passwordHash: await hashPassword(l.password), mustChangePassword: false } : {}) })
      .where(eq(users.id, login.id));
    return { created: false, attached: false };
  }
  if (!l.password) throw new UserError("Set a password to create the customer's portal login.");
  await tx.insert(users).values({ email, name: l.name, role: "customer", customerId, passwordHash: await hashPassword(l.password) });
  return { created: true, attached: false };
}

export type OpenAccountInput = {
  /** A customer already on the pipeline; blank adds a new one. */
  id?: string | null;
  name: string;
  abn?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  /** Their portal login. Leave out to keep the one they have, or to open the account without one. */
  login?: { email: string; name: string; password?: string | null; attach?: boolean } | null;
  paymentTerms: PaymentTerms;
  /** Max unpaid invoice balance; null = no limit. Ignored for pay-up-front accounts. */
  creditLimitCents: number | null;
  /** No invoice payment: orders wait until paid. Leave out to keep what they have. */
  mustPayFirst?: boolean;
  /** Store credit to start them off with, in cents (0 for none). */
  startingCreditCents: number;
  creditReason?: string | null;
  /** "$off off a first order of $min or more", in cents; off null or 0 for no offer. */
  firstOrderOffer?: { minCents: number | null; offCents: number | null } | null;
};

/**
 * Opens (or finishes opening) a customer's trade account in one transaction: details, won,
 * approved and active, terms and credit limit, the portal login and any starting store credit.
 * A salesperson who opens it looks after it from then on, unless someone already does.
 */
export async function openAccount(db: DB, by: { id: string; role: Role }, input: OpenAccountInput) {
  const name = input.name.trim();
  if (!name) throw new UserError("Business name is required.");
  const email = input.email?.trim().toLowerCase() || null;
  if (email && !EMAIL.test(email)) throw new UserError("That email doesn't look right.");
  if (!PAYMENT_TERMS.includes(input.paymentTerms)) throw new UserError("Choose payment terms.");
  const limit = input.paymentTerms === "prepay" ? null : input.creditLimitCents;
  if (limit !== null && (!Number.isInteger(limit) || limit < 0)) throw new UserError("Credit limit must be an amount, e.g. 5000.");
  if (!Number.isInteger(input.startingCreditCents) || input.startingCreditCents < 0) throw new UserError("Store credit must be an amount, e.g. 200.");
  if (input.startingCreditCents > 1_000_000) throw new UserError("That's a lot of store credit. Give at most $10,000 here; the office can add more.");
  const offer = checkOffer(input.firstOrderOffer?.minCents ?? null, input.firstOrderOffer?.offCents ?? null);
  await assertNameFree(db, name, input.id);

  return db.transaction(async (t) => {
    const tx = t as unknown as DB;
    const details = {
      name,
      abn: input.abn?.trim() || null,
      phone: input.phone?.trim() || null,
      email,
      address: input.address?.trim() || null,
      approved: true,
      active: true,
      paymentTerms: input.paymentTerms,
      creditLimitCents: limit,
      ...(input.mustPayFirst !== undefined ? { mustPayFirst: input.mustPayFirst } : {}),
      firstOrderMinCents: offer?.minCents ?? null,
      firstOrderOffCents: offer?.offCents ?? null,
    };
    let customerId = input.id ?? null;
    if (customerId) {
      const [before] = await tx.select({ stage: customers.salesStage, rep: customers.salesRepId }).from(customers).where(eq(customers.id, customerId)).for("update");
      if (!before) throw new UserError("Customer not found.");
      await tx
        .update(customers)
        .set({
          ...details,
          ...(before.stage !== "won" ? { salesStage: "won" as const, salesStageAt: new Date() } : {}),
          ...(by.role === "sales" && !before.rep ? { salesRepId: by.id } : {}),
        })
        .where(eq(customers.id, customerId));
    } else {
      [{ id: customerId }] = await tx
        .insert(customers)
        .values({ ...details, salesStage: "won", salesRepId: by.role === "sales" ? by.id : null })
        .returning({ id: customers.id });
    }

    const login = input.login?.email.trim() ? await setCustomerLogin(tx, customerId, { ...input.login, name: input.login.name.trim() || name }) : null;

    const credit = input.startingCreditCents
      ? await postCredit(tx, {
          customerId,
          type: "promotion_credit",
          amount: input.startingCreditCents / 100,
          sourceType: "manual",
          description: input.creditReason?.trim().slice(0, 300) || "Starting credit for a new account",
          by: by.id,
        })
      : null;
    const [{ code }] = await tx.select({ code: customers.code }).from(customers).where(eq(customers.id, customerId)).limit(1);
    // Whether that code signs them in now: they have a login, with a password of their own (see findLogin).
    const [own] = await tx
      .select({ id: users.id })
      .from(customerLogins)
      .innerJoin(users, eq(users.id, customerLogins.userId))
      .where(and(eq(customerLogins.customerId, customerId), eq(users.mustChangePassword, false)))
      .limit(1);
    return { customerId, code, codeSignIn: !!own, name, phone: details.phone, loginCreated: !!login?.created, loginAttached: !!login?.attached, creditBalance: credit?.balanceAfter ?? null, offer };
  });
}

const EMAIL_IN_TEXT = /[^\s@,;:<>()"']+@[^\s@,;:<>()"']+\.[^\s@,;:<>()"']+/;

export type BulkLoginSkip = { id: string; code: string; name: string; email: string | null; reason: "no-email" | "email-used" | "email-shared" };
export type BulkLoginResult = {
  create: { id: string; code: string; name: string; email: string }[];
  skipped: BulkLoginSkip[];
  created: number;
  /** The logins actually made (someone given one meanwhile keeps theirs), for the welcome emails. */
  logins: { name: string; email: string; code: string }[];
};

/**
 * Portal logins for every active customer that has an email and no login yet, all with one
 * starting password (each changes it on their profile page). The customer's email is the login;
 * where a field holds several, the first is used. An email that's already someone's login, or that
 * several customers share, is left for the office to sort out by hand. Without `apply` nothing is saved.
 */
export async function createCustomerLogins(db: DB, opts: { password: string; apply: boolean }): Promise<BulkLoginResult> {
  if (opts.apply && opts.password.length < 8) throw new UserError("Password must be at least 8 characters.");
  const [rows, existing] = await Promise.all([
    db.select({ id: customers.id, code: customers.code, name: customers.name, email: customers.email }).from(customers).where(eq(customers.active, true)).orderBy(customers.name),
    db.select({ email: users.email }).from(users),
  ]);
  const hasLogin = new Set((await db.select({ id: customerLogins.customerId }).from(customerLogins)).map((l) => l.id));
  const used = new Set(existing.map((l) => l.email.trim().toLowerCase()));
  const wanting = rows.filter((c) => !hasLogin.has(c.id)).map((c) => ({ ...c, login: c.email?.match(EMAIL_IN_TEXT)?.[0].toLowerCase() ?? null }));
  const shared = new Map<string, number>();
  for (const c of wanting) if (c.login) shared.set(c.login, (shared.get(c.login) ?? 0) + 1);

  const create: BulkLoginResult["create"] = [];
  const skipped: BulkLoginSkip[] = [];
  for (const c of wanting) {
    const base = { id: c.id, code: c.code, name: c.name, email: c.email };
    if (!c.login || !EMAIL.test(c.login)) skipped.push({ ...base, reason: "no-email" });
    else if (used.has(c.login)) skipped.push({ ...base, reason: "email-used" });
    else if (shared.get(c.login)! > 1) skipped.push({ ...base, reason: "email-shared" });
    else create.push({ id: c.id, code: c.code, name: c.name, email: c.login });
  }

  let created = 0;
  const logins: BulkLoginResult["logins"] = [];
  const codeOf = new Map(create.map((c) => [c.id, c.code]));
  if (opts.apply && create.length) {
    // Hashed a few at a time: scrypt is slow on purpose.
    const values: (typeof users.$inferInsert)[] = [];
    for (let i = 0; i < create.length; i += 16) {
      const chunk = create.slice(i, i + 16);
      const hashes = await Promise.all(chunk.map(() => hashPassword(opts.password)));
      chunk.forEach((c, j) => values.push({ email: c.email, name: c.name, role: "customer", customerId: c.id, passwordHash: hashes[j], mustChangePassword: true }));
    }
    await db.transaction(async (tx) => {
      for (let i = 0; i < values.length; i += 200) {
        // Someone given a login (or signing up) meanwhile keeps theirs.
        const r = await tx.insert(users).values(values.slice(i, i + 200)).onConflictDoNothing().returning({ name: users.name, email: users.email, customerId: users.customerId });
        created += r.length;
        logins.push(...r.map((l) => ({ name: l.name, email: l.email, code: codeOf.get(l.customerId ?? "") ?? "" })));
      }
    });
  }
  return { create, skipped, created, logins };
}
