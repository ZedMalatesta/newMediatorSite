import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { field } from "@lib/formFields";
import { HONEYPOT } from "@lib/submitForm";

const turnstile = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() };
const script = () => document.head.querySelector<HTMLScriptElement>('script[src*="turnstile"]');

/** A fresh copy each time: the module remembers that the script has loaded. */
async function renderForm() {
  vi.resetModules();
  const { default: SiteForm } = await import("@ui/SiteForm");
  return render(<SiteForm fields={[field.name(), field.email("Email", true)]} />);
}

/** Cloudflare's script arriving, and its widget putting a token in the form. */
async function passCheck() {
  turnstile.render.mockImplementation((box: HTMLElement) => {
    box.innerHTML = '<input type="hidden" name="cf-turnstile-response" value="token-1">';
    return "widget-1";
  });
  window.turnstile = turnstile;
  await act(async () => script()?.onload?.(new Event("load")));
}

async function fillIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Ваше имя"), "Анна");
  await user.type(screen.getByLabelText("Email"), "anna@example.by");
  await user.click(screen.getByRole("checkbox"));
}

const send = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Отправить" }));

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_FORM_ENDPOINT", "https://forms.example");
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "site-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  script()?.remove();
  delete window.turnstile;
});

describe("the bot check on a form", () => {
  it("loads nothing until the visitor starts filling the form in", async () => {
    const user = userEvent.setup();
    await renderForm();
    expect(script()).toBeNull();

    await user.click(screen.getByLabelText("Ваше имя"));
    expect(script()).not.toBeNull();
  });

  it("sends the token beside the answers, then asks for a new one", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    const user = userEvent.setup();
    await renderForm();
    await fillIn(user);
    await passCheck();
    await send(user);

    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(body.turnstileToken).toBe("token-1");
    expect(body.data).toMatchObject({ name: "Анна", [HONEYPOT]: "" });
    expect(body.data).not.toHaveProperty("cf-turnstile-response");
    expect(turnstile.reset).toHaveBeenCalledWith("widget-1");
  });

  it("asks the visitor to wait when the check has not finished", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const user = userEvent.setup();
    await renderForm();
    await fillIn(user);
    await send(user);

    expect(await screen.findByText(/Идёт проверка, что вы не робот/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("takes the widget away with the form", async () => {
    const user = userEvent.setup();
    const { unmount } = await renderForm();
    await user.click(screen.getByLabelText("Ваше имя"));
    await passCheck();
    unmount();
    expect(turnstile.remove).toHaveBeenCalledWith("widget-1");
  });

  it("tries the script again after it failed to load", async () => {
    const user = userEvent.setup();
    const { unmount } = await renderForm();
    await user.click(screen.getByLabelText("Ваше имя"));
    await act(async () => { script()?.dispatchEvent(new Event("error")); });
    expect(script()).toBeNull();
    unmount();

    await renderForm();
    await user.click(screen.getByLabelText("Ваше имя"));
    expect(script()).not.toBeNull();
  });
});
