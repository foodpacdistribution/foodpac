import "server-only";
import { inArray } from "drizzle-orm";
import PDFDocument from "pdfkit";
import { prettyDate } from "./dates";
import type { DB } from "./db";
import { products, type salesOrderItems, type salesOrders } from "./db/schema";
import { pdfAssets } from "./invoice-pdf";
import { pickRows } from "./pick-list";

// Pick lists as one PDF to download: each order starts on its own page, with the same list the
// pick list page shows for it (photos included). A4, as many lines to a page as fit.

export type PickListOrder = {
  so: typeof salesOrders.$inferSelect;
  customer: string;
  items: (typeof salesOrderItems.$inferSelect)[];
};

const M = 30; // page margin, pt
const W = 595.28 - 2 * M; // A4 width inside the margins
const BOTTOM = 841.89 - M;
const INK = "#171717";
const GREY = "#6b6b6b";
const RULE = "#d4d4d4";
const PHOTO = 32;
/** x of each column; the quantity is right-aligned at the end. */
const X = { box: 4, photo: 24, sku: 64, name: 166, qty: W - 92 };

/**
 * Writes the PDF as it goes. `tr` puts the headings, units and dates in the reader's language.
 * Returned as a stream: a long run with many photos is more than one response may hold at once.
 */
export async function pickListPdf(db: DB, orders: PickListOrder[], tr: (text: string, vars?: Record<string, string | number>) => string): Promise<ReadableStream<Uint8Array>> {
  const lists = orders.map((o) => ({ ...o, rows: pickRows(o.items) }));
  const ids = [...new Set(lists.flatMap((l) => l.rows.map((r) => r.productId)).filter((x): x is string => !!x))];
  const [{ regular, bold }, photos] = await Promise.all([
    pdfAssets(),
    ids.length ? db.select({ id: products.id, image: products.image }).from(products).where(inArray(products.id, ids)) : [],
  ]);
  const doc = new PDFDocument({ size: "A4", margin: M, autoFirstPage: false, info: { Title: tr("Pick list") } });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      doc.on("data", (c: Buffer) => controller.enqueue(new Uint8Array(c)));
      doc.on("end", () => controller.close());
      doc.on("error", (e: Error) => controller.error(e));
    },
    cancel() {
      doc.removeAllListeners("data");
    },
  });
  doc.registerFont("r", regular);
  doc.registerFont("b", bold);

  // Each photo goes in the file once, however many orders it's on. One in a format PDFs can't hold
  // (or damaged) is left out: the line still prints.
  const images = new Map<string, PDFKit.Mixins.ImageSrc>();
  for (const p of photos) {
    if (!p.image) continue;
    try {
      images.set(p.id, (doc as unknown as { openImage(src: Buffer): PDFKit.Mixins.ImageSrc }).openImage(Buffer.from(p.image)));
    } catch {}
  }

  const set = (font: "r" | "b", size: number, color = INK) => doc.font(font).fontSize(size).fillColor(color);
  const put = (text: string, x: number, y: number, w: number, align: "left" | "right" = "left") => {
    doc.text(text, M + x, y, { width: w, align, lineBreak: true });
    return doc.y;
  };

  for (const { so, customer, rows } of lists) {
    doc.addPage();
    let y = M;
    const head = () => {
      doc.rect(M, y, W, 17).fill("#f5f5f5");
      set("b", 8, GREY);
      put(tr("SKU"), X.sku, y + 3, 90);
      put(tr("Product"), X.name, y + 3, 120);
      put(tr("Total to pick"), X.qty, y + 3, W - X.qty - 4, "right");
      y += 17;
    };
    set("b", 10, GREY);
    y = put(tr("Pick list"), 0, y, W) + 1;
    set("b", 14);
    y = put(`${so.number} · ${customer}`, 0, y, W) + 1;
    set("r", 9, GREY);
    y = put(`${tr(prettyDate(so.deliveryDate))} · ${so.address}`, 0, y, W) + 7;
    head();
    if (!rows.length) {
      set("r", 9.5, GREY);
      put(tr("Nothing to pick."), 4, y + 8, W - 8);
    }
    for (const r of rows) {
      const nameW = X.qty - X.name - 8;
      const skuW = X.name - X.sku - 6;
      const waiting = r.waiting > 0 ? `${r.waiting} ${tr(r.unit)} ${tr("waiting for stock")}` : "";
      set("r", 10);
      const nameH = doc.heightOfString(r.name, { width: nameW });
      set("r", 8);
      const skuH = doc.heightOfString(r.sku, { width: skuW });
      const waitH = waiting ? doc.heightOfString(waiting, { width: W - X.qty - 4 }) : 0;
      const qtyH = (r.qty > 0 ? 17 : 0) + waitH;
      const h = Math.max(PHOTO + 4, nameH + 6, skuH + 6, qtyH + 6);
      if (y + h > BOTTOM) {
        doc.addPage();
        y = M;
        // Which order a loose page belongs to.
        set("b", 9, GREY);
        y = put(`${so.number} · ${customer}`, 0, y, W) + 3;
        head();
      }
      const mid = y + h / 2;
      doc.roundedRect(M + X.box, mid - 6, 12, 12, 2).lineWidth(0.8).strokeColor("#8a8a8a").stroke();
      const img = r.productId ? images.get(r.productId) : undefined;
      if (img) doc.image(img, M + X.photo, mid - PHOTO / 2, { fit: [PHOTO, PHOTO], align: "center", valign: "center" });
      set("r", 8);
      put(r.sku, X.sku, mid - skuH / 2, skuW);
      set("r", 10);
      put(r.name, X.name, mid - nameH / 2, nameW);
      let at = mid - qtyH / 2;
      if (r.qty > 0) {
        set("b", 12);
        put(`${r.qty} ${tr(r.unit)}`, X.qty, at, W - X.qty - 4, "right");
        at += 17;
      }
      if (waiting) {
        set("r", 8, "#dc2626");
        put(waiting, X.qty, at, W - X.qty - 4, "right");
      }
      y += h;
      doc.moveTo(M, y).lineTo(M + W, y).lineWidth(0.5).strokeColor(RULE).stroke();
    }
  }
  doc.end();
  return stream;
}
