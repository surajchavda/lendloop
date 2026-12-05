# Manual setup and Convex cloud

`npm run up` (see the [README](../README.md#quick-start)) does all of this. These are the same
steps by hand.

You need Node 20 or newer, Docker and a free Clerk account. Convex can run locally with no
account; that is the simplest way to try this, because a local Convex can reach a local n8n.

## 1. Install

```bash
npm install
```

```bash
cp .env.example .env.local
```

## 2. Clerk

1. Create an application at [dashboard.clerk.com](https://dashboard.clerk.com).
2. In **Integrations**, enable **Convex** (older dashboards: create a JWT template named
   `convex`). Ask for a first name at sign-up if you want real names; without one, members
   show as "Neighbour".
3. From **API keys**, put `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` in
   `.env.local`.
4. Note the **Frontend API URL** (like `https://your-app.clerk.accounts.dev`) for the next
   step.

## 3. Convex

```bash
npx convex dev
```

When asked, choose to run locally without an account (or log in to use Convex cloud; see
below). The first push stops and asks for the Clerk issuer. Set it, and leave
`npx convex dev` running in its own terminal:

```bash
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://your-app.clerk.accounts.dev
```

**Check before going on:** the `npx convex dev` terminal must now print
"Convex functions ready!". Until it does, nothing is deployed, and the app fails with
`Could not find public function for 'tools:listPublic'`.

## 4. n8n and the shared secrets

```bash
npm run setup:secrets
```

This generates the three integration secrets (one per workflow) and writes each to both
sides: `n8n/.env` for n8n and the Convex deployment's environment for Convex. It never
prints them.

```bash
docker compose up -d
```

```bash
npm run n8n:import
```

```bash
npm run n8n:smoke
```

`n8n:import` loads and activates the three workflows. `n8n:smoke` sends the webhook a valid
event, a replay, a tampered body, a stale timestamp and an unsigned request, and expects
200, 200 (duplicate), 401, 401, 401.

The n8n editor is at http://localhost:5678. The first visit asks you to create a local owner
account, which you need only to look at workflows and executions.

## 5. Run the app

```bash
npm run dev
```

Open http://localhost:3000.

## 6. Make yourself an admin

Sign in once, copy your user id from the Clerk dashboard (**Users**, starts with `user_`),
then:

```bash
npx convex run users:setRole '{"clerkUserId":"user_xxx","role":"admin"}'
```

This is the only way to change a role, and it needs deployment credentials. No
client-callable function changes a role.

## 7. Optional: demo data

```bash
npx convex run seed:demo
```

Adds three fictional neighbours, five tools, one pending request and one overdue loan.

## Using Convex cloud instead

Convex cloud cannot call `localhost`, so n8n needs a public URL (a tunnel, or n8n Cloud).
Pass both URLs to the setup script:

```bash
npm run setup:secrets -- https://<deployment>.convex.site https://<public-n8n-host>/webhook/lendloop/loan-events
```
