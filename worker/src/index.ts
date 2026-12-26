import type { Context, Env } from "./env";
import { channelsFor, notify } from "./notify";
import { deleteExpired, findUnsent, store } from "./store";
import { readSubmission, validateSubmission } from "./validate";

/**
 * The forms API (backend specification, section 4). It takes every form on
 * the site, stores the request, then tells the office.
 */
const MAX_BYTES = 16 * 1024;

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const isAllowed = (env: Env, origin: string): boolean =>
  env.ALLOWED_ORIGINS.split(",").map((allowed) => allowed.trim()).includes(origin);

const reply = (origin: string, status: number, body?: object): Response =>
  new Response(body ? JSON.stringify(body) : null, {
    status,
    headers: {
      "Access-Control-Allow-Origin": origin,
      Vary: "Origin",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
  });

/** Asks Cloudflare whether the token came from a person on our own page. */
async function passesTurnstile(env: Env, token: string, ip: string): Promise<boolean> {
  if (!token) return false;

  const response = await fetch(SITEVERIFY, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip }),
  });

  return response.ok && (await response.json() as { success?: boolean }).success === true;
}

/** The body as JSON; null when it is too large or not JSON. */
async function readBody(request: Request): Promise<{ tooLarge: boolean; body: unknown }> {
  if (Number(request.headers.get("Content-Length")) > MAX_BYTES) return { tooLarge: true, body: null };

  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) return { tooLarge: true, body: null };

  try {
    return { tooLarge: false, body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { tooLarge: false, body: null };
  }
}

async function handle(request: Request, env: Env, ctx: Context): Promise<Response> {
  const origin = request.headers.get("Origin") ?? "";
  if (!isAllowed(env, origin)) return new Response(null, { status: 403 });

  if (request.method === "OPTIONS") {
    const preflight = reply(origin, 204);
    preflight.headers.set("Access-Control-Allow-Methods", "POST");
    preflight.headers.set("Access-Control-Allow-Headers", "Content-Type");
    preflight.headers.set("Access-Control-Max-Age", "86400");
    return preflight;
  }
  if (request.method !== "POST") return reply(origin, 405);

  // Unprotected, the form would be an open inbox (B3): better plainly broken.
  if (!env.TURNSTILE_SECRET) {
    console.error("TURNSTILE_SECRET is not set; refusing every request");
    return reply(origin, 503, { error: "notConfigured" });
  }

  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!(await env.RATE_LIMITER.limit({ key: ip })).success) return reply(origin, 429, { error: "tooMany" });

  const { tooLarge, body } = await readBody(request);
  if (tooLarge) return reply(origin, 413, { error: "tooLarge" });

  const submission = readSubmission(body);
  if (!submission) return reply(origin, 400, { error: "malformed" });

  // Answered like any other, so whoever wrote the bot learns nothing.
  if (submission.isBot) return reply(origin, 200, { ok: true });

  const errors = validateSubmission(submission);
  if (Object.keys(errors).length > 0) return reply(origin, 422, { error: "invalid", fields: errors });

  if (!(await passesTurnstile(env, submission.turnstileToken, ip))) {
    return reply(origin, 403, { error: "notVerified" });
  }

  const now = new Date();
  const row = await store(env, submission, now);
  ctx.waitUntil(notify(env, row, now));

  return reply(origin, 200, { ok: true });
}

const worker = {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    try {
      return await handle(request, env, ctx);
    } catch (error) {
      // Not stored, so not a success: the visitor is told to try again.
      console.error(`request failed: ${error instanceof Error ? error.message : "unknown error"}`);
      return reply(request.headers.get("Origin") ?? "", 500, { error: "failed" });
    }
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    const now = new Date();

    await deleteExpired(env, now);
    for (const row of await findUnsent(env, channelsFor(env), now)) await notify(env, row, now);
  },
};

export default worker;
