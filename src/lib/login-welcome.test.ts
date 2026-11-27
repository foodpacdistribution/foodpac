import { afterEach, describe, expect, it, vi } from "vitest";
import { SITE } from "@/app/(site)/site-info";
import { sendEmailBatch } from "./email";
import { loginWelcomeEmail } from "./notify";

vi.mock("server-only", () => ({}));

// Customers given a login by the office are emailed where to sign in, with what.

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("loginWelcomeEmail", () => {
  it("gives the login, the starting password and the sign-in link, in English and Chinese", () => {
    const m = loginWelcomeEmail(SITE, { name: "Sushi <Mica>", email: "mica@example.com" }, "12345678");
    expect(m.to).toBe("mica@example.com");
    expect(m.text).toContain("Email: mica@example.com");
    expect(m.text).toContain("Starting password: 12345678");
    expect(m.text).toContain("/login");
    expect(m.text).toContain("初始密码：12345678");
    // The business name is escaped in the page.
    expect(m.html).toContain("Sushi &lt;Mica&gt;");
    expect(m.html).not.toContain("<Mica>");
  });
});

describe("sendEmailBatch", () => {
  it("sends 100 a request and reports the addresses of a refused request", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const calls: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const n = (JSON.parse(String(init.body)) as unknown[]).length;
        calls.push(n);
        return calls.length === 3 ? new Response(JSON.stringify({ message: "Too many" }), { status: 429 }) : new Response(JSON.stringify({ data: [] }), { status: 200 });
      }),
    );
    const msgs = Array.from({ length: 250 }, (_, i) => ({ to: `c${i}@x.test`, subject: "Hi", html: "<p>Hi</p>", text: "Hi" }));
    const r = await sendEmailBatch(msgs, { pauseMs: 0 });
    expect(calls).toEqual([100, 100, 50]);
    expect(r.sent).toBe(200);
    expect(r.failed).toHaveLength(50);
    expect(r.failed[0]).toMatchObject({ to: "c200@x.test" });
  });

  it("says nothing went when email isn't set up", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const r = await sendEmailBatch([{ to: "a@x.test", subject: "Hi", html: "", text: "" }]);
    expect(r).toMatchObject({ sent: 0, failed: [{ to: "a@x.test" }] });
  });
});
