import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SITE } from "@/app/(site)/site-info";
import { type DB, schema } from "./db";
import { customers, customerStatements, products, salesOrders, settings, users } from "./db/schema";
import { sendOverdueReminders } from "./overdue";
import { recordPayment } from "./sale-payments";
import { createStaffOrder } from "./staff-orders";
import { ageing } from "./statement-ageing";
import { statementPdf } from "./statement-pdf";
import { customersOwing, sendMonthlyStatements, sendStatement, statementFor } from "./statements";
import { todayIn } from "./time";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => {} }));

// Statements of account: what a customer still owes, sent by staff or by themselves on the 1st.

let db: DB;
let staff: string;
let cups: string;
let key = 0;
const FIRST = "2026-12-01";

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1, bankDetails: "BSB 123-456 Acc 7890" }).onConflictDoNothing();
  [{ id: staff }] = await db.insert(users).values({ email: "office@x.test", name: "Office", role: "admin", passwordHash: "x" }).returning({ id: users.id });
  [{ id: cups }] = await db.insert(products).values({ sku: "CUP8", name: "Cup 8 oz", priceCents: 4000, stock: 1000 }).returning({ id: products.id });
}, 30000);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const customer = async (name: string, email: string | null, over: Partial<typeof customers.$inferInsert> = {}) => (await db.insert(customers).values({ name, email, paymentTerms: "net14", ...over }).returning())[0];
/** A $22.00 tax invoice, due on `dueDate`. */
const invoice = async (customerId: string, dueDate: string | null) => {
  const so = await createStaffOrder(
    db,
    staff,
    { deliveryDate: "2026-10-12", recipient: "Mei", phone: null, address: "1 Main St", instructions: null, windowStartMin: null, windowEndMin: null, notes: null, deliveryFeeCents: 0, customerId, lines: [{ productId: cups, qty: 2, unitPriceCents: 1000 }], method: "invoice", idempotencyKey: `k${++key}` },
    "2026-10-10",
  );
  await db.update(salesOrders).set({ dueDate, invoiceDate: "2026-10-12" }).where(eq(salesOrders.id, so.id));
  return so;
};
type Sent = { to: string; subject: string; text: string; html: string; attachments?: { filename: string; content: string }[] };
const emailsSent = (refuse?: string) => {
  const sent: Sent[] = [];
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("OFFICE_EMAIL", "office@foodpac.test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_u: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body));
      if (String(b.to) === refuse) return new Response(JSON.stringify({ message: "bad address" }), { status: 422 });
      sent.push({ ...b, to: String(b.to) });
      return new Response(JSON.stringify({ id: "e1" }), { status: 200 });
    }),
  );
  return sent;
};
const pdfPages = async (data: Uint8Array) => {
  const pdf = await getDocument({ data }).promise;
  const out: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) out.push((await (await pdf.getPage(n)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" "));
  return out;
};
const log = (id: string) => db.select().from(customerStatements).where(eq(customerStatements.customerId, id));

describe("ageing", () => {
  it("splits what's owing by how late it is; due today or no due date isn't late", () => {
    const i = (dueDate: string | null, totalCents: number) => ({ dueDate, totalCents });
    expect(ageing([i(null, 1), i("2026-12-01", 2), i("2026-11-30", 4), i("2026-11-01", 8), i("2026-10-31", 16), i("2026-10-02", 32), i("2026-10-01", 64)], FIRST)).toEqual({ current: 3, d30: 12, d60: 48, older: 64 });
  });
});

