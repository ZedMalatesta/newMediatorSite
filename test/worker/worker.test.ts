import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pageForms, type LiveFormField } from "@lib/pageForms";
import { HONEYPOT } from "@lib/submitForm";
import type { Database, Env, Statement } from "@/worker/src/env";
import worker from "@/worker/src/index";

/**
 * The Worker on a real SQLite database, which is what D1 is, with the real
 * migration. Only the services it calls out to are faked.
 */
const sqliteModule = process.getBuiltinModule("node:sqlite"); // Vite cannot import it for jsdom.
const ORIGIN = "https://zedmalatesta.github.io";

let sqlite: DatabaseSync;
let env: Env;
let pending: Promise<unknown>[];
/** Hosts that are down for a test. */
let down: Set<string>;
let calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[];

const d1 = (db: DatabaseSync): Database => ({
  prepare(sql) {
    let values: (string | number | null)[] = [];
    const statement: Statement = {
      bind(...given) { values = given; return statement; },
      async run() { return db.prepare(sql).run(...values); },
      async all<T>() { return { results: db.prepare(sql).all(...values) as T[] }; },
    };
    return statement;
  },
});

const lead = { name: "Анна", phone: "+375 29 123-45-67", consent: "yes", page: "/contacts" };

const send = async (body: unknown, init: RequestInit = {}): Promise<Response> => {
  const response = await worker.fetch(new Request("https://forms.example/", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...init,
    headers: { "CF-Connecting-IP": "10.0.0.1", ...(init.headers ?? { Origin: ORIGIN }) },
  }), env, { waitUntil: (promise) => { pending.push(promise); } });
  await Promise.all(pending);
  return response;
};

const sendLead = (data: object = {}, rest: object = {}) =>
  send({ kind: "lead", data: { ...lead, ...data }, turnstileToken: "good", ...rest });

const rows = () => sqlite.prepare("SELECT * FROM submissions").all() as Record<string, string | null>[];
const callsTo = (host: string) => calls.filter(({ url }) => url.includes(host));

beforeEach(() => {
  sqlite = new sqliteModule.DatabaseSync(":memory:");
  sqlite.exec(readFileSync("worker/migrations/0001_submissions.sql", "utf8"));
  pending = [];
  calls = [];
  down = new Set();
  env = {
    DB: d1(sqlite),
    RATE_LIMITER: { limit: async () => ({ success: true }) },
    ALLOWED_ORIGINS: `https://mediatorok.by, ${ORIGIN}`,
    POLICY_VERSION: "2026-10-24",
    TURNSTILE_SECRET: "secret",
    TELEGRAM_BOT_TOKEN: "bot-token",
    TELEGRAM_CHAT_ID: "42",
    RESEND_API_KEY: "resend-key",
    MAIL_FROM: "site@example.by",
    OFFICE_EMAIL: "office@example.by",
  };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    calls.push({ url: String(url), body, headers: init?.headers as Record<string, string> });
    if ([...down].some((host) => String(url).includes(host))) return new Response("down", { status: 500 });
    if (String(url).includes("siteverify")) return Response.json({ success: body.response === "good" });
    return Response.json({ ok: true });
  });
});

afterEach(() => {
  vi.useRealTimers();
  sqlite.close();
});

describe("a form request", () => {
  it("is stored with its consent, then sent to the office", async () => {
    const response = await sendLead({ comment: "Нужен <b>медиатор</b>" });

    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(rows()).toMatchObject([{ kind: "lead", page: "/contacts", policy_version: "2026-10-24" }]);
    expect(rows()[0].telegram_sent_at).not.toBeNull();
    expect(rows()[0].email_sent_at).not.toBeNull();

    const text = "Новая заявка\n\nИмя: Анна\nТелефон: +375 29 123-45-67\nСтраница: /contacts\nКомментарий: Нужен <b>медиатор</b>";
    expect(callsTo("api.telegram.org")[0].body).toMatchObject({ chat_id: "42", text });
    expect(callsTo("api.telegram.org")[0].body).not.toHaveProperty("parse_mode");
    expect(callsTo("api.resend.com")[0].body).toMatchObject({ to: ["office@example.by"], text });
  });

  it("succeeds when both notifications fail, and is sent by a later run", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T10:00:00Z") });
    down.add("api.telegram.org").add("api.resend.com");
    expect((await sendLead()).status).toBe(200);
    expect(rows()).toMatchObject([{ telegram_sent_at: null, email_sent_at: null }]);

    down.delete("api.telegram.org");
    vi.setSystemTime(new Date("2026-12-26T10:15:00Z"));
    await worker.scheduled(null, env);
    expect(rows()).toMatchObject([{ telegram_sent_at: "2026-12-26T10:15:00.000Z", email_sent_at: null }]);

    // The channel that has it is not told twice.
    down.clear();
    await worker.scheduled(null, env);
    expect(rows()[0].email_sent_at).not.toBeNull();
    expect(callsTo("api.telegram.org")).toHaveLength(2);

    await worker.scheduled(null, env);
    expect(callsTo("api.resend.com")).toHaveLength(3);
  });

  it("waits for a channel that is set up later", async () => {
    const { TELEGRAM_BOT_TOKEN, ...rest } = env;
    env = { ...rest, RESEND_API_KEY: undefined };
    expect((await sendLead()).status).toBe(200);
    await worker.scheduled(null, env);
    expect(rows()[0].telegram_sent_at).toBeNull();

    env = { ...env, TELEGRAM_BOT_TOKEN };
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 120_000 });
    await worker.scheduled(null, env);
    expect(rows()[0].telegram_sent_at).not.toBeNull();
  });

  it("is a failure when it could not be stored", async () => {
    sqlite.exec("DROP TABLE submissions");
    expect((await sendLead()).status).toBe(500);
    expect(callsTo("api.telegram.org")).toHaveLength(0);
  });

  it("keeps what visitors wrote out of the logs", async () => {
    down.add("api.telegram.org");
    await sendLead();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("Анна");
  });
});

