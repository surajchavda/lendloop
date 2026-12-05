# What was tested

How to run the checks is in the [README](../README.md#tests-and-checks).

- [Automated tests](#automated-tests)
- [Checked against running services](#checked-against-running-services)
- [Checked in a browser](#checked-in-a-browser)
- [Checked from a fresh clone](#checked-from-a-fresh-clone)
- [Not checked](#not-checked)

## Automated tests

105 tests in eleven suites, in `test/`:

- `access-control.test.ts`: signed-out callers; users acting on other users' listings and
  requests; admin-only functions rejecting users; admins refused what the brief does not give
  them; business rules (including an overdue tool blocking later bookings); what is stored
  and shown.
- `least-privilege.test.ts`: the exact lists of functions a browser can call and of internal
  ones.
- `hmac.test.ts`: an RFC 4231 vector, tampering, wrong secret, stale timestamp.
- `automation-http.test.ts`: the three endpoints over HTTP. Unsigned, wrong secret, tampered
  body, signature reused on another endpoint, one workflow's secret used on another's
  endpoint, stale, replayed nonce; a retried reminder creates one record; a reminder is
  refused for a wrong date or a loan that is not overdue.
- `display-name.test.ts`: a verified name claim wins over the client's value; markup and
  extra words are stripped.
- `webhook-delivery.test.ts`: exact payload, signature, retry then success, giving up, admin
  retry, the sweeper rescuing a stuck delivery, a failing webhook never blocking the user.
- `n8n-workflows.test.ts`: runs the JavaScript from the workflow JSON against the real Convex
  endpoints, so signing, replay handling and idempotency are tested across both halves. Also
  checks the JSON holds no secrets and each workflow reads only its own.
- `fresh-clone.test.ts`: the two things a clean checkout broke: the type check generates
  route types first, and the workflow import waits for n8n to finish migrating.
- `one-command-setup.test.ts`: reading `.env.local`, deriving the issuer, naming what is
  missing without echoing values, the issuer set before the first push, n8n kept on loopback,
  and a port taken on loopback only being seen.
- `automation-health.test.ts`: the Admin page says all notifications are delivered only when
  nothing is waiting, stuck or failed.
- `diagrams.test.ts`: no diagram label contains a run of spaces (Safari scatters the letters
  of such labels in PlantUML's SVG output), every source has a rendered SVG, and
  `docs/diagrams.html` matches what its generator writes, opens links in a new tab and loads
  nothing from outside the repo. Needs no PlantUML.

The Code-node tests run the JavaScript in a test harness, not inside n8n. n8n's own behaviour
(routing, schedule, error trigger) is covered by the live checks below.

Twenty-six access, signing and idempotency rules were each removed in turn, and the suite
failed every time; each rule was then restored. They cover every ownership and role check,
the booking rules, signature, nonce, freshness and secret scope on the HTTP endpoints, the
reminder checks, and the minimal payloads.

## Checked against running services

With a local Convex backend and n8n 3.4.3 in Docker:

- `npm run n8n:smoke`: valid webhook 200, replay 200 `duplicate`, tampered 401, stale 401,
  unsigned 401.
- A request created in Convex was delivered to n8n and recorded as "notification sent".
- The overdue workflow reminded the one overdue demo loan and Convex recorded it. A second
  run the same day fetched nothing and recorded nothing.
- A forced failure in the notification workflow triggered the error handler; the report
  reached Convex with the workflow, node and message.
- Per-workflow secrets, six signed requests to the running Convex: the reminder secret read
  overdue loans (200); the error secret could not read loans or write a reminder (401, 401);
  the reminder secret could not file an error report (401); the webhook secret could not call
  Convex at all (401); the error secret filed a report (200).
- The container: `docker inspect` shows all capabilities dropped, `no-new-privileges`, and
  the port bound to `127.0.0.1`. A probe workflow using the Execute Command node was refused
  with "Unrecognized node type", while the three LendLoop workflows imported, activated and
  ran.

## Checked in a browser

With a Clerk development instance (Convex integration on) and two Clerk test users
(`+clerk_test` addresses, which need no inbox), at desktop width and at 375 px:

- Public page: name, tagline, tools with name and category only, sign-in button opening
  Clerk. A signed-out visit to `/incoming` redirects to sign-in.
- Sign-in with an email code, then Convex accepting the Clerk token.
- Listing a tool, editing it, and seeing it on the board and the public page.
- Requesting a date range as a second member; approving, declining and marking returned as
  the owner. Board availability followed each step ("On loan until 6 Dec").
- The category filter, My listings, My requests and Incoming requests.
- As admin (role set with `users:setRole`): all loans, Trusted Lender on and off, removing
  another member's listing, the failed-run panel.
- Each step produced its activity line within seconds ("Borrower notified of the
  approval"), so the notification workflow fired from real UI actions. Running the overdue
  workflow added "Overdue reminder sent" to the overdue loan while the page was open.
- After the review fixes: the Admin page lists every loan with no action buttons, and an
  overdue tool on the board says "Can be requested once it is returned" instead of offering
  a request.
- Diagrams: all ten SVGs rendered in Chromium and WebKit (Safari's engine) with no garbled,
  overlapping or clipped labels. The diagram viewer was checked in Chromium at desktop width
  and 375 px (buttons, wheel, drag, keyboard, reset, switching diagrams, links to a diagram)
  and in WebKit opened as a `file://` page.

## Checked from a fresh clone

Cloned from GitHub into an empty folder and followed the setup: install, tests, type check,
lint, local Convex with the issuer step, secret generation, n8n from an empty volume,
workflow import, the smoke test (5 of 5), demo data, both workflows recorded as sent, and the
production build. This found and fixed two setup failures (see `fresh-clone.test.ts`). The
Clerk keys were not copied into that clone, so the browser run below was done separately.

## Checked by the author from a fresh clone

The author then ran the project from their own clone, with their own new Clerk application,
in a browser, and reported the user flows (two accounts: request, approve or decline), the
Admin page and Google sign-in working. That run led to the one-command setup, the readiness
check in the manual steps and the retry list on the Admin page.

## Checked: one-command setup

`npm run up` from a clean copy, beside another running LendLoop stack: it stopped with a
clear message for a missing env file, empty keys and a taken port; with placeholder keys it
set up Convex, secrets, functions, demo data and n8n, passed the webhook check (5 of 5),
served the public page, delivered the demo request's notification, and Ctrl+C stopped it.
Sign-in with real keys through this path was checked by the author's own run (above).

## Not checked

- The stuck-delivery sweeper against a real stuck row (covered by tests; the cron is
  registered).
- The Retry button against a delivery that had finally failed, in a browser (covered by
  tests).
- A screen reader.
- An owner deleting their own listing in the browser (covered by tests).
- The 09:00 schedule firing unattended (the workflow was run by hand).
- A Convex cloud deployment.
- Pinch zoom in the diagram viewer on a real touch screen (tested with simulated touch
  events), and the viewer opened as a `file://` page in Chrome or Firefox.

Known limit: at 375 px an admin's fifth tab (Admin) is reached by scrolling the tab bar.
