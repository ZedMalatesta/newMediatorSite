# The forms API

A Cloudflare Worker that takes every form on the site: registrations, the
contact and footer forms, the newsletter sign-up and the cart's order request.
It stores each one in a database, then tells the office on Telegram and by
e-mail. The rules it keeps are in
[the backend specification](../specifications/backend-specification.md),
section 4.

Until it is deployed and the two variables in step 6 are set, the forms tell
visitors they are not connected and point to Telegram and e-mail.

## Decide first

| What | Where it goes |
|------|---------------|
| The Telegram chat that receives requests | `TELEGRAM_CHAT_ID` |
| The e-mail address that receives them | `OFFICE_EMAIL` |
| Whether the data may be kept with Cloudflare, outside Belarus | ask the legal adviser before launch |
| How many days a request is kept | `RETENTION_DAYS` in `wrangler.toml` |

## Set up

Everything below runs in this folder, with a free Cloudflare account.

1. Sign in and create the database, then put the id it prints in
   `wrangler.toml` as `database_id`:

   ```sh
   pnpm dlx wrangler@4 login
   pnpm dlx wrangler@4 d1 create mediatorok-forms
   ```

2. Create its table:

   ```sh
   pnpm dlx wrangler@4 d1 migrations apply mediatorok-forms --remote
   ```

3. In the Cloudflare dashboard, under Turnstile, add a widget for
   `zedmalatesta.github.io` (and later the site's own domain). It gives a site
   key, which is public, and a secret.

4. Set the secrets. Each command asks for the value:

   ```sh
   pnpm dlx wrangler@4 secret put TURNSTILE_SECRET
   pnpm dlx wrangler@4 secret put TELEGRAM_BOT_TOKEN   # from @BotFather
   pnpm dlx wrangler@4 secret put TELEGRAM_CHAT_ID
   pnpm dlx wrangler@4 secret put RESEND_API_KEY       # from resend.com
   pnpm dlx wrangler@4 secret put MAIL_FROM            # on a domain verified there
   pnpm dlx wrangler@4 secret put OFFICE_EMAIL
   ```

   Without `TURNSTILE_SECRET` the API refuses everything. Telegram and e-mail
   are each optional: requests wait in the database for a channel added later.

5. Deploy. It prints the address of the API:

   ```sh
   pnpm dlx wrangler@4 deploy
   ```

6. On GitHub, in the repository's **Settings → Secrets and variables → Actions
   → Variables**, add both, then run the "Check and deploy" workflow:

   | Variable | Value |
   |----------|-------|
   | `NEXT_PUBLIC_FORM_ENDPOINT` | the API's address |
   | `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | the widget's site key |

7. Send each kind of form from the staging site and see it arrive.

At launch, add the site's domain to `ALLOWED_ORIGINS` and to the Turnstile
widget, and deploy again.

## Looking after it

- **Read the requests:**
  `pnpm dlx wrangler@4 d1 execute mediatorok-forms --remote --command "SELECT received_at, kind, data FROM submissions ORDER BY received_at DESC LIMIT 20"`
- **A notification that failed** is sent again every 15 minutes. Failures are
  in the Worker's logs by request id; the logs never hold what a visitor wrote.
- **When the privacy policy changes,** change `POLICY_VERSION`: it is stored
  with each consent.
- **Newsletter sign-ups** go to the office like any other request until a
  mailing service is chosen (backend specification, D3).

## Tests

`pnpm test` at the repository root runs them, on a real SQLite database with
the real migration (`test/worker/`).
