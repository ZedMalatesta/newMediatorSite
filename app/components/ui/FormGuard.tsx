"use client";

import { useEffect, useRef, useState } from "react";
import { HONEYPOT, turnstileSiteKey } from "@lib/submitForm";

type TurnstileApi = {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let loading: Promise<void> | undefined;

/** Loads Cloudflare's script once, however many forms the page has. */
function loadTurnstile(): Promise<void> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      // The next form to need it tries again.
      loading = undefined;
      script.remove();
      reject(new Error("Turnstile did not load"));
    };
    document.head.append(script);
  });
  return loading;
}

type Props = {
  theme: "dark" | "light";
  /** A send has ended, either way. A token works once, so a new one is needed. */
  isSent: boolean;
};

/**
 * What keeps bots out of a form: a field only they fill in, and Cloudflare's
 * Turnstile, whose widget adds its token to the form as a hidden input.
 *
 * There is a form at the foot of every page, so the widget waits until the
 * visitor starts filling this one in: nobody else is sent to a third party.
 */
export default function FormGuard({ theme, isSent }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | undefined>(undefined);
  const [isStarted, setStarted] = useState(false);
  const siteKey = turnstileSiteKey();

  useEffect(() => {
    const form = box.current?.closest("form");
    if (!siteKey || !form) return;

    const start = () => setStarted(true);
    form.addEventListener("focusin", start, { once: true });
    return () => form.removeEventListener("focusin", start);
  }, [siteKey]);

  useEffect(() => {
    if (!siteKey || !isStarted) return;
    let isGone = false;

    loadTurnstile().then(() => {
      if (isGone || !box.current) return;
      widget.current = window.turnstile?.render(box.current, {
        sitekey: siteKey,
        theme,
        language: "ru",
        size: "flexible",
        // Seen only when Cloudflare wants the visitor to do something.
        appearance: "interaction-only",
      });
    }, () => undefined);

    return () => {
      isGone = true;
      if (widget.current) window.turnstile?.remove(widget.current);
      widget.current = undefined;
    };
  }, [siteKey, isStarted, theme]);

  useEffect(() => {
    if (isSent && widget.current) window.turnstile?.reset(widget.current);
  }, [isSent]);

  return (
    <>
      <div ref={box} />
      <input
        type="text"
        name={HONEYPOT}
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="hidden"
      />
    </>
  );
}
