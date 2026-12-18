import type { NextConfig } from "next";

// On every response. The CSP only covers what can't break the pages (who may frame the site, where
// forms may post); limiting scripts as well would need a nonce on each page.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The driver app and customer map use the phone's location; the camera is for delivery photos.
  { key: "Permissions-Policy", value: "camera=(self), geolocation=(self), microphone=(), browsing-topics=()" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self' https://checkout.stripe.com" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  headers: async () => [
    { source: "/(.*)", headers: securityHeaders },
    // On every page and hardly ever changed: kept for a week instead of asked for again each time.
    { source: "/brand/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=604800" }] },
  ],
  // The contact form is a section of the home page; /contact is where people look for it.
  redirects: async () => [
    { source: "/contact", destination: "/#contact", permanent: true },
    // The order page's short address, for text messages.
    { source: "/order", destination: "/portal/quick-order", permanent: false },
  ],
  // The commit this build is from, in the browser code as well, so an open page can tell when a
  // newer version has gone live (lib/stale-build.ts, /api/version).
  env: { NEXT_PUBLIC_BUILD: process.env.VERCEL_GIT_COMMIT_SHA ?? "dev" },
  // Skips re-rendering what hasn't changed (a tap that opens a form no longer redraws a long list
  // behind it), which phones feel most. The code already follows its rules (react-hooks lint).
  reactCompiler: true,
  // Embedded Postgres (WASM) for local dev must not be bundled.
  // pdfkit reads its own font files from disk.
  serverExternalPackages: ["@electric-sql/pglite", "pdfkit"],
  // The embedded database is for local use only; it was 20 MB of every function's 33 MB on Vercel.
  outputFileTracingExcludes: { "/**": ["node_modules/@electric-sql/**"] },
  // Read at run time by lib/invoice-pdf.ts, lib/statement-pdf.ts and lib/pick-list-pdf.ts: on every route that emails an
  // invoice or a statement (staff orders and invoices; the shop's checkout and card payments send the confirmation
  // with the invoice attached).
  outputFileTracingIncludes: Object.fromEntries(
    ["/admin/sales/**", "/admin/invoices/**", "/admin/statements/**", "/checkout/**", "/api/stripe/webhook", "/api/cron/restock-reminders"].map((r) => [r, ["assets/fonts/*.ttf", "public/brand/foodpac-logo.png"]]),
  ),
  // Pictures are served as they are, not through Vercel's image service: that has a monthly limit,
  // and once it was reached every product photo came back "402 Payment required" (Dec 2026). Photos
  // are already shrunk when they're uploaded (about 50 KB each) and cached by the CDN for a year.
  images: { unoptimized: true },
  experimental: {
    // Off: inlined, the whole stylesheet (~170 KB) went into every page three times over (the HTML
    // and its data) and again with each click. As a file it's ~27 KB compressed, downloaded once and
    // cached for good, which pages and clicks (sign-in page 94 KB → 8 KB compressed) feel on a phone.
    inlineCss: false,
    // Delivery photos + signatures are sent with the "Delivered" action (photos are resized on the phone first).
    serverActions: { bodySizeLimit: "8mb" },
    // Revisiting a page within 30 s (tabs, back/forward) shows it instantly. Saves and live
    // updates call revalidatePath / router.refresh, which clear this cache, so data stays current.
    // `static` also bounds pages loaded ahead on hover (components/link.tsx): at most a minute old when opened.
    staleTimes: { dynamic: 30, static: 60 },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
