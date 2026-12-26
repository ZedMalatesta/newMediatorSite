import type { Env } from "./env";
import type { Submission } from "./validate";

export type Channel = "telegram" | "email";

export type StoredSubmission = {
  id: string;
  kind: string;
  data: string;
  received_at: string;
  page: string;
  telegram_sent_at: string | null;
  email_sent_at: string | null;
};

const SENT_COLUMN: Record<Channel, string> = {
  telegram: "telegram_sent_at",
  email: "email_sent_at",
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many overdue notifications one scheduled run sends. */
const RETRY_BATCH = 20;

export async function store(env: Env, { kind, data }: Submission, now: Date): Promise<StoredSubmission> {
  const row: StoredSubmission = {
    id: crypto.randomUUID(),
    kind,
    data: JSON.stringify(data),
    received_at: now.toISOString(),
    page: data.page ?? "",
    telegram_sent_at: null,
    email_sent_at: null,
  };

  await env.DB.prepare(
    "INSERT INTO submissions (id, kind, data, received_at, page, policy_version) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(row.id, row.kind, row.data, row.received_at, row.page, env.POLICY_VERSION).run();

  return row;
}

export const markSent = (env: Env, id: string, channel: Channel, now: Date): Promise<unknown> =>
  env.DB.prepare(`UPDATE submissions SET ${SENT_COLUMN[channel]} = ? WHERE id = ?`)
    .bind(now.toISOString(), id).run();

/**
 * Requests some channel has not accepted, oldest first. The last minute is
 * left out: those are still being sent by the request that stored them.
 */
export async function findUnsent(env: Env, channels: Channel[], now: Date): Promise<StoredSubmission[]> {
  if (channels.length === 0) return [];

  const unsent = channels.map((channel) => `${SENT_COLUMN[channel]} IS NULL`).join(" OR ");
  const { results } = await env.DB.prepare(
    `SELECT * FROM submissions WHERE received_at < ? AND (${unsent}) ORDER BY received_at LIMIT ${RETRY_BATCH}`,
  ).bind(new Date(now.getTime() - 60_000).toISOString()).all<StoredSubmission>();

  return results;
}

/** Deletes requests past the retention period; without one set, nothing. */
export async function deleteExpired(env: Env, now: Date): Promise<void> {
  const days = Number(env.RETENTION_DAYS);
  if (!Number.isInteger(days) || days <= 0) return;

  await env.DB.prepare("DELETE FROM submissions WHERE received_at < ?")
    .bind(new Date(now.getTime() - days * DAY_MS).toISOString()).run();
}
