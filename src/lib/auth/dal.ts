import "server-only";
import { eq, getTableColumns, is, SQL, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getDb } from "../db";
import { customerLogins, customers, type Role, users } from "../db/schema";
import { passwordStamp, sessionMatchesPassword } from "./password";
import { ACTING_COOKIE } from "../shop-cookie";
import { rolesOf } from "./roles";
import { CHOOSE_SHOP, homeFor, SESSION_COOKIE, sessionCookieOptions, signSession, verifySession } from "./session";

export type Shop = { id: string; code: string; name: string };

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  /** The role in use right now: their own, or another job they do that they switched to. */
  role: Role;
  /** Every role this login may use, the one they start in first. */
  roles: Role[];
  driverId: string | null;
  /** The shop they're ordering for now; null for staff, and while an owner of several hasn't chosen. */
  customerId: string | null;
  /** Every shop this login opens (customers only), by name. */
  shops: Shop[];
  /** Has several shops and must choose one before doing anything else. */
  mustChooseShop: boolean;
  /** Office staff: the customer whose account they've opened in the shop. The cart, list and My account pages are that customer's. */
  actingFor: Shop | null;
  /** The login was switched to a role that has since been taken away. */
  staleRole: boolean;
  /** Still on the starting password the office gave them. */
  mustChangePassword: boolean;
};


/** Verifies the cookie and re-reads the user, so deleted users / role changes / new passwords take effect immediately. */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await verifySession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return null;
  const db = await getDb();
  // One read: the login and, for customers, the shops it opens. ("users"."id" in full: drizzle writes
  // a column here as plain "id", which inside the subquery would be the shop's.)
  const [row] = await db
    .select({
      u: users,
      shops: sql<Shop[]>`coalesce((select json_agg(json_build_object('id', c.id, 'code', c.code, 'name', c.name) order by c.name, c.code) from customer_logins l join customers c on c.id = l.customer_id where l.user_id = "users"."id"), '[]'::json)`,
    })
    .from(users)
    .where(eq(users.id, session.sub))
    .limit(1);
  const u = row?.u;
  if (!u || !sessionMatchesPassword(session.stamp, u.passwordHash)) return null;
  const roles = rolesOf(u);
  // The role the login was switched to, as long as this person still has it.
  const role = roles.includes(session.role) ? session.role : u.role;
  // Only the office, and only while the customer exists: otherwise they're simply themselves.
  const [actingFor = null] = session.as && STAFF.includes(role) ? await db.select({ id: customers.id, code: customers.code, name: customers.name }).from(customers).where(eq(customers.id, session.as)).limit(1) : [];
  return { id: u.id, name: u.name, email: u.email, role, roles, driverId: u.driverId, actingFor, ...currentShop(role === "customer" ? row.shops : [], session), staleRole: role !== session.role, mustChangePassword: u.mustChangePassword };
});

/** The shop a session is for, out of those its login opens now. One shop is never asked about; a shop taken off the login isn't followed. */
function currentShop(shops: Shop[], session: { shop?: string | null; pick?: boolean }): Pick<CurrentUser, "customerId" | "shops" | "mustChooseShop"> {
  if (shops.length <= 1) return { shops, customerId: shops[0]?.id ?? null, mustChooseShop: false };
  const at = session.pick ? undefined : shops.find((s) => s.id === session.shop);
  return { shops, customerId: at?.id ?? null, mustChooseShop: !at };
}

/**
 * Signs this login in again on this device as `role`, tied to the password it has now. `shop` is
 * the shop it's for; left out, the one it was for (an owner of several who hadn't said is asked).
 * `as`: the customer whose account office staff open in the shop; left out, none from now on.
 */
export async function renewSession(user: Pick<CurrentUser, "id" | "name" | "driverId">, role: Role, shop?: string, as?: string) {
  const [{ passwordHash, mustChangePassword }] = await (await getDb())
    .select({ passwordHash: users.passwordHash, mustChangePassword: users.mustChangePassword })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  const jar = await cookies();
  const was = await verifySession(jar.get(SESSION_COOKIE)?.value);
  const at = shop ?? (was?.sub === user.id ? was.shop : null);
  const pick = role === "customer" && !at && (await shopCount(user.id)) > 1;
  const token = await signSession({ sub: user.id, role, name: user.name, driverId: user.driverId, stamp: passwordStamp(passwordHash), pwc: mustChangePassword, shop: at, pick, as });
  jar.set(SESSION_COOKIE, token, sessionCookieOptions);
  if (as) jar.set(ACTING_COOKIE, as, { path: "/", sameSite: "lax", maxAge: sessionCookieOptions.maxAge });
  else jar.delete(ACTING_COOKIE);
}

/** How many shops a customer login opens. */
export async function shopCount(userId: string) {
  const rows = await (await getDb()).select({ id: customerLogins.customerId }).from(customerLogins).where(eq(customerLogins.userId, userId));
  return rows.length;
}