describe("every form on the site", () => {
  const answer = ({ kind, options }: LiveFormField): string =>
    ({ email: "anna@example.by", phone: "+375291234567" } as Record<string, string>)[kind] ?? options?.[0] ?? "Анна";

  it.each(Object.entries(pageForms))("is accepted from /%s", async (page, forms) => {
    for (const form of forms) {
      const data = Object.fromEntries(form.fields.map((field) => [field.key, answer(field)]));
      const response = await send({
        kind: "registration", data: { ...data, consent: "yes", page: `/${page}` }, turnstileToken: "good",
      });
      expect(await response.json()).toEqual({ ok: true });
    }
  });

  it("is accepted from the newsletter, which asks for an e-mail only", async () => {
    const response = await send({
      kind: "newsletter", data: { email: "anna@example.by", consent: "yes" }, turnstileToken: "good",
    });
    expect(response.status).toBe(200);
  });
});

describe("what is refused", () => {
  it.each([
    ["no name", { name: " " }, "name"],
    ["no way to reply", { phone: "" }, "contact"],
    ["a wrong phone", { phone: "12" }, "phone"],
    ["a wrong e-mail", { email: "nope" }, "email"],
    ["no consent", { consent: "no" }, "consent"],
  ])("%s", async (_, data, field) => {
    const response = await sendLead(data);
    expect(response.status).toBe(422);
    expect((await response.json()).fields).toHaveProperty(field);
    expect(rows()).toEqual([]);
  });

  it("a newsletter sign-up without an e-mail", async () => {
    expect((await sendLead({}, { kind: "newsletter" })).status).toBe(422);
  });

  it.each([
    ["not JSON", "{"],
    ["an unknown kind", { kind: "order", data: lead }],
    ["no data", { kind: "lead" }],
    ["an answer that is not text", { kind: "lead", data: { name: { a: 1 } } }],
    ["a flood of fields", { kind: "lead", data: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`f${i}`, "x"])) }],
  ])("%s", async (_, body) => {
    expect((await send(body)).status).toBe(400);
  });

  it("a request over 16 KB, whether or not it says so", async () => {
    const big = "я".repeat(9000);
    expect((await sendLead({ comment: big })).status).toBe(413);
    expect((await send("{}", { headers: { Origin: ORIGIN, "Content-Length": "20000" } })).status).toBe(413);
  });

  it("another site, with or without an Origin", async () => {
    expect((await send({}, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
    expect((await send({}, { headers: {} })).status).toBe(403);
  });

  it.each([["a failed check", "bad"], ["no token", undefined]])("%s", async (_, turnstileToken) => {
    expect((await sendLead({}, { turnstileToken })).status).toBe(403);
    expect(rows()).toEqual([]);
  });

  it("too many requests from one address", async () => {
    env.RATE_LIMITER.limit = async () => ({ success: false });
    expect((await sendLead()).status).toBe(429);
  });

  it("everything, until the bot check is set up", async () => {
    env.TURNSTILE_SECRET = undefined;
    expect((await sendLead()).status).toBe(503);
  });

  it("other methods", async () => {
    expect((await send(undefined, { method: "PUT", body: "{}" })).status).toBe(405);
  });
});

it("lets a bot that fills in the hidden field think it got through", async () => {
  expect((await sendLead({ [HONEYPOT]: "casino" })).status).toBe(200);
  expect(rows()).toEqual([]);
  expect(calls).toEqual([]);
});

it("answers the browser's preflight", async () => {
  const response = await worker.fetch(
    new Request("https://forms.example/", { method: "OPTIONS", headers: { Origin: ORIGIN } }),
    env,
    { waitUntil: () => undefined },
  );
  expect(response.status).toBe(204);
  expect(response.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
});

describe("retention", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    await sendLead();
    vi.setSystemTime(new Date("2026-04-02T00:00:00Z"));
    await sendLead();
  });

  it("deletes requests past the period", async () => {
    await worker.scheduled(null, { ...env, RETENTION_DAYS: "90" });
    expect(rows().map(({ received_at }) => received_at)).toEqual(["2026-04-02T00:00:00.000Z"]);
  });

  it.each(["", "0", "soon", undefined])("deletes nothing when the period is %j", async (RETENTION_DAYS) => {
    await worker.scheduled(null, { ...env, RETENTION_DAYS });
    expect(rows()).toHaveLength(2);
  });
});
