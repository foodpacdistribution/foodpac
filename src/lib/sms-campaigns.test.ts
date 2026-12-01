import { createHmac, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type DB, schema } from "./db";
import { customers, orders, settings, smsCampaigns, smsMessages, smsOptOuts, smsReplies, users } from "./db/schema";
import { shiftDate } from "./dates";
import { todayIn } from "./time";

vi.mock("server-only", () => ({}));
const mail = vi.hoisted(() => ({ sent: [] as { subject: string }[] }));
vi.mock("./email", async (orig) => ({ ...(await orig<typeof import("./email")>()), officeEmail: () => "office@x.test", sendEmail: async (m: { subject: string }) => (mail.sent.push(m), true) }));

const C = await import("./sms-campaigns");
const { readTwilio } = await import("./sms");

let db: DB;
/** What Twilio is asked to send, and what it answers. */
let asked: { to: string; body: string; from: string; callback: string | null }[] = [];
let answer: (to: string) => { status: number; body: unknown } | "timeout";
const ok = () => ({ status: 201, body: { sid: `SM${randomUUID()}` } });
// 10am and 11pm in Brisbane.
const DAY = new Date("2026-12-02T00:00:00Z");
const NIGHT = new Date("2026-12-02T13:00:00Z");

beforeAll(async () => {
  const lite = drizzle(new PGlite(), { schema });
  await migrate(lite, { migrationsFolder: "drizzle" });
  db = lite as unknown as DB;
  await db.insert(settings).values({ id: 1 }).onConflictDoNothing();
}, 30000);

