import "server-only";
import { invoiceNo } from "./doc-numbers";
import { readFile } from "node:fs/promises";
import path from "node:path";
import PDFDocument from "pdfkit";
import type { SiteInfo } from "@/app/(site)/site-info";
import { prettyDate } from "./dates";
import type { customers, salesOrderItems, salesOrders } from "./db/schema";
import { invoiceFigures } from "./invoice-figures";
import type { Shipping } from "./delivery-state";
import { awaitingCard, PAYMENT_METHOD_LABEL, PAYMENT_STATUS, PAYMENT_TERMS_LABEL } from "./money";

// The tax invoice as a PDF, attached to the invoice email. Same content and order as the printed
// sheet (components/invoice-sheet.tsx), without the photos and signature. The fonts are Noto Sans SC
// (assets/fonts, SIL Open Font License) because product and customer names are often Chinese; only
// the characters used go into each file. Files read here are listed in next.config.ts
// (outputFileTracingIncludes) so they're there on the server.

type InvoiceData = {
  so: typeof salesOrders.$inferSelect;
  customer: typeof customers.$inferSelect;
  items: (typeof salesOrderItems.$inferSelect)[];
  /** The issue date, already formatted. */
  issued: string;
  bankDetails: string;
  site: SiteInfo;
  /** How much of a tax invoice's goods have reached the customer (lib/delivery-state). */
  shipping?: Shipping | null;
};

let files: Promise<{ regular: Buffer; bold: Buffer; logo: Buffer }> | null = null;
/** The fonts and logo, read once (also used by lib/pick-list-pdf). */
export function pdfAssets() {
  files ??= Promise.all([
    readFile(path.join(process.cwd(), "assets/fonts/NotoSansSC-Regular.ttf")),
    readFile(path.join(process.cwd(), "assets/fonts/NotoSansSC-SemiBold.ttf")),
    readFile(path.join(process.cwd(), "public/brand/foodpac-logo.png")),
  ]).then(([regular, bold, logo]) => ({ regular, bold, logo }));
  // A failed read isn't remembered: the next invoice tries again.
  files.catch(() => (files = null));
  return files;
}