/** For pages: redirects when not signed in or not allowed. */
export async function requireUser(roles?: Role[]): Promise<CurrentUser> {
  const user = await getCurrentUser();
  // A cookie that no longer counts (password changed, login deleted) has to go first: the sign-in
  // page would otherwise see a signed cookie and send the browser straight back here.
  if (!user) redirect((await cookies()).has(SESSION_COOKIE) ? "/api/auth/role" : "/login");
  // Switched to a job that was taken away: the cookie still says it, so reset it to their own role.
  if (user.staleRole) redirect("/api/auth/role");
  if (roles && !roles.includes(user.role)) redirect(homeFor(user.role));
  if (user.mustChooseShop) redirect(CHOOSE_SHOP);
  return user;
}

export class AuthError extends Error {}

/** For server actions: throws instead of redirecting. */
export async function assertUser(roles: Role[]): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user || !roles.includes(user.role)) throw new AuthError("Not authorised");
  return user;
}

export const STAFF: Role[] = ["admin", "dispatcher"];
/** Everyone who works the sales pipeline: office staff and sales staff. */
export const PIPELINE: Role[] = ["admin", "dispatcher", "sales"];

/** Who may use the shop's own pages (cart, checkout, My account): customers, admins with their own shop account, and office staff who've opened a customer's. */
const mayShop = (user: CurrentUser) => user.role === "customer" || user.role === "admin" || !!user.actingFor;

/**
 * The shop someone orders for: a customer's, the one office staff have opened, or an admin's own. An admin's shop account is the
 * customer with the admin's own id. It isn't in customer_logins: it opens nothing for anyone else,
 * and changing it (or deleting it) as a customer never touches the admin's login.
 */
const shopIdOf = (user: CurrentUser) => user.actingFor?.id ?? (user.role === "admin" ? user.id : user.customerId);

/** An admin's own shop account, by the admin's id. */
export const isStaffShop = (customer: { id: string }, user: { id: string }) => customer.id === user.id;

/** For My account pages: `customerId` is the shop they order for, an admin's own (or the one they've opened) too. */
export async function requireShopper(): Promise<CurrentUser> {
  const user = await requireUser();
  if (!mayShop(user)) redirect(homeFor(user.role));
  return { ...user, customerId: shopIdOf(user) };
}

type Customer = typeof customers.$inferSelect;

/** What an admin's shop account starts as. Told apart from real customers by its name. */
const staffShop = (user: CurrentUser) => ({ id: user.id, name: `${user.name} (staff)`, email: user.email, salesStage: "won" as const, restockEmails: false });

/** The same before it exists (they haven't put anything in the cart yet): every column at its default. */
function staffShopToBe(user: CurrentUser): Customer {
  const blank = Object.fromEntries(
    Object.entries(getTableColumns(customers)).map(([k, c]) => [k, c.default !== undefined && !is(c.default, SQL) ? c.default : c.dataType === "date" && c.notNull ? new Date(0) : null]),
  );
  return { ...(blank as Customer), code: "", ...staffShop(user) };
}

/** The signed-in customer's business (or the one office staff have opened, or an admin's own shop account); null for guests, other staff and drivers. */
export const getCurrentCustomer = cache(async () => {
  const user = await getCurrentUser();
  const id = user && mayShop(user) ? shopIdOf(user) : null;
  if (!user || !id) return null;
  const db = await getDb();
  const [c] = await db.select().from(customers).where(eq(customers.id, id)).limit(1);
  if (user.role === "admin" && !user.actingFor) return { user, customer: c ?? staffShopToBe(user) };
  return c ? { user, customer: c } : null;
});

/** For customer server actions: throws instead of redirecting. */
export async function assertCustomer() {
  let r = await getCurrentCustomer();
  // An admin's shop account is made the first time they do something with it.
  if (r?.user.role === "admin" && !r.user.actingFor && !r.customer.code) {
    const db = await getDb();
    await db.insert(customers).values(staffShop(r.user)).onConflictDoNothing();
    const [c] = await db.select().from(customers).where(eq(customers.id, r.user.id)).limit(1);
    if (c) r = { ...r, customer: c };
  }
  if (!r && (await getCurrentUser())?.mustChooseShop) throw new AuthError("Choose which shop you're ordering for first.");
  if (!r) throw new AuthError("Please sign in with your customer account.");
  if (!r.customer.active) throw new AuthError(r.user.actingFor ? "This customer is inactive." : "Your account is inactive. Please contact us.");
  if (r.user.mustChangePassword) throw new AuthError("Choose your own password first: Profile → Password.");
  return r;
}

/** The same, for what only the customer can decide (agreeing to texts and emails): not office staff in their account. */
export async function assertCustomerThemselves() {
  const r = await assertCustomer();
  if (r.user.actingFor) throw new AuthError("Only the customer can change this.");
  return r;
}
