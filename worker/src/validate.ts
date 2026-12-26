import { validateContactFields, type FieldErrors } from "../../app/lib/validateForm";
import { HONEYPOT, type FormKind } from "../../app/lib/submitForm";

/** A request with everything unexpected taken out. */
export type Submission = {
  kind: FormKind;
  data: Record<string, string>;
  turnstileToken: string;
  /** The hidden field was filled in: a bot, which is told nothing. */
  isBot: boolean;
};

const KINDS: readonly string[] = ["registration", "lead", "newsletter"] satisfies FormKind[];

/** The longest live form asks 12 questions; this leaves room without inviting abuse. */
const MAX_FIELDS = 40;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads a request body, or null when it is not one of the site's forms. */
export function readSubmission(body: unknown): Submission | null {
  if (!isRecord(body) || !isRecord(body.data)) return null;
  if (typeof body.kind !== "string" || !KINDS.includes(body.kind)) return null;

  const entries = Object.entries(body.data);
  if (entries.length > MAX_FIELDS) return null;
  if (!entries.every((entry): entry is [string, string] => typeof entry[1] === "string")) return null;

  const { [HONEYPOT]: trap, ...data } = Object.fromEntries(entries);

  return {
    kind: body.kind as FormKind,
    data,
    turnstileToken: typeof body.turnstileToken === "string" ? body.turnstileToken : "",
    isBot: Boolean(trap?.trim()),
  };
}

/**
 * The browser's own rules again (B2), from the same file, plus consent, which
 * every kind needs. A newsletter sign-up asks for an e-mail only. /club and
 * /lectures ask for the name in two parts, under other keys.
 */
export function validateSubmission({ kind, data }: Submission): FieldErrors {
  const name = data.name?.trim() || data.firstname || (kind === "newsletter" ? data.email : "");
  const errors = validateContactFields({ ...data, name });

  if (kind === "newsletter" && !data.email?.trim()) errors.email = "Укажите email";
  if (data.consent !== "yes") errors.consent = "Подтвердите согласие на обработку данных";

  return errors;
}
