"use server";

import { eq, getTableColumns, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isTheme, THEME_COOKIE } from "@/lib/theme";
import { attempt } from "@/lib/action";
import { assertUser, getCurrentUser, renewSession, shopCount, STAFF } from "@/lib/auth/dal";
import { hashPassword, passwordStamp, verifyPassword } from "@/lib/auth/password";
import { afterLogin, CHOOSE_PASSWORD, CHOOSE_SHOP, homeFor, SESSION_COOKIE, sessionCookieOptions, signResetToken, signSession, verifyResetToken, verifySession } from "@/lib/auth/session";
import { findLogin, loginId, loginsByCode } from "@/lib/auth/login-id";
import { clearAttempts, countAttempt, loginKeys } from "@/lib/auth/throttle";
import { getDb } from "@/lib/db";
import { customerLogins, customers, users } from "@/lib/db/schema";
import { emailEnabled } from "@/lib/email";
import { passwordReset, passwordResetNoAccount } from "@/lib/notify";
import { isLocale, LOCALE_COOKIE } from "@/lib/i18n";
import { UserError } from "@/lib/planning";
import { ACTING_COOKIE, SHOP_COOKIE } from "@/lib/shop-cookie";

export async function login(_prev: { error?: string } | undefined, form: FormData) {
  // An email, or a customer code.
  const id = loginId(form.get("email"));
  const password = String(form.get("password") ?? "");
  if (!id || !password) return { error: "Enter your email or customer code, and your password." };

  const db = await getDb();
  // Vercel and most proxies put the client first in x-forwarded-for.
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || null;
  const keys = loginKeys(id, ip);
  const waitS = await countAttempt(db, keys);
  if (waitS > 0) {
    return { error: `Too many sign-in attempts. Try again in ${Math.max(1, Math.ceil(waitS / 60))} minutes.` };
  }

  const found = await findLogin(db, id, password);
  if (!found) return { error: id.includes("@") ? "Incorrect email or password." : "Incorrect customer code or password. If you haven't chosen your own password yet, sign in with your email, or tap “Forgot password?” to get a link." };
  await clearAttempts(db, [keys[0].key]);
  const { user, customerId } = found;
  // A code says which shop; an owner of several who used their email is asked.
  const pick = user.role === "customer" && !customerId && (await shopCount(user.id)) > 1;

  const token = await signSession({ sub: user.id, role: user.role, name: user.name, driverId: user.driverId, stamp: passwordStamp(user.passwordHash), pwc: user.mustChangePassword, shop: customerId, pick });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, sessionCookieOptions);
  jar.delete(ACTING_COOKIE);
  if (customerId) jar.set(SHOP_COOKIE, customerId, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 7 });
  // The account's language wins over whatever this device had.
  if (isLocale(user.locale)) jar.set(LOCALE_COOKIE, user.locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  const next = afterLogin(user.role, String(form.get("next") ?? ""));
  if (pick) redirect(next === homeFor(user.role) ? CHOOSE_SHOP : `${CHOOSE_SHOP}?next=${encodeURIComponent(next)}`);
  // A starting password from the office: choosing their own comes first.
  redirect(user.mustChangePassword ? CHOOSE_PASSWORD : next);
}

/**
 * Which of their shops an owner is ordering for from now on, on this device. The cart, prices, list,
 * orders and invoices are all that shop's. Only a shop on their login.
 */
export async function chooseShop(shopId: string, next: string) {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  if (!me.shops.some((s) => s.id === shopId)) redirect(CHOOSE_SHOP);
  await renewSession(me, me.role, shopId);
  (await cookies()).set(SHOP_COOKIE, shopId, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 7 });
  // Pages kept on the device are the other shop's.
  revalidatePath("/", "layout");
  redirect(me.mustChangePassword ? CHOOSE_PASSWORD : afterLogin(me.role, next));
}

