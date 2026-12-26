/**
 * What the Worker is given: bindings and variables from wrangler.toml, and
 * secrets set with `wrangler secret put`. Only the parts of Cloudflare's API
 * used here are described, so the site needs no extra types package.
 */
export interface Database {
  prepare(sql: string): Statement;
}

export interface Statement {
  bind(...values: (string | number | null)[]): Statement;
  run(): Promise<unknown>;
  all<T>(): Promise<{ results: T[] }>;
}

export interface Env {
  DB: Database;
  RATE_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ALLOWED_ORIGINS: string;
  POLICY_VERSION: string;
  RETENTION_DAYS?: string;
  TURNSTILE_SECRET?: string;
  /** Telegram: both, or the channel is off. */
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  /** E-mail through Resend: all three, or the channel is off. */
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
  OFFICE_EMAIL?: string;
}

export interface Context {
  waitUntil(promise: Promise<unknown>): void;
}
