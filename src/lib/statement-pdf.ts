import "server-only";
import PDFDocument from "pdfkit";
import type { SiteInfo } from "@/app/(site)/site-info";
import { prettyDate } from "./dates";
import type { customers } from "./db/schema";
import { pdfAssets } from "./invoice-pdf";
import { PAYMENT_TERMS_LABEL } from "./money";
import { AGES, type Ages, daysBetween } from "./statement-ageing";

// A customer's statement of account as a PDF: every unpaid invoice, how long it's been overdue, and
// how to pay. Same look as the tax invoice (lib/invoice-pdf), whose fonts and logo it uses.

export type StatementData = {
  customer: Pick<typeof customers.$inferSelect, "name" | "code" | "address" | "abn" | "paymentTerms">;
  /** The day it's dated. */
  today: string;
  invoices: { number: string; issued: string; dueDate: string | null; billedCents: number; totalCents: number; overdue: boolean }[];
  owingCents: number;
  overdueCents: number;
  ages: Ages;
  bankDetails: string;
  site: SiteInfo;
};

const money = (cents: number) => (cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const M = 36; // page margin, pt
const W = 595.28 - 2 * M; // A4 width inside the margins
const BOTTOM = 841.89 - M - 18; // above the page number
const INK = "#171717";
const GREY = "#6b6b6b";
const RULE = "#d4d4d4";
const RED = "#b42318";
const ROW = 19;

const COLS = [
  { key: "Invoice", x: 0, w: 108, align: "left" },
  { key: "Date", x: 108, w: 76, align: "left" },
  { key: "Due", x: 184, w: 76, align: "left" },
  { key: "Overdue", x: 260, w: 62, align: "left" },
  { key: "Invoice total", x: 322, w: 70, align: "right" },
  { key: "Paid", x: 392, w: 58, align: "right" },
  { key: "Owing (AUD)", x: 450, w: W - 450, align: "right" },
] as const;

export async function statementPdf({ customer, today, invoices, owingCents, overdueCents, ages, bankDetails, site }: StatementData): Promise<Buffer> {
  const { regular, bold, logo } = await pdfAssets();
  const doc = new PDFDocument({ size: "A4", margin: M, bufferPages: true, info: { Title: `Statement ${customer.code}`, Author: site.legalName } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.registerFont("r", regular);
  doc.registerFont("b", bold);

  const set = (font: "r" | "b", size: number, color = INK) => doc.font(font).fontSize(size).fillColor(color);
  /** Writes text in a box and says where it ended. */
  const put = (text: string, x: number, y: number, w: number, align: "left" | "right" | "center" = "left") => {
    doc.text(text, M + x, y, { width: w, align });
    return doc.y;
  };
  const short = (d: string) => prettyDate(d, { day: "numeric", month: "short", year: "numeric" });

  // Company and title
  doc.image(logo, M, M, { height: 34 });
  set("b", 9.5);
  let y = put(site.legalName.toUpperCase(), W / 2, M, W / 2, "right");
  set("r", 8, GREY);
  for (const t of [site.abn && `ABN ${site.abn}`, site.address, [site.phone, site.email].filter(Boolean).join(" · ")]) if (t) y = put(t, W / 2, y + 1, W / 2, "right");
  set("b", 20);
  y = put("STATEMENT OF ACCOUNT", 120, y + 10, W - 120, "right") + 14;

  // Customer and facts
  const top = y;
  set("b", 12.5);
  let left = put(customer.name, 0, top, 310) + 3;
  set("r", 8.5);
  for (const t of [customer.address, customer.abn && `ABN ${customer.abn}`]) if (t) left = put(t, 0, left, 300) + 1;
  let right = top;
  const facts: [string, string][] = [
    ["Date", prettyDate(today, { day: "numeric", month: "long", year: "numeric" })],
    ["Customer", customer.code],
    ["Credit term", PAYMENT_TERMS_LABEL[customer.paymentTerms] ?? "—"],
  ];
  for (const [k, v] of facts) {
    set("r", 8.5, GREY);
    put(k, 335, right, 70);
    set("r", 8.5);
    right = put(v, 400, right, W - 400, "right") + 1.5;
  }
  y = Math.max(left, right) + 16;

  // Unpaid invoices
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
  for (const i of invoices) {
    room(ROW, true);
    const late = i.overdue && i.dueDate ? daysBetween(i.dueDate, today) : 0;
    const paid = i.billedCents - i.totalCents;
    const cells = [i.number, short(i.issued), i.dueDate ? short(i.dueDate) : "On receipt", late ? `${late} day${late === 1 ? "" : "s"}` : "", money(i.billedCents), paid > 0 ? `−${money(paid)}` : "", money(i.totalCents)];
    cells.forEach((t, n) => {
      if (!t) return;
      set(n === 0 || n === 6 ? "b" : "r", 8.5, late && (n === 2 || n === 3) ? RED : INK);
      put(t, COLS[n].x + 3, y + 4, COLS[n].w - 6, COLS[n].align);
    });
    y += ROW;
    doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.6).strokeColor(RULE).stroke();
  }

  // Totals, kept together with how long it's been owing
  room(96);
  y += 10;
  const totals: [string, number, string][] = [...(overdueCents ? ([["Overdue", overdueCents, RED]] as [string, number, string][]) : []), ["Total owing", owingCents, INK]];
  for (const [k, cents, color] of totals) {
    set("b", k === "Total owing" ? 11.5 : 9.5, color);
    put(k, W - 235, y, 145);
    put(`$${money(cents)}`, W - 110, y, 107, "right");
    y += 18;
  }
  y += 6;
  const box = W / AGES.length;
  doc.rect(M, y, W, 36).fill("#f5f5f5");
  AGES.forEach((a, n) => {
    set("r", 7.5, GREY);
    put(a.label, n * box + 4, y + 6, box - 8, "center");
    set("b", 9.5, ages[a.key] && a.key !== "current" ? RED : INK);
    put(money(ages[a.key]), n * box + 4, y + 18, box - 8, "center");
  });
  y += 36;

  // How to pay
  if (bankDetails) {
    const pay = `${bankDetails}\nReference: ${customer.code} or the invoice number`;
    set("r", 9);
    room(doc.heightOfString(pay, { width: W }) + 34);
    y += 16;
    set("b", 9);
    y = put("How to pay", 0, y, W) + 2;
    set("r", 9);
    y = put(pay, 0, y, W);
  }

  const pages = doc.bufferedPageRange().count;
  for (let p = 0; p < pages; p++) {
    doc.switchToPage(p);
    // Below the margin, where pdfkit would otherwise start another page.
    doc.page.margins.bottom = 0;
    set("r", 7.5, GREY);
    put(`Statement · ${customer.code} · ${short(today)}`, 0, 841.89 - M - 4, W / 2);
    put(`Page ${p + 1} of ${pages}`, W / 2, 841.89 - M - 4, W / 2, "right");
  }
  doc.end();
  return done;
}
