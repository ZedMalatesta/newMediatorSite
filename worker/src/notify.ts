import type { Env } from "./env";
import { markSent, type Channel, type StoredSubmission } from "./store";

const TITLES: Record<string, string> = {
  registration: "Новая регистрация",
  lead: "Новая заявка",
  newsletter: "Подписка на рассылку",
};

/** Questions whose key is not already the question's own wording. */
const LABELS: Record<string, string> = {
  name: "Имя",
  firstname: "Имя",
  lastname: "Фамилия",
  email: "E-mail",
  phone: "Телефон",
  comment: "Комментарий",
  form: "Форма",
  page: "Страница",
  order: "Заказ",
  orderTotalByn: "Сумма, BYN",
};

/** Telegram refuses longer messages; the whole request is in the database. */
const TELEGRAM_LIMIT = 4096;

const titleOf = ({ kind }: StoredSubmission): string => TITLES[kind] ?? kind;

export function describe(row: StoredSubmission): string {
  const answers = Object.entries(JSON.parse(row.data) as Record<string, string>)
    .filter(([key, value]) => key !== "consent" && value.trim())
    .map(([key, value]) => `${LABELS[key] ?? key}: ${value}`);

  return [titleOf(row), "", ...answers].join("\n");
}

async function post(url: string, body: object, headers: Record<string, string> = {}): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`answered ${response.status}`);
}

type Sender = (row: StoredSubmission) => Promise<void>;

/** The channels that are set up. A request waits for one that is added later. */
function sendersFor(env: Env): [Channel, Sender][] {
  const senders: [Channel, Sender][] = [];
  const { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, RESEND_API_KEY, MAIL_FROM, OFFICE_EMAIL } = env;

  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    senders.push(["telegram", (row) =>
      // No parse_mode: what visitors type is shown as typed, never as markup.
      post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        chat_id: TELEGRAM_CHAT_ID,
        text: describe(row).slice(0, TELEGRAM_LIMIT),
        link_preview_options: { is_disabled: true },
      })]);
  }

  if (RESEND_API_KEY && MAIL_FROM && OFFICE_EMAIL) {
    senders.push(["email", (row) =>
      post("https://api.resend.com/emails", {
        from: MAIL_FROM,
        to: [OFFICE_EMAIL],
        subject: `${titleOf(row)} с сайта`,
        text: describe(row),
      }, {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        // A retry after a lost answer is not a second e-mail.
        "Idempotency-Key": row.id,
      })]);
  }

  return senders;
}

export const channelsFor = (env: Env): Channel[] => sendersFor(env).map(([channel]) => channel);

/**
 * Tells every channel that has not heard yet. One failing holds up neither
 * the other nor the visitor: the row stays unsent and the next scheduled run
 * tries again. The log names the request, never what is in it.
 */
export async function notify(env: Env, row: StoredSubmission, now: Date): Promise<void> {
  const sentAt = { telegram: row.telegram_sent_at, email: row.email_sent_at };

  await Promise.all(sendersFor(env).filter(([channel]) => !sentAt[channel]).map(async ([channel, send]) => {
    try {
      await send(row);
      await markSent(env, row.id, channel, now);
    } catch (error) {
      console.error(`${channel} failed for ${row.id}: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }));
}
