# LendLoop

**Borrow what you need. Lend what you don't.**

A neighbourhood tool-lending board. Neighbours list tools, ask to borrow them for a date
range, approve or decline requests, and mark loans returned. n8n sends the notifications and
the overdue reminders.

Stack: Next.js 16 (App Router) · TypeScript · Clerk · Convex · n8n (self-hosted, Docker).

More detail: [design notes](docs/design.md) (security, data, failures, production,
trade-offs) and [what was tested](docs/verification.md).

- [What is built](#what-is-built)
- [Architecture](#architecture)
- [Diagrams](#diagrams)
- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [Security in brief](#security-in-brief)
- [Tests and checks](#tests-and-checks)

## What is built

| Brief | Where |
| --- | --- |
| Public page: name, tagline, available tools (name and category only), sign-in button | `app/page.tsx`, `tools.listPublic` |
| List a tool (name, category, condition, description); edit and delete your own | `app/(app)/listings`, `convex/tools.ts` |
| Request to borrow for a date range | `app/(app)/board`, `loans.request` |
| Approve or decline requests on your own tools | `app/(app)/incoming`, `loans.decide` |
| Mark a loan returned | `app/(app)/incoming`, `loans.markReturned` |
| All tools with availability, filter by category | `app/(app)/board`, `tools.list` |
| My listings, My requests, Incoming requests | `app/(app)/listings`, `requests`, `incoming` |
| Roles `admin` and `user`, enforced in Convex | `convex/lib/auth.ts`, every function in `convex/` |
| Admin: remove any listing, view all loans, mark a Trusted Lender | `app/(app)/admin`, `convex/admin.ts`, `tools.remove` |
| n8n workflow 1: request notification via signed webhook | `n8n/workflows/request-notification.json` |
| n8n workflow 2: daily overdue reminders with write-back | `n8n/workflows/overdue-reminders.json` |
| Error workflow so failures are visible | `n8n/workflows/error-handler.json`, Admin page |
| HMAC both ways, replay protection, idempotent write-backs | `convex/lib/hmac.ts`, `convex/http.ts`, `convex/automation.ts` |
| Bonus: automation activity on each loan ("Overdue reminder sent · 2 days ago") | `components/loan.tsx` |
| System design, sequences and workflows as PlantUML | `docs/diagrams/`, rendered in `docs/diagrams-svg/` |

## Architecture

![System design](docs/diagrams-svg/01-system-design.svg)

Next.js is UI only. Every call carries the Clerk JWT to Convex, which checks identity and
ownership in each function. Convex and n8n sign everything they send each other.

- **Request notification.** A mutation that creates a request or changes its status inserts
  an `outbox` row in the same transaction and schedules a delivery. The delivery signs the
  body and posts it to the n8n webhook. n8n verifies it, ignores an event id it has already
  handled, builds the message and answers 200. Convex then records "notification sent" on
  the loan, which the UI shows.
- **Overdue reminders.** Daily at 09:00 UTC, n8n asks Convex for approved loans past their
  end date and not yet reminded today, sends a reminder for each, and posts the result back.
  Convex stores one reminder per loan per day.
- **Error handler.** Both workflows name it as their error workflow. A failed run posts the
  workflow name, node and error message to Convex; the Admin page lists these next to any
  webhook deliveries that ran out of retries.
- **Sweeper.** Every five minutes a Convex cron re-queues deliveries still pending well past
  their due time (an attempt that died without recording a result).

Tables (`convex/schema.ts`):

| Table | Holds |
| --- | --- |
| `users` | First name, role, trusted flag, Clerk token identifier. Nothing else. |
| `tools` | A listing. |
| `loans` | A borrow request for its whole life: `pending` → `approved` → `returned`, or `declined` / `cancelled`. |
| `outbox` | Webhooks waiting to go to n8n: attempts, last error, next attempt due. |
| `automationEvents` | What automation did for a loan. A unique `key` per event makes writes idempotent. |
| `automationErrors` | Failed n8n runs, keyed on execution id. |
| `nonces` | Nonces of accepted n8n requests, for replay protection. Purged daily. |

```
app/                 pages (public landing; signed-in area under (app)/)
components/, lib/    UI pieces and small client helpers
convex/              schema, functions, HTTP endpoints; lib/ has auth, HMAC and date helpers
n8n/workflows/       the three workflow files n8n imports
n8n/code/            the JavaScript of each Code node, as reviewable source
scripts/             secret setup, workflow import, smoke test, secret scan, diagram viewer
test/                Vitest suites
docs/                design notes, test record, diagrams (PlantUML sources and SVGs)
```

## Diagrams

To pan and zoom, open `docs/diagrams.html` from a clone in any browser (double-click it, or
`open docs/diagrams.html` on macOS). It needs no server or network: drag to pan; zoom with
the wheel, a pinch, the buttons or the + and − keys; Reset fits the window.

GitHub shows the diagrams below as plain images and does not run that page. There, click a
diagram to open the full-size SVG and use the browser's zoom. GitHub opens links in the same
tab; Cmd-click (Ctrl-click on Windows and Linux) opens one in a new tab.

| Diagram | Shows |
| --- | --- |
| [System design](docs/diagrams-svg/01-system-design.svg) | The four parts, the trust boundary, and which secret each link uses |
| [Least privilege](docs/diagrams-svg/02-least-privilege.svg) | Who holds which secret and exactly what it opens |
| [Sign-in and an authorised call](docs/diagrams-svg/03-seq-sign-in-and-authorised-call.svg) | Clerk session, Convex verifying the token, each refusal in `loans.decide` |
| [Request notification](docs/diagrams-svg/04-seq-request-notification.svg) | Outbox, signed webhook, de-duplication, retries |
| [Overdue reminders](docs/diagrams-svg/05-seq-overdue-reminders.svg) | Signed fetch, nonce check, idempotent write-back |
| [Failure handling](docs/diagrams-svg/06-seq-failure-handling.svg) | Error workflow, exhausted retries, the stuck-delivery sweeper |
| [Workflow: request notification](docs/diagrams-svg/07-workflow-request-notification.svg) | The n8n nodes and their three endings |
| [Workflow: overdue reminders](docs/diagrams-svg/08-workflow-overdue-reminders.svg) | Schedule, fetch, remind, write back |
| [Workflow: error handler](docs/diagrams-svg/09-workflow-error-handler.svg) | What is reported and what happens if the report fails |
| [Loan lifecycle](docs/diagrams-svg/10-loan-lifecycle.svg) | Every status change and who is notified |

![Loan lifecycle](docs/diagrams-svg/10-loan-lifecycle.svg)

![Request notification sequence](docs/diagrams-svg/04-seq-request-notification.svg)

![Overdue reminders sequence](docs/diagrams-svg/05-seq-overdue-reminders.svg)

After editing a source in `docs/diagrams/`, render the SVGs and rebuild the viewer:

```bash
plantuml -tsvg -o ../diagrams-svg docs/diagrams/*.puml
```

```bash
npm run diagrams:viewer
```

Keep labels to single spaces: browsers collapse double spaces, and Safari then scatters the
letters of that label. `npm test` checks this.

## Quick start

You need Node 20 or newer, Docker (running) and a free Clerk account. No Convex account is
needed: the backend runs locally.

1. **Clerk, once.** Create an application at [dashboard.clerk.com](https://dashboard.clerk.com).
   In **Integrations**, enable **Convex** (older dashboards: create a JWT template named
   `convex`). Ask for a first name at sign-up if you want real names; without one, members
   show as "Neighbour".
2. **Create the env file.** The first run creates `.env.local` and stops:

```bash
npm run up
```

3. **Add your two keys** from Clerk's **API keys** page to `.env.local`:
   `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
4. **Start everything.** `--demo` loads sample data and is needed only the first time (leave
   it out if you do not want the data):

```bash
npm run up -- --demo
```

It installs dependencies, creates the local Convex deployment, derives the Clerk issuer from
the publishable key, generates the three integration secrets, deploys the functions, starts
n8n, imports the workflows, runs the webhook security check (5 requests) and starts the app
at http://localhost:3000. It stops with a message naming what is wrong if a key is missing,
Docker is not running or a port is taken. It is safe to run again. Ctrl+C stops the app,
Convex and n8n.

After that, start the app with plain `npm run up`. The data, including the demo data, stays
in the local Convex database (`.convex/`) between runs; passing `--demo` again adds nothing.

5. **Make yourself an admin.** Sign in once, copy your user id from Clerk (**Users**, starts
   with `user_`), and in a second terminal:

```bash
npm run admin -- user_xxx
```

This is the only way to change a role, and it needs deployment credentials. No
client-callable function changes a role.

| Command | Does |
| --- | --- |
| `npm run up` | Set up and run. `-- --demo` adds three neighbours, five tools, a pending request and an overdue loan. `-- --no-start` sets up and checks without running the app. |
| `npm run down` | Stops n8n if it is still running. |
| `npm run admin -- user_xxx` | Makes a signed-in member an admin. |

Optional lines in `.env.local`: `APP_PORT` (3000), `N8N_PORT` (5678) and
`CLERK_JWT_ISSUER_DOMAIN`, if your issuer is not the one in the publishable key. To run each
step by hand, or to use Convex cloud, see [docs/setup.md](docs/setup.md).

### Testing requests and approvals

The demo neighbours (Maya, Jonas, Priya) are sample rows with no Clerk accounts, so nobody
can sign in as them, and a request for one of their tools stays "Waiting for answer" (the
borrower can cancel it under **My requests**). Approving needs two real accounts:

1. As yourself, add a tool under **My listings**.
2. In a private window, open the app and sign up as a second user. In a Clerk development
   instance an address like `borrower+clerk_test@example.com` needs no inbox, and the
   verification code is `424242` (email sign-up must be enabled). If Clerk asks for a long
   password, that rule is your Clerk app's password setting.
3. As the second user, find your tool on **Browse** and request a date range.
4. As yourself, open **Incoming** and approve or decline it. After approving, **Mark as
   returned** appears there too.
5. The second user sees each result under **My requests**, with the notification line.

An admin can see the loan under **Admin** but cannot approve it or mark it returned.

### Trying the automations

- **Notification:** make or answer a request in the app. In n8n, open *LendLoop: Request
  notification* → Executions; the output of *Send notification (mock)* is the message. The
  loan in the app shows "Lender notified of the request · just now".
- **Overdue reminders:** with the demo data loaded, open *LendLoop: Overdue reminders* in n8n
  and run it from the *Run now (manual test)* trigger. The loan then shows "Overdue reminder
  sent". Run it again: nothing is fetched or recorded.
- **Failure handling:** stop n8n (`npm run down`, in a second terminal) and make a request. The app keeps
  working. Admin → Automation lists the delivery as being retried, with the next try. After
  the fifth attempt fails (about 43 minutes) it gets a Retry button.

## Environment variables

No file in this repository contains a value. `.env.local` and `n8n/.env` are git-ignored.

| Name | Set in | Used for |
| --- | --- | --- |
| `CONVEX_DEPLOYMENT`, `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL` | `.env.local` | Written by `npm run up` (through the Convex CLI). |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `.env.local` | Clerk in the browser. |
| `CLERK_SECRET_KEY` | `.env.local` | Clerk on the Next.js server. |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex (`npx convex env set`) | Issuer Convex verifies JWTs against. Set by `npm run up`. |
| `N8N_WEBHOOK_URL` | Convex | Where loan events are posted. |
| `N8N_WEBHOOK_SECRET` | Convex | Signs Convex → n8n webhooks. |
| `AUTOMATION_SECRET` | Convex | Verifies the reminder workflow's requests (overdue loans, reminders). |
| `ERROR_REPORT_SECRET` | Convex | Verifies the error handler's reports. Opens `/automation/errors` only. |
| `LENDLOOP_WEBHOOK_SECRET` | `n8n/.env` | Same value as `N8N_WEBHOOK_SECRET`. Read by the request-notification workflow only. |
| `LENDLOOP_AUTOMATION_SECRET` | `n8n/.env` | Same value as `AUTOMATION_SECRET`. Read by the overdue-reminders workflow only. |
| `LENDLOOP_ERROR_REPORT_SECRET` | `n8n/.env` | Same value as `ERROR_REPORT_SECRET`. Read by the error-handler workflow only. |
| `LENDLOOP_CONVEX_SITE_URL` | `n8n/.env` | Convex HTTP actions URL as seen from the container. |

`docker-compose.yml` reads `n8n/.env`. One secret per workflow: leaking one does not let an
attacker forge traffic in the other direction or reach another workflow's endpoints.
`npm run up` generates all three afresh on each run.

## Security in brief

Full reasoning, the permission table and the least-privilege table are in
[docs/design.md](docs/design.md#security-decisions).

- **Authorisation is in Convex.** Each public function calls `requireUser` or `requireAdmin`
  and checks ownership. Identity comes from the verified JWT and the role from the `users`
  table, never from the client. `proxy.ts` and hidden buttons are conveniences only.
- **Admins** can remove any listing, view all loans, mark a Trusted Lender, and see and retry
  automation; they cannot act as a member (approve, edit, mark returned). Roles change only
  through an internal function run with deployment credentials.
- **HMAC-SHA256 both ways** over the raw bytes, with a five-minute timestamp window; n8n to
  Convex also signs a single-use nonce, the method and the path. Rejections give no reason;
  a missing secret fails closed with 503.
- **Least privilege:** 19 public functions, pinned by a test; one secret per workflow; the
  n8n container has no Linux capabilities, only `crypto` in Code nodes, and listens on
  `127.0.0.1`.
- **Data minimisation:** Convex stores a member's first name, role, trusted flag and Clerk
  id, and no email. The public page returns name and category only. Payloads to n8n carry
  first names and no contact details.
- **Secrets** live only in environment variables; `npm run secrets:scan` guards the repo.
- **Failures are visible:** retries with backoff, a sweeper for stuck deliveries, and an
  error workflow, all shown on the Admin page.

## Tests and checks

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run lint
```

```bash
npm run build
```

```bash
npm run secrets:scan
```

Tests, type check and lint run straight after `npm install`. The build needs
`NEXT_PUBLIC_CONVEX_URL` in `.env.local`, so run it after the first `npm run up`.

105 tests in eleven suites cover access control, the exact function lists, HMAC, the HTTP
endpoints, webhook delivery and retries, the n8n Code nodes run against real Convex
functions, setup, and the diagrams. The services were also checked running (n8n 3.4.3 in
Docker with a local Convex), in a browser at desktop width and 375 px, and from a fresh
clone, including the author's own browser run with Google sign-in.
[docs/verification.md](docs/verification.md) lists each check and what was not checked: the
sweeper against a real stuck row, the Retry button on a finally failed delivery in a
browser, a screen reader, an owner deleting a listing in the browser, the unattended 09:00
run, and Convex cloud.