/**
 * Opens a customer's account in the shop for office staff, to fill their list or cart for them. They
 * stay signed in as themselves (the back office carries on in other tabs, and what they do is noted
 * as theirs); the customer's password isn't needed or touched.
 */
export async function openAsCustomer(customerId: string) {
  return attempt(async () => {
    const me = await assertUser(STAFF);
    const id = String(customerId);
    const [c] = /^[0-9a-f-]{36}$/i.test(id) ? await (await getDb()).select({ id: customers.id, active: customers.active, approved: customers.approved }).from(customers).where(eq(customers.id, id)).limit(1) : [];
    if (!c) throw new UserError("Customer not found.");
    if (!c.active) throw new UserError("This customer is inactive.");
    if (!c.approved) throw new UserError("Approve this customer first: they can't see prices or order yet.");
    // An admin's own shop account is simply theirs.
    await renewSession(me, me.role, undefined, c.id === me.id ? undefined : c.id);
    // Shop pages kept on the device are someone else's.
    revalidatePath("/", "layout");
    redirect("/products");
  });
}

/** Closes the customer's account again, back to their page in the back office, open on their cart. */
export async function leaveCustomer() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  await renewSession(me, me.role);
  revalidatePath("/", "layout");
  redirect(me.actingFor ? `/admin/customers/${me.actingFor.id}#cart` : homeFor(me.role));
}

/**
 * Switches the login to another job this person does (a driver who also sells), and opens that
 * role's pages. Only roles an admin has given them.
 */
export async function switchRole(role: string) {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  const to = me.roles.find((r) => r === role);
  if (!to) redirect(homeFor(me.role));
  await renewSession(me, to);
  redirect(homeFor(to));
}

export async function logout(form?: FormData) {
  const jar = await cookies();
  const session = await verifySession(jar.get(SESSION_COOKIE)?.value);
  jar.delete(SESSION_COOKIE);
  jar.delete(ACTING_COOKIE);
  // Customers go back to the shop; staff, drivers and "Switch account" go to the sign-in page.
  redirect(form?.get("switch") || session?.role !== "customer" ? "/login" : "/");
}

/** Any signed-in user can change their own password; the current one is required. Other devices are signed out, this one stays in. */
export async function changePassword(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const me = await getCurrentUser();
    if (!me) throw new UserError("Please sign in again.");
    const current = String(form.get("current") ?? "");
    const next = String(form.get("password") ?? "");
    if (next.length < 8) throw new UserError("Choose a new password of at least 8 characters.");
    if (next !== String(form.get("confirm") ?? "")) throw new UserError("The new passwords don't match.");
    const db = await getDb();
    const [u] = await db.select().from(users).where(eq(users.id, me.id)).limit(1);
    if (!u || !(await verifyPassword(current, u.passwordHash))) throw new UserError("Your current password is incorrect.");
    if (u.mustChangePassword && next === current) throw new UserError("Choose a password that's different from the starting one.");
    await db.update(users).set({ passwordHash: await hashPassword(next), mustChangePassword: false }).where(eq(users.id, me.id));
    await renewSession(me, me.role);
    // Their own password now: on to the account.
    if (u.mustChangePassword) redirect(homeFor(me.role));
    return { message: "Password changed" };
  });
}

/** Name shown in the app (and on customer orders as the contact). */
export async function updateMyName(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const me = await getCurrentUser();
    if (!me) throw new UserError("Please sign in again.");
    const name = String(form.get("name") ?? "").trim().slice(0, 120);
    if (!name) throw new UserError("Enter your name.");
    const db = await getDb();
    // Staff also keep a phone number (the form sends one only for them).
    const phone = form.has("phone") && me.role !== "customer" ? { phone: String(form.get("phone")).trim().slice(0, 40) || null } : {};
    await db.update(users).set({ name, ...phone }).where(eq(users.id, me.id));
    revalidatePath("/", "layout");
    return { message: "Saved" };
  });
}