let ids: Record<string, string>;
beforeEach(async () => {
  for (const t of [smsCampaigns, smsOptOuts, smsReplies, orders, users, customers]) await db.delete(t);
  await db.update(settings).set({ restockTexts: false });
  const agreed = { smsConsentAt: new Date(), smsConsentVia: "office" as const };
  const list = await db
    .insert(customers)
    .values([
      { name: "Yes Cafe", phone: "0411 111 111", ...agreed },
      { name: "Landline Cafe", phone: "07 3341 0520", mobile: "0422 222 222", ...agreed },
      { name: "Same Phone", phone: "+61 411 111 111", ...agreed },
      { name: "Never Agreed", phone: "0433 333 333" },
      { name: "No Mobile", phone: "07 3000 0000", ...agreed },
      { name: "Closed", phone: "0444 444 444", active: false, ...agreed },
      { name: "Stopped", phone: "0455 555 555", ...agreed },
    ])
    .returning();
  ids = Object.fromEntries(list.map((c) => [c.name, c.id]));
  await db.insert(smsOptOuts).values({ phone: "+61455555555", via: "reply" });
  asked = [];
  mail.sent = [];
  answer = ok;
  vi.stubEnv("TWILIO_ACCOUNT_SID", "ACtest");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "secret");
  vi.stubEnv("TWILIO_FROM", "+61400000000");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://shop.test");
  vi.stubGlobal("fetch", async (_url: string, init: { body: URLSearchParams }) => {
    const to = init.body.get("To")!;
    asked.push({ to, body: init.body.get("Body")!, from: init.body.get("From")!, callback: init.body.get("StatusCallback") });
    const a = answer(to);
    if (a === "timeout") throw Object.assign(new Error("t"), { name: "TimeoutError" });
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
});

const everyone = () => Object.values(ids);
const make = (over: Partial<Parameters<typeof C.createCampaign>[1]> = {}, now = DAY) => {
  const id = over.id ?? randomUUID();
  return C.createCampaign(db, { id, body: "Hi {name}, 10% off", orderLink: true, customerIds: everyone(), by: null as unknown as string, ...over }, now).then((n) => ({ id, n }));
};
const messages = (id: string) => db.select().from(smsMessages).where(eq(smsMessages.campaignId, id));

describe("a send", () => {
  it("only goes to active customers who agreed, with a mobile, not opted out, once per number", async () => {
    const { id, n } = await make();
    expect(n).toBe(2);
    expect(await C.runCampaign(db, id)).toBe(2);
    expect(asked.map((a) => a.to).sort()).toEqual(["+61411111111", "+61422222222"]);
    expect(asked.find((a) => a.to === "+61422222222")!.body).toBe("Foodpac: Hi Landline Cafe, 10% off\nhttps://shop.test/order\nReply STOP to opt out");
    expect((await messages(id)).every((m) => m.status === "sent" && m.providerId)).toBe(true);
  });

  it("is sent once, however many times it's asked for or run", async () => {
    const { id } = await make();
    expect((await make({ id })).n).toBeNull();
    await Promise.all([C.runCampaign(db, id), C.runCampaign(db, id)]);
    await C.runCampaign(db, id);
    expect(asked).toHaveLength(2);
  });

  it("is refused at night, without anyone to send to, or not set up", async () => {
    await expect(make({}, NIGHT)).rejects.toThrow(/8am and 8pm/);
    await expect(make({ customerIds: [ids["Never Agreed"], ids.Stopped] })).rejects.toThrow(/agreed to texts/);
    vi.stubEnv("TWILIO_FROM", "");
    await expect(make()).rejects.toThrow(/set up/);
  });

  it("stops at a problem every text would have, keeps them queued, and continues once it's fixed", async () => {
    answer = () => ({ status: 401, body: { code: 20003, message: "Authenticate" } });
    const { id } = await make();
    expect(await C.runCampaign(db, id)).toBe(0);
    expect((await C.listCampaigns(db))[0]).toMatchObject({ queued: 2, sent: 0, error: expect.stringContaining("TWILIO_AUTH_TOKEN") });
    answer = ok;
    expect(await C.runCampaign(db, id)).toBe(0);
    await C.resumeCampaign(db, id);
    expect(await C.runCampaign(db, id)).toBe(2);
  });

  it("never sends again what may have gone", async () => {
    answer = (to) => (to === "+61411111111" ? "timeout" : ok());
    const { id } = await make();
    await C.runCampaign(db, id);
    await C.resumeCampaign(db, id);
    await C.runCampaign(db, id);
    expect(asked).toHaveLength(2);
    expect((await C.listCampaigns(db))[0]).toMatchObject({ sent: 1, failed: 1, problems: [{ phone: "+61411111111" }] });
  });

  it("skips someone who opts out after it was queued, and remembers the network's own opt-outs", async () => {
    answer = (to) => (to === "+61422222222" ? { status: 400, body: { code: 21610 } } : ok());
    const { id } = await make();
    await C.optOut(db, "+61411111111", "link");
    await C.runCampaign(db, id);
    expect(asked.map((a) => a.to)).toEqual(["+61422222222"]);
    expect((await C.listCampaigns(db))[0]).toMatchObject({ sent: 0, skipped: 2 });
    await expect(make()).rejects.toThrow(/agreed to texts/);
  });

  it("stopped by the office, sends no more", async () => {
    const { id } = await make();
    await C.stopCampaign(db, id);
    expect(await C.runCampaign(db, id)).toBe(0);
  });

  it("from a name carries a link that stops texts to that number", async () => {
    vi.stubEnv("TWILIO_FROM", "Foodpac");
    const { id } = await make();
    await C.runCampaign(db, id);
    const code = asked[0].body.match(/Opt out https:\/\/shop\.test\/s\/([a-z0-9]+)$/)![1];
    expect(await C.optOutByCode(db, code)).toEqual({ phone: asked[0].to, done: false });
    await C.optOut(db, asked[0].to, "link");
    expect((await C.optOutByCode(db, code))?.done).toBe(true);
    expect(await C.optOutByCode(db, "zzzzzzzzz")).toBeNull();
  });
});

describe("what comes back", () => {
  it("delivery reports settle each text, and a late one doesn't undo a delivery", async () => {
    const { id } = await make();
    await C.runCampaign(db, id);
    const m = asked[0].callback!.match(/^https:\/\/shop\.test\/api\/sms\/status\?m=(.+)$/)![1];
    await C.deliveryReport(db, m, { MessageStatus: "delivered" });
    await C.deliveryReport(db, m, { MessageStatus: "sent" });
    await C.deliveryReport(db, m, { MessageStatus: "failed", ErrorCode: "30003" });
    expect((await C.listCampaigns(db))[0]).toMatchObject({ sent: 2, delivered: 1, failed: 0 });
  });

  it("STOP and START take effect, other replies go to the office, each once", async () => {
    await C.receiveReply(db, { providerId: "SM1", from: "+61411111111", body: "Stop" });
    expect((await C.smsContacts(db)).find((c) => c.name === "Yes Cafe")).toMatchObject({ optedOut: true });
    await C.receiveReply(db, { providerId: "SM2", from: "+61411111111", body: "START" });
    expect((await C.smsContacts(db)).find((c) => c.name === "Yes Cafe")).toMatchObject({ optedOut: false });
    for (let i = 0; i < 2; i++) await C.receiveReply(db, { providerId: "SM3", from: "+61422222222", body: "2 cartons of cups please" });
    expect(mail.sent.map((m) => m.subject)).toEqual(["Text from Landline Cafe"]);
    expect(await C.listReplies(db)).toHaveLength(3);
  });

  it("counts only when Twilio signed it", async () => {
    const fields = { Body: "STOP", From: "+61411111111", MessageSid: "SM9" };
    const url = "https://shop.test/api/sms/inbound";
    const sign = (token: string) => createHmac("sha1", token).update(url + Object.entries(fields).sort().map(([k, v]) => k + v).join("")).digest("base64");
    const req = (sig?: string) => new Request(url, { method: "POST", body: new URLSearchParams(fields), headers: sig ? { "x-twilio-signature": sig } : {} });
    expect(await readTwilio(req(sign("secret")), "inbound")).toEqual(fields);
    expect(await readTwilio(req(sign("guess")), "inbound")).toBeNull();
    expect(await readTwilio(req(), "inbound")).toBeNull();
  });
});

describe("agreeing", () => {
  it("keeps when and how they first agreed, and the customer can stop and start on their profile", async () => {
    expect(await C.recordConsent(db, [ids["Yes Cafe"], ids["Never Agreed"]], true, "office", null)).toBe(1);
    await C.setOwnTexts(db, ids["Yes Cafe"], false, "");
    expect((await C.smsContacts(db)).find((c) => c.name === "Yes Cafe")).toMatchObject({ consentAt: null, optedOut: true });
    await C.setOwnTexts(db, ids["Yes Cafe"], true, "0411 111 111");
    expect((await C.smsContacts(db)).find((c) => c.name === "Yes Cafe")).toMatchObject({ consentVia: "portal", optedOut: false });
    await expect(C.setOwnTexts(db, ids["Yes Cafe"], true, "07 3341 0520")).rejects.toThrow(/mobile/);
  });

  it("can't be done for a number that said stop from its own phone, or someone else's that opted out", async () => {
    await expect(C.setOwnTexts(db, ids.Stopped, true, "0455 555 555")).rejects.toThrow(/START/);
    await C.optOut(db, "+61422222222", "link");
    await expect(C.setOwnTexts(db, ids["Yes Cafe"], true, "0422 222 222")).rejects.toThrow(/opted out/);
    await C.recordConsent(db, [ids.Stopped], true, "office", null);
    expect((await C.smsContacts(db)).find((c) => c.name === "Stopped")).toMatchObject({ optedOut: true });
  });
});

describe("automatic reorder texts", () => {
  // Orders every 7 days, the last 7 days ago.
  const regular = async (id: string) => {
    const today = todayIn("Australia/Brisbane");
    for (const d of [28, 21, 14, 7]) await db.insert(orders).values({ orderNumber: `P-${id}-${d}`, customerId: id, deliveryDate: shiftDate(today, -d), address: "x" });
  };
  it("go once per gap to regulars who agreed, in the customer's language, only when switched on", async () => {
    await regular(ids["Yes Cafe"]);
    await regular(ids["Landline Cafe"]);
    await regular(ids["Never Agreed"]);
    await regular(ids.Stopped);
    await db.insert(users).values({ email: "a@x.test", name: "A", role: "customer", customerId: ids["Landline Cafe"], passwordHash: "x", locale: "zh" });
    const now = new Date();
    const daytime = new Date(`${todayIn("Australia/Brisbane", now)}T00:00:00Z`); // 10am in Brisbane
    expect(await C.sendReorderTexts(db, daytime)).toEqual({ sent: 0, due: 0 });
    await db.update(settings).set({ restockTexts: true });
    expect((await C.sendReorderTexts(db, daytime)).sent).toBe(2);
    expect(asked.find((a) => a.to === "+61411111111")!.body).toMatch(/^Foodpac: Hi Yes Cafe, time to restock\? Order by 2:00pm for .+ delivery:\nhttps:\/\/shop\.test\/order\nReply STOP to opt out$/);
    expect(asked.find((a) => a.to === "+61422222222")!.body).toMatch(/^Foodpac：Landline Cafe您好[^]+\n回复STOP退订$/);
    expect((await C.sendReorderTexts(db, daytime)).sent).toBe(0);
    expect(asked).toHaveLength(2);
  });
});