describe("a statement", () => {
  it("lists every unpaid invoice with what's left on it, and leaves out paid, cancelled and card ones", async () => {
    const c = await customer("Sushi 寿司店", "accounts@sushi.test");
    const [part, later, paid, gone, card] = [await invoice(c.id, "2026-11-20"), await invoice(c.id, "2026-12-20"), await invoice(c.id, "2026-11-20"), await invoice(c.id, "2026-11-20"), await invoice(c.id, "2026-11-20")];
    const pay = { method: "bank_transfer" as const, paidOn: "2026-11-01" };
    await recordPayment(db, part.id, { ...pay, amountCents: 700 }, FIRST, staff);
    await recordPayment(db, paid.id, pay, FIRST, staff);
    await db.update(salesOrders).set({ status: "cancelled" }).where(eq(salesOrders.id, gone.id));
    await db.update(salesOrders).set({ paymentMethod: "card" }).where(eq(salesOrders.id, card.id));

    const st = (await statementFor(db, c.id, FIRST))!;
    expect(st.invoices.map((i) => [i.billedCents, i.totalCents, i.overdue])).toEqual([[2200, 1500, true], [2200, 2200, false]]);
    expect(st).toMatchObject({ owingCents: 3700, overdueCents: 1500, ages: { current: 2200, d30: 1500, d60: 0, older: 0 } });
    expect((await customersOwing(db, FIRST)).find((x) => x.id === c.id)).toMatchObject({ invoices: 2, owingCents: 3700, overdueCents: 1500, oldestDue: "2026-11-20", lastSent: null, sentThisMonth: false });

    const sent = emailsSent();
    expect(await sendStatement(db, c.id, FIRST, staff)).toEqual({ sent: true, to: "accounts@sushi.test" });
    const [mail] = sent;
    expect(mail.subject).toBe("Statement of account: $37.00 owing, $15.00 overdue");
    expect(mail.text).toContain(later.number.replace("SO", "INV"));
    expect(mail.text).not.toContain(paid.number.replace("SO", "INV"));
    expect(mail.text).toContain("BSB 123-456");
    expect(mail.attachments![0].filename).toBe(`Statement ${c.code} ${FIRST}.pdf`);
    const [page] = await pdfPages(new Uint8Array(Buffer.from(mail.attachments![0].content, "base64")));
    for (const t of ["STATEMENT OF ACCOUNT", "Sushi 寿司店", part.number.replace("SO", "INV"), "11 days", "$37.00", "BSB 123-456"]) expect(page).toContain(t);

    expect(await log(c.id)).toMatchObject([{ sentOn: FIRST, sentTo: "accounts@sushi.test", owingCents: 3700, overdueCents: 1500, createdBy: staff }]);
    expect((await customersOwing(db, "2026-12-31")).find((x) => x.id === c.id)).toMatchObject({ lastSent: FIRST, sentThisMonth: true });
    expect((await customersOwing(db, "2027-01-01")).find((x) => x.id === c.id)).toMatchObject({ lastSent: FIRST, sentThisMonth: false });
  });

  it("says why when it can't go, and records nothing", async () => {
    const [clear, none, bad] = [await customer("All Paid", "a@paid.test"), await customer("No Email", null), await customer("Bad Address", "bad@x.test")];
    await invoice(none.id, null);
    await invoice(bad.id, null);
    emailsSent("bad@x.test");
    expect(await sendStatement(db, clear.id, FIRST, staff)).toEqual({ sent: false, reason: "Nothing owing." });
    expect(await sendStatement(db, none.id, FIRST, staff)).toEqual({ sent: false, reason: "No email address" });
    expect(await sendStatement(db, bad.id, FIRST, staff)).toMatchObject({ sent: false, reason: expect.stringContaining("bad address") });
    for (const c of [clear, none, bad]) expect(await log(c.id)).toEqual([]);
  });

  it("carries a long list over to more pages, with every invoice once", async () => {
    const invoices = Array.from({ length: 90 }, (_, i) => ({ number: `INV-${1000 + i}`, issued: "2026-10-12", dueDate: "2026-10-26", billedCents: 100, totalCents: 100, overdue: true }));
    const pages = await pdfPages(
      new Uint8Array(
        await statementPdf({ customer: { name: "Big Shop", code: "C1", address: null, abn: null, paymentTerms: "net14" }, today: FIRST, invoices, owingCents: 9000, overdueCents: 9000, ages: ageing(invoices, FIRST), bankDetails: "BSB 1", site: SITE }),
      ),
    );
    expect(pages.length).toBeGreaterThan(1);
    const all = pages.join(" ");
    for (const i of invoices) expect(all.split(i.number)).toHaveLength(2);
    for (const p of pages.slice(1)) expect(p).toMatch(/Page \d of \d/);
    expect(pages.at(-1)).toContain("Total owing");
  });
});

describe("monthly statements", () => {
  it("go on the 1st when switched on, once a month each, with a list for the office", async () => {
    await db.delete(customerStatements);
    const gone = await customer("Closed Shop", "closed@x.test", { active: false });
    await invoice(gone.id, null);
    const run = (today: string, until?: number) => sendMonthlyStatements(db, { today, until, gapMs: 0 });

    let sent = emailsSent();
    expect(await run(FIRST)).toEqual({ sent: 0, due: 0 }); // switched off
    await db.update(settings).set({ monthlyStatements: true }).where(eq(settings.id, 1));
    expect(await run("2026-12-02")).toEqual({ sent: 0, due: 0 }); // not the 1st
    expect(sent).toHaveLength(0);

    // Out of time: nothing goes, and the office is told who's left.
    expect(await run(FIRST, 1)).toEqual({ sent: 0, due: 3 });
    expect(sent.map((e) => e.to)).toEqual(["office@foodpac.test"]);
    expect(sent[0].text).toContain("ran out of time");

    sent = emailsSent("bad@x.test");
    expect(await run(FIRST)).toEqual({ sent: 1, due: 3 });
    expect(sent.map((e) => e.to)).toEqual(["accounts@sushi.test", "office@foodpac.test"]);
    expect(sent[1].subject).toBe("Monthly statements: 1 sent, 2 not sent");
    expect(sent[1].text).toContain("NOT SENT No Email: No email address");

    // The same morning again: not to anyone who has theirs. Next month: again.
    sent = emailsSent("bad@x.test");
    await run(FIRST);
    expect(sent.map((e) => e.to)).toEqual(["office@foodpac.test"]);
    sent = emailsSent("bad@x.test");
    expect((await run("2027-01-01")).sent).toBe(1);
  });

  it("counts as that week's overdue reminder", async () => {
    const today = todayIn("Australia/Brisbane");
    const c = await customer("Late Cafe", "late@x.test");
    await invoice(c.id, "2020-01-01");
    await db.update(settings).set({ overdueReminders: true }).where(eq(settings.id, 1));
    const sent = emailsSent();
    await sendStatement(db, c.id, today, null);
    await sendOverdueReminders(db);
    expect(sent.filter((e) => e.to === "late@x.test").map((e) => e.subject)).toEqual(["Statement of account: $22.00 owing, $22.00 overdue"]);
  });
});