/** Light, dark or follow the device, for the back office. Remembered on this device. */
export async function setTheme(theme: string) {
  if (!isTheme(theme)) return;
  (await cookies()).set(THEME_COOKIE, theme, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  // Pages already loaded keep the old theme in their cached layout otherwise.
  revalidatePath("/admin", "layout");
}

/** English / 中文. Remembered on this device, and on the account when signed in. */
export async function setLocale(locale: string) {
  if (!isLocale(locale)) return;
  (await cookies()).set(LOCALE_COOKIE, locale, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  const me = await getCurrentUser();
  if (me) await (await getDb()).update(users).set({ locale }).where(eq(users.id, me.id));
  revalidatePath("/", "layout");
}

/** "Forgot password": emails a one-hour link. The answer is the same whether or not the account exists. */
export async function requestPasswordReset(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const id = loginId(form.get("email"));
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id);
    if (!id) throw new UserError("Enter your email or customer code.");
    if (!emailEnabled()) throw new UserError("Password reset by email isn't set up yet. Please contact us and we'll reset it for you.");
    const db = await getDb();
    const h = await headers();
    const ip = h.get("x-forwarded-for")?.split(",")[0].trim() || null;
    const waitS = await countAttempt(db, [{ key: `reset:${id}`, max: 3 }, ...(ip ? [{ key: `reset-ip:${ip}`, max: 10 }] : [])]);
    if (waitS > 0) throw new UserError("Too many reset requests. Please try again in a few minutes.");
    // The login email, else a customer's business email (people often type that one), whose portal
    // login gets the link. The page says the same either way; the email tells them which it was.
    let [user] = await db.select().from(users).where(eq(users.email, id)).limit(1);
    if (!user && !isEmail) {
      // A customer code: the link goes to that customer's login email (and nowhere if there's none).
      [user] = (await loginsByCode(db, id)).map((l) => l.user);
    } else if (!user) {
      [user] = await db
        .select(getTableColumns(users))
        .from(users)
        .innerJoin(customerLogins, eq(customerLogins.userId, users.id))
        .innerJoin(customers, eq(customers.id, customerLogins.customerId))
        .where(sql`lower(${customers.email}) = ${id}`)
        .limit(1);
    }
    const email = isEmail ? id : (user?.email ?? null);
    if (user && email) {
      const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
      const link = `${origin}/reset-password?token=${encodeURIComponent(await signResetToken(user.id, passwordStamp(user.passwordHash)))}`;
      console.info(`[reset] sending a reset link for ${user.email} to ${email}`);
      after(() => passwordReset(email, user.name, link, user.email));
    } else if (email) {
      console.info(`[reset] no login for ${email}; telling them so`);
      after(() => passwordResetNoAccount(email));
    }
    return { message: "sent" };
  });
}

/** Sets the new password from a reset link, then signs the person in. */
export async function resetPassword(_prev: unknown, form: FormData) {
  return attempt(async () => {
    const password = String(form.get("password") ?? "");
    if (password.length < 8) throw new UserError("Choose a password of at least 8 characters.");
    const claims = await verifyResetToken(String(form.get("token") ?? ""));
    const db = await getDb();
    const [user] = claims ? await db.select().from(users).where(eq(users.id, claims.sub)).limit(1) : [];
    if (!claims || !user || passwordStamp(user.passwordHash) !== claims.stamp) {
      throw new UserError("This link has expired or has already been used. Ask for a new one.");
    }
    await db.update(users).set({ passwordHash: await hashPassword(password), mustChangePassword: false }).where(eq(users.id, user.id));
    const shops = await db.select({ code: customers.code }).from(customerLogins).innerJoin(customers, eq(customers.id, customerLogins.customerId)).where(eq(customerLogins.userId, user.id));
    await clearAttempts(db, [user.email, ...shops.map((c) => loginId(c.code))].flatMap((i) => [`email:${i}`, `reset:${i}`]));
    await renewSession(user, user.role);
    redirect(homeFor(user.role));
  });
}