const money = (cents: number) => (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const M = 36; // page margin, pt
const W = 595.28 - 2 * M; // A4 width inside the margins
const BOTTOM = 841.89 - M - 18; // above the page number
const INK = "#171717";
const GREY = "#6b6b6b";
const RULE = "#d4d4d4";

/** x and width of each column of the lines table; the numbers are right-aligned. */
const COLS = [
  { key: "#", x: 0, w: 22, align: "left" },
  { key: "Item", x: 22, w: 221, align: "left" },
  { key: "Price", x: 243, w: 55, align: "right" },
  { key: "Unit", x: 298, w: 70, align: "center" },
  { key: "Qty", x: 368, w: 40, align: "right" },
  { key: "Tax", x: 408, w: 50, align: "right" },
  { key: "Amount (AUD)", x: 458, w: W - 458, align: "right" },
] as const;

export async function invoicePdf({ so, customer, items, issued, bankDetails, site, shipping }: InvoiceData): Promise<Buffer> {
  const { regular, bold, logo } = await pdfAssets();
  const doc = new PDFDocument({ size: "A4", margin: M, bufferPages: true, info: { Title: `Invoice ${invoiceNo(so.number)}`, Author: site.legalName } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.registerFont("r", regular);
  doc.registerFont("b", bold);

  const f = invoiceFigures(so, items);
  const cancelled = so.status === "cancelled";
  const title = cancelled ? "CANCELLED INVOICE" : so.status === "back_order" ? "BACK ORDER (NOT INVOICED YET)" : so.invoiceStatus === "proforma" ? "ORDER (NOT CONFIRMED)" : "TAX INVOICE";
  const set = (font: "r" | "b", size: number, color = INK) => doc.font(font).fontSize(size).fillColor(color);
  const rule = (y: number, color = RULE, width = 0.6) => doc.moveTo(M, y).lineTo(M + W, y).lineWidth(width).strokeColor(color).stroke();
  /** Writes text in a box and says where it ended. */
  const put = (text: string, x: number, y: number, w: number, align: "left" | "right" | "center" = "left") => {
    doc.text(text, M + x, y, { width: w, align });
    return doc.y;
  };

  // Company and title
  doc.image(logo, M, M, { height: 34 });
  set("b", 9.5);
  let y = put(site.legalName.toUpperCase(), W / 2, M, W / 2, "right");
  set("r", 8, GREY);
  for (const t of [site.abn && `ABN ${site.abn}`, site.address, [site.phone, site.email].filter(Boolean).join(" · ")]) if (t) y = put(t, W / 2, y + 1, W / 2, "right");
  set("b", 20);
  y = put(title, 120, y + 10, W - 120, "right") + 14;

  // Customer, addresses and facts
  set("b", 12.5);
  y = put(customer.name, 0, y, W) + 6;
  const top = y;
  const block = (label: string, lines: (string | null | false)[], x: number, w: number) => {
    set("b", 7.5, GREY);
    let at = put(label, x, top, w) + 1;
    lines.forEach((line) => {
      if (!line) return;
      set("r", 8.5);
      at = put(line, x, at, w) + 0.5;
    });
    return at;
  };
  const ends = [
    block("BILL TO", [customer.address || customer.name, customer.abn && `ABN ${customer.abn}`, `Customer ${customer.code}`], 0, 150),
    // A pickup: collected from our warehouse, by whom.
    so.pickup
      ? block("PICKUP", ["Collected from our warehouse", so.recipient && `By: ${so.recipient}`, so.phone], 165, 150)
      : block("SHIP TO", [so.address, so.recipient && so.recipient !== customer.name && `Attn: ${so.recipient}`, so.phone], 165, 150),
  ];
  const facts: [string, string][] = [
    ["Invoice #", invoiceNo(so.number)],
    ["Date", issued],
    ["Date due", so.dueDate ? prettyDate(so.dueDate, { day: "numeric", month: "long", year: "numeric" }) : "On receipt"],
    ["Credit term", PAYMENT_TERMS_LABEL[customer.paymentTerms] ?? "—"],
  ];
  // Only a tax invoice lists what's still to send (no delivery line in the facts: the office asked for none).
  const ship = !cancelled && so.invoiceStatus === "final" ? shipping : null;
  let fy = top;
  for (const [k, v] of facts) {
    set("r", 8.5, GREY);
    put(k, 335, fy, 70);
    set(k === "Invoice #" ? "b" : "r", 8.5);
    fy = put(v, 400, fy, W - 400, "right") + 1.5;
  }
  y = Math.max(...ends, fy) + 16;

  // Lines
  const head = () => {
    doc.rect(M, y, W, 18).fill("#f5f5f5");
    set("b", 7.5, GREY);
    for (const c of COLS) put(c.key.toUpperCase(), c.x + 3, y + 4, c.w - 6, c.align);
    y += 18;
  };
  /** Starts a new page when `h` more points don't fit; `table` repeats the column headings. */
  const room = (h: number, table = false) => {
    if (y + h <= BOTTOM) return;
    doc.addPage();
    y = M;
    if (table) head();
  };
  head();
  f.lines.forEach(({ it, sold, taxCents }, i) => {
    const per = sold.units !== null ? sold.units / sold.qty : null;
    const detail = [it.sku, it.packSize].filter(Boolean).join(" · ");
    const item = COLS[1];
    set("r", 8.5);
    const nameH = doc.heightOfString(it.name, { width: item.w - 6 });
    set("r", 7.5, GREY);
    const h = nameH + doc.heightOfString(detail || " ", { width: item.w - 6 }) + 8;
    room(h, true);
    const cells = [String(i + 1), null, money(sold.priceCents), per !== null ? `CTN [${per}]` : sold.unit.toUpperCase(), String(sold.qty), money(taxCents), money(it.lineCents)];
    cells.forEach((t, n) => {
      if (t === null) return;
      set(n === 6 ? "b" : "r", 8.5, n === 0 ? GREY : INK);
      put(t, COLS[n].x + 3, y + 4, COLS[n].w - 6, COLS[n].align);
    });
    set("r", 8.5);
    const at = put(it.name, item.x + 3, y + 4, item.w - 6);
    set("r", 7.5, GREY);
    if (detail) put(detail, item.x + 3, at, item.w - 6);
    set("r", 7, GREY);
    put(it.gst ? "GST 10%" : "GST free", COLS[5].x + 3, y + 15, COLS[5].w - 6, "right");
    y += h;
    rule(y);
  });

  // Totals, kept together
  const totals: [string, string, boolean?][] = f.totals.map((t) => [t.label, t.cents < 0 ? `−${money(-t.cents)}` : money(t.cents), t.strong]);
  room(totals.length * 15 + 16);
  y += 10;
  for (const [k, v, strong] of totals) {
    set(strong ? "b" : "r", strong ? 10.5 : 9, strong ? INK : "#404040");
    put(k, W - 235, y, 145);
    put(v, W - 90, y, 87, "right");
    y += strong ? 17 : 14;
  }

  // Goods split off onto back orders: still owed to the customer, not charged here.
  if (ship?.still.length) {
    const text = ship.still.map((b) => `${b.id === so.id ? "Waiting for stock" : `Back order ${b.number}`}: ${b.items.map((i) => `${i.name} × ${i.qty} ${i.unit}`).join(" · ")}`).join("\n");
    const note = "Sent and invoiced separately once in stock; not charged on this invoice.";
    set("r", 8.5);
    const h = doc.heightOfString(text, { width: W - 16 }) + doc.heightOfString(note, { width: W - 16 }) + 30;
    room(h + 14);
    y += 14;
    doc.roundedRect(M, y, W, h, 4).lineWidth(0.8).strokeColor("#f0b429").stroke();
    set("b", 7.5, GREY);
    let at = put("STILL TO SEND", 8, y + 7, W - 16) + 2;
    set("r", 8.5);
    at = put(text, 8, at, W - 16) + 2;
    set("r", 7.5, GREY);
    put(note, 8, at, W - 16);
    y += h;
  }

  // How to pay
  const pay = !cancelled && bankDetails && !awaitingCard(so) && so.paymentStatus === "unpaid" ? `${bankDetails}\nReference: ${invoiceNo(so.number)}` : "";
  set("r", 9);
  const payH = pay ? doc.heightOfString(pay, { width: W }) + 18 : 0;
  room(payH + 34);
  y += 14;
  if (pay) {
    set("b", 9);
    y = put("How to pay", 0, y, W) + 2;
    set("r", 9);
    y = put(pay, 0, y, W) + 6;
  }
  set("r", 8, GREY);
  put(`Payment: ${PAYMENT_METHOD_LABEL[so.paymentMethod]} · ${PAYMENT_STATUS[so.paymentStatus].label}`, 0, y, W);

  // Page numbers, once the number of pages is known
  const pages = doc.bufferedPageRange().count;
  for (let p = 0; p < pages; p++) {
    doc.switchToPage(p);
    // Below the margin, where pdfkit would otherwise start another page.
    doc.page.margins.bottom = 0;
    set("r", 7.5, GREY);
    put(invoiceNo(so.number), 0, 841.89 - M - 4, W / 2);
    put(`Page ${p + 1} of ${pages}`, W / 2, 841.89 - M - 4, W / 2, "right");
  }
  doc.end();
  return done;
}

