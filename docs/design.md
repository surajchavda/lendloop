# Design notes

Security, data handling, failure handling and trade-offs. Setup is in the
[README](../README.md); what was tested is in [verification.md](verification.md).

- [Security decisions](#security-decisions)
- [Data minimisation](#data-minimisation)
- [Reliability and error handling](#reliability-and-error-handling)
- [What I would change for production](#what-i-would-change-for-production)
- [Assumptions and trade-offs](#assumptions-and-trade-offs)

## Security decisions

### Authorisation lives in Convex

Every public function starts with `requireUser` or `requireAdmin` (`convex/lib/auth.ts`),
then checks ownership of the document it touches. Identity comes from the verified Clerk
JWT and the role from the `users` table; nothing the client sends is trusted for either.

The one client-supplied value is the member's own first name. It is used as a display label
only when the token has no name claim (Clerk's default session token has none), and is cut
to one word of letters, at most 40 characters.

The Next.js route guard (`proxy.ts`) and hidden buttons are conveniences only.
`test/access-control.test.ts` calls the functions directly as the wrong user to prove it.

| Action | Who |
| --- | --- |
| Create a listing | any signed-in user |
| Edit a listing | its owner (admins moderate by removing, not rewriting) |
| Remove a listing | its owner; an admin for any listing |
| Request a tool | any signed-in user except its owner |
| Approve / decline | the tool's owner only (not admins) |
| Cancel a request | the borrower, while pending |
| Mark returned | the tool's owner only (not the borrower, not admins) |
| See a loan | its two parties; an admin |
| Trusted Lender (only for a member with a listing), all loans, automation health | admin |
| Change a role | nobody from the client; an `internalMutation` run with deployment credentials |

### Signed in both directions (HMAC-SHA256)

- **Convex → n8n:** signature over `timestamp.rawBody`. n8n answers a bad signature or a
  timestamp older than five minutes with a bare 401. An event id it handled in the last
  24 hours is acknowledged but not delivered again.
- **n8n → Convex:** signature over `timestamp.nonce.METHOD.path.rawBody`, so a signature
  cannot be reused on another endpoint or method. Convex checks the signature (constant-time
  compare), the five-minute window, and that the nonce is unused. The nonce check is a Convex
  mutation, so two copies of one request cannot both pass.
- Both sides verify the raw bytes that were signed, never re-serialised JSON.
- Rejections do not say why (the reason is logged server-side). If its secret is not
  configured, an endpoint fails closed with 503.
- A signature proves who is calling, not that the content is right. The reminder write-back
  still checks that the date is today or yesterday and that the loan is approved and overdue.

### Least privilege

Each part can reach only what its job needs
([diagram](diagrams-svg/02-least-privilege.svg)).

| Part | Can | Cannot |
| --- | --- | --- |
| Signed-out visitor | Read name and category of available tools | Call any other function |
| Member | Act on their own listings, their own requests, and requests for their own tools | See or change anyone else's; change any role |
| Admin | Remove any listing, view all loans, mark a lender trusted, see automation health and retry a failed delivery | Edit a listing, approve or decline, mark a loan returned, change a role |
| Browser | Call the 19 public Convex functions | Call internal functions (role changes, seeding, delivery, write-backs) |
| Next.js server | Check the Clerk session for page requests | Read or write Convex data with any privilege of its own |
| Request-notification workflow | Verify webhooks with its secret | Call Convex at all |
| Overdue-reminders workflow | Read overdue loans and record reminders | File error reports; read or write anything else |
| Error-handler workflow | File an error report | Read loans or write reminders |
| n8n container | Listen on `127.0.0.1`, load `crypto` in Code nodes | Use other built-in or external modules, or the command, SSH and file nodes; hold any Linux capability or gain privileges |

`test/least-privilege.test.ts` pins the exact lists of public and internal functions, so a
new browser-callable function fails a test until the list is changed on purpose. One local
limit: the three n8n secrets share one container environment (see
[trade-offs](#assumptions-and-trade-offs)).

### Secrets

Secrets live only in environment variables: `.env.local`, the Convex deployment environment
and `n8n/.env`. The workflow JSON holds `$env.NAME` references and no values, hosts or
credentials; a test checks this. `npm run secrets:scan` (gitleaks, pattern checks, and a
comparison against the real local values) guards the repo.

There are three integration secrets, one per workflow. Leaking one does not let an attacker
forge traffic in the other direction or reach another workflow's endpoints.
`npm run setup:secrets` rotates all three.

### Input

Convex validators check every mutation argument, then explicit server rules apply: lengths,
real calendar dates, date order, maximum loan length, no double booking. HTTP endpoints cap
the body at 16 KB and validate its shape before writing.

### Browser

Every route sends `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy and a minimal
permissions policy. React escapes all user content; nothing is rendered as HTML. n8n is bound
to `127.0.0.1` in `docker-compose.yml`.

## Data minimisation

- **Stored about a member:** first name, role, trusted flag, Clerk identifier. No email,
  surname or avatar is copied from Clerk. The first admin is set by Clerk user id so that no
  email has to be stored.
- **Public page:** the query returns `name` and `category` (plus an opaque id for React) and
  leaves out tools that are on loan. No owner, description or condition. A test checks the
  exact keys.
- **Between members:** first names only. A loan is visible to its two parties and admins.
- **Sent to n8n for a notification:** event id, event type, tool name, the two dates, and the
  recipient's id and first name. Not the other party, the description or any contact details.
  A test checks the exact payload.
- **Returned to n8n for reminders:** loan id, tool name, due date, days overdue, borrower id
  and first name.
- **Error reports:** workflow name, node name, error message. Never the data the failed run
  was handling.
- With the mock channel, no contact details leave Convex. A real email channel would look the
  address up at send time (see [production](#what-i-would-change-for-production)) instead of
  storing it here.
- n8n executions are pruned after 14 days.

## Reliability and error handling

| Failure | What happens |
| --- | --- |
| n8n is down or slow when a request is made | The user's action still succeeds. The event stays in `outbox` and delivery is retried after 30 s, 2 min, 10 min and 30 min. |
| Delivery still failing after 5 attempts | Marked `failed` and shown on Admin → Automation with the last error and a Retry button. The loan shows "Notification could not be delivered". |
| n8n rejects the webhook (4xx) | Not retried, since the same request cannot succeed. Shown as failed at once. |
| Convex retries an event n8n already handled | n8n keeps handled event ids for 24 hours, far longer than Convex's retries run, and answers 200 without notifying again. This memory is best-effort (see production), so delivery is at-least-once, not exactly-once. |
| A delivery attempt dies before recording its result | A cron (every five minutes) finds deliveries pending more than five minutes past their due time and queues them again. Each rescue counts as an attempt, so the row ends as delivered or as failed and visible. The Admin page shows the count while it is stuck. |
| Convex is unreachable from n8n | The Code node retries three times with backoff, signing afresh each time. Then the run fails and the error workflow fires. |
| Write-back succeeded but the response was lost | n8n retries; Convex finds the existing `(loan, day)` record and returns `duplicate`. One record. |
| The reminder workflow runs twice in a day | The second fetch returns no loans, so nothing is sent or written. |
| A loan is returned between fetch and write-back | Convex records nothing and answers 200 `skipped_not_overdue`, so the race does not fail the run. |
| One loan's write-back fails | The others are still written; the run then fails and names the loan. |
| Any n8n run fails | The error handler posts it to Convex (idempotent on execution id), and the run stays in n8n's Executions list. |
| A secret is missing | Convex endpoints answer 503; n8n nodes throw, which triggers the error workflow. |

Retries from n8n to Convex happen inside the Code node, not through the node's *Retry On
Fail* setting. That setting resends the identical request, which the nonce check would
rightly reject as a replay.

## What I would change for production

- **Real notification channel.** Replace the mock nodes with email (or Slack). Look up the
  recipient's address at send time from Clerk through a signed lookup, with the provider key
  held as an n8n credential, so addresses still never sit in Convex or in payloads.
- **n8n secrets and hosting.** Move the three secrets from container environment variables
  to per-workflow n8n credentials or an external secrets store, so each workflow reads only
  its own, and turn environment access in nodes back off. Run n8n on Postgres with queue
  mode and backups, behind TLS, with the editor on a private network, and restrict the
  webhook by source address where possible.
- **Key rotation without downtime.** Each receiver accepts two secrets (current and
  previous), so a rotation does not drop in-flight requests.
- **Durable de-duplication in n8n.** Handled event ids are kept in workflow static data,
  which n8n saves at the end of a run. Two runs finishing together can lose an id, so a
  duplicate notification is possible. A real channel would pass the event id to the provider
  as an idempotency key, or keep ids in Redis or a data table.
- **Rate limits and abuse controls** on mutations (listing and request creation) and on the
  HTTP endpoints, plus a Content-Security-Policy tuned for Clerk.
- **Audit trail.** An append-only log of who did what (role changes, removals, approvals),
  retention rules, and deleting a member's data when their Clerk account is deleted (Clerk
  webhook → Convex).
- **Monitoring.** Ship Convex and n8n logs to a monitoring service; alert on failed
  deliveries, error-workflow reports and a reminder run that did not happen.
- **Scale.** Paginate the lists (now capped at 200), index availability instead of scanning
  approved loans, and batch the reminder fetch.
- **Dates and time zones.** Loan dates are UTC calendar days; a real deployment would use the
  neighbourhood's time zone.
- **Role management in the UI,** with a second admin confirming, instead of the CLI.
- **CI.** Run the five checks (test, typecheck, lint, build, secret scan) on every pull
  request, plus an end-to-end browser test against a Clerk test instance.

## Assumptions and trade-offs

- **The lender marks a loan returned,** not the borrower: the person who gets the tool back
  is the one who can vouch for it.
- **Admins have the three powers in the brief and no others over member data.** They cannot
  approve requests, edit listings or mark a loan returned; more would let an admin act as
  another member. If a lender disappears while a tool is out, an admin can still close the
  loan by removing the listing. Admins also see automation health and can retry a failed
  delivery, which touches no member data.
- **Approving a request declines other pending requests for overlapping days,** so nobody
  waits on something that can no longer be approved. An overdue tool cannot be booked for any
  later date until it is marked returned, because nobody knows when it will be free.
- **Removing a listing cancels its open requests** and tells the borrowers. An owner cannot
  remove a tool that is on loan; an admin can.
- **Secrets reach n8n as environment variables, not n8n credentials.** Code nodes cannot read
  credentials, and HMAC needs the secret in code. Environment variables keep the exported
  JSON free of secrets and let the whole stack start from one script. The cost: anyone who
  can edit workflows on this n8n instance can read all three. That is acceptable for a
  single-user local instance and is the first production item above.
- **Signing happens in Code nodes** because n8n has no built-in HMAC-with-nonce request.
  Their source is in `n8n/code/` and copied into the JSON by `npm run n8n:build`; a test
  fails if the two drift apart.
- **The workflow files were written in n8n's export format and tested by importing them**
  into n8n 3.4.3 (the version pinned in `docker-compose.yml`), not exported from the editor,
  so they carry no instance-specific ids.
- **Notifications are mock:** the message is the node's output in n8n's execution log, as
  the brief allows.
