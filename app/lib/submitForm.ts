/**
 * Form transport — spec §9 / blocker 1.
 *
 * Tilda handled submissions for three separate forms. Here they go to the
 * forms API in worker/. Where it is deployed is configuration: set
 * NEXT_PUBLIC_FORM_ENDPOINT and every form on the site starts delivering.
 */
export type FormKind = "registration" | "lead" | "newsletter";

export class FormNotConfiguredError extends Error {
  constructor() {
    super("NEXT_PUBLIC_FORM_ENDPOINT is not set");
    this.name = "FormNotConfiguredError";
  }
}

/** The bot check has not finished, or did not pass. */
export class FormNotVerifiedError extends Error {
  constructor() {
    super("No Turnstile token");
    this.name = "FormNotVerifiedError";
  }
}

/**
 * A field people never see, so only a bot fills it in. The name means nothing
 * on purpose: a browser would autofill one like "website" for a real visitor,
 * and their request would be thrown away. The API reads the same name.
 */
export const HONEYPOT = "leave_empty";

/** The name Turnstile's widget gives the hidden input holding its token. */
const TURNSTILE_FIELD = "cf-turnstile-response";

export const turnstileSiteKey = (): string | undefined =>
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || undefined;

export const formEndpoint = (): string | undefined =>
  process.env.NEXT_PUBLIC_FORM_ENDPOINT || undefined;

export async function submitForm(
  kind: FormKind,
  { [TURNSTILE_FIELD]: turnstileToken, ...data }: Record<string, string>,
): Promise<void> {
  const endpoint = formEndpoint();
  if (!endpoint) throw new FormNotConfiguredError();
  if (turnstileSiteKey() && !turnstileToken) throw new FormNotVerifiedError();

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, data, submittedAt: new Date().toISOString(), turnstileToken }),
  });

  if (!res.ok) throw new Error(`Submission failed (${res.status})`);
}

/** What to tell the visitor when sending failed. */
export function describeFailure(error: unknown): string {
  if (error instanceof FormNotConfiguredError) {
    return "Форма пока не подключена. Напишите нам, пожалуйста, в Telegram или на почту.";
  }
  if (error instanceof FormNotVerifiedError) {
    return "Идёт проверка, что вы не робот. Подождите пару секунд и отправьте ещё раз.";
  }
  return "Не удалось отправить заявку. Попробуйте ещё раз или свяжитесь с нами напрямую.";
}
