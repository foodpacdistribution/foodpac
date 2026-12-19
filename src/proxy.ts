import { type NextRequest, NextResponse } from "next/server";
import { CHOOSE_PASSWORD, CHOOSE_SHOP, homeFor, SALES_HOME, salesMayOpen, SESSION_COOKIE, verifySession } from "./lib/auth/session";
import { hasZhPage, LOCALE_COOKIE, stripZh, URL_LOCALE_HEADER } from "./lib/i18n";

// The public website is open to everyone; only the back office and the driver app need a session.
const PROTECTED = ["/admin", "/driver", "/quick-route", "/portal", "/account"];
const isProtected = (pathname: string) => PROTECTED.some((p) => pathname === p || pathname.startsWith(`${p}/`));

// Optimistic redirects only. Real authorisation happens in requireUser/assertUser
// on every page and server action.
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // Chinese pages at their own address (/zh, /zh/products/…): serve the normal page in Chinese.
  const english = stripZh(pathname);
  if (english !== null) {
    const url = request.nextUrl.clone();
    url.pathname = english;
    // Only public shop pages have a Chinese address; anything else goes to the normal page.
    if (!hasZhPage(english)) return NextResponse.redirect(url);
    const headers = new Headers(request.headers);
    headers.set(URL_LOCALE_HEADER, "zh");
    const res = NextResponse.rewrite(url, { request: { headers } });
    // Remember it, so the visitor keeps reading Chinese on the pages they click through to.
    res.cookies.set(LOCALE_COOKIE, "zh", { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
    return res;
  }
  // An owner of several shops says which one first, and someone still on the starting password the
  // office gave chooses their own: nothing else (shop and ordering included) until then.
  if (pathname !== CHOOSE_SHOP && pathname !== CHOOSE_PASSWORD && request.cookies.has(SESSION_COOKIE)) {
    const s = await verifySession(request.cookies.get(SESSION_COOKIE)?.value);
    if (s?.pick) {
      const to = new URL(CHOOSE_SHOP, request.url);
      if (pathname !== "/" && pathname !== "/login") to.searchParams.set("next", pathname + request.nextUrl.search);
      return NextResponse.redirect(to);
    }
    if (s?.pwc) return NextResponse.redirect(new URL(CHOOSE_PASSWORD, request.url));
  }
  if (pathname !== "/login" && !isProtected(pathname)) {
    // The language header is ours to set (above); never take it from the request itself.
    if (!request.headers.has(URL_LOCALE_HEADER)) return NextResponse.next();
    const headers = new Headers(request.headers);
    headers.delete(URL_LOCALE_HEADER);
    return NextResponse.next({ request: { headers } });
  }
  const session = await verifySession(request.cookies.get(SESSION_COOKIE)?.value);

  if (pathname === "/login") {
    if (session) return NextResponse.redirect(new URL(homeFor(session.role), request.url));
    return NextResponse.next();
  }
  if (!session) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", pathname + request.nextUrl.search);
    return NextResponse.redirect(login);
  }
  if (session.role === "driver" && !pathname.startsWith("/driver") && pathname !== "/quick-route" && pathname !== "/account") {
    return NextResponse.redirect(new URL("/driver", request.url));
  }
  // Office staff who've opened a customer's account in the shop have its My account pages.
  const acting = !!session.as && (session.role === "admin" || session.role === "dispatcher");
  // Sales staff only have the pipeline and the customer map (and their own profile).
  if (session.role === "sales" && !salesMayOpen(pathname)) {
    return NextResponse.redirect(new URL(SALES_HOME, request.url));
  }
  if (session.role === "customer" && !pathname.startsWith("/portal")) {
    return NextResponse.redirect(new URL(pathname === "/account" ? "/portal/profile" : "/portal", request.url));
  }
  // Admins have a shop account of their own, so they have My account too.
  if (session.role !== "customer" && session.role !== "admin" && !acting && pathname.startsWith("/portal")) return NextResponse.redirect(new URL(homeFor(session.role), request.url));
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|ico|webmanifest)$).*)"],
};
