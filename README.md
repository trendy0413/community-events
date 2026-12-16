# Jobsite Delivery

On-demand supply delivery for construction crews. A foreman who runs out of screws mid-job picks the jobsite, sees the nearest independent supply stores, orders from a store's shelf, and a driver brings it to the site for a flat delivery fee. Suppliers keep their catalog and stock and confirm each order; drivers take confirmed orders as jobs, pick them up and deliver them.

This repository holds the REST API (Fastify + PostgreSQL), a web client that covers all three sides, and a "Try to oversell it" page that races many orders at one shelf on the live database.

**Live demo** (fake data, nothing to install, reset every night): [web client](https://jobsite-delivery-web.vercel.app) · [Try to oversell it](https://jobsite-delivery-web.vercel.app/proof) · [API docs](https://jobsite-delivery-web.vercel.app/docs)

## The flow

```text
contractor                       supplier                      driver
GET /v1/stores?lat=&lng=   ->    (nearest first, with km)
GET /v1/stores/{id}/products?q=screws
PUT /v1/orders/{orderId}   ->    stock taken, $35 fee added
                                 PUT /v1/orders/{id}/confirmed  ->  GET /v1/jobs
                                                                    PUT /v1/jobs/{id}/driver
                                                                    PUT /v1/jobs/{id}/picked-up
GET /v1/me/orders          <-------------------------------------  PUT /v1/jobs/{id}/delivered
```

A contractor can cancel until a driver takes the job; a supplier can decline until they confirm. Either puts the stock back.

## What holds under load

- **A shelf never sells the same box twice.** Each order line is one conditional `UPDATE products SET stock = stock - $qty WHERE ... AND stock >= $qty`, backed by `CHECK (stock BETWEEN 0 AND stock_received)` ([the SQL](src/modules/orders/repository.ts)). An order takes all its lines or none. [The race tests](test/integration/orders.test.ts) send 50 parallel orders for 10 boxes on real PostgreSQL with more connections than calls; [the lock-wait tests](test/integration/lock-wait.test.ts) show the second order waiting for the first.
- **One driver per job.** Taking a job is one `UPDATE orders ... WHERE status = 'confirmed' AND driver_id IS NULL`. Ten drivers at once: exactly one gets it, and a cancel racing a take never both go through.
- **Safe to resend from a phone on a weak signal.** The client names each order with its own id (`PUT /v1/orders/{orderId}`), so a resend returns the same order instead of a second delivery. Cancel and every job step are idempotent too.
- **The server does the money.** Line prices are copied from the catalog when the order is placed and the fee is added on the server; the client never adds anything up.
- **One deny-by-default permission check.** Every `/v1` route except `/v1/health` calls `can()` ([src/auth/policy.ts](src/auth/policy.ts)). Drivers never see who ordered; only admins see emails.
- **Every rule has a test, and the tests are tested.** CI fails if a SPEC rule has no test named after it, and [deliberate breaks](mutants/mutants.json) of the core rules must each fail a test.

## Running it

**One command, only Docker needed:**

```bash
docker compose up --build
```

Then open http://localhost:8080 (web client) or http://localhost:3000/docs (Swagger UI). It starts PostgreSQL, applies the migrations, loads fresh demo data (three stores in Phoenix, contractors, suppliers and drivers), and starts the API and the web client. Stop with `docker compose down`.

**For development** you need **Node.js 24** and **PostgreSQL 16**:

```bash
npm install
npm run db:up      # PostgreSQL 16 in Docker on localhost:15432
npm run migrate    # create the tables
npm run seed       # demo people, stores, catalogs and orders from src/db/demo-data.ts
npm run dev        # API on http://localhost:3000, Swagger UI on http://localhost:3000/docs
```

- **No Docker?** Put the connection string of any PostgreSQL 16 database in a `.env` file (see [.env.example](.env.example)) and skip `npm run db:up`.
- **The local database has no password.** It only listens on this machine's loopback. A database volume made by an older checkout still asks for one: run `docker compose down --volumes` once, then `npm run db:up` again.
- **Web client:** `npm --prefix web install`, then `npm --prefix web run dev` (http://localhost:5173, forwards `/v1` to the API).
- **Tests:** `npm test` (unit and integration; without a database it stops in seconds with a clear message and never skips), `npm run lint`, `npm run typecheck`, `npm run mutants`, and `npm --prefix web test`.

The integration tests use their own database (`<your database>_test`, created on the first run) and empty it at the start, so your dev data is never touched. `npm run demo:reset` wipes the dev database and seeds it again with orders at every step.

## Architecture and technology

| Choice | Why |
|---|---|
| TypeScript, Node.js 24, Fastify 5 | One language with the web client and the phone apps later. Fastify is schema-first: one Zod schema validates, types and documents each route. |
| PostgreSQL 16, Kysely, plain SQL migrations | Transactions and constraints enforce the stock and job rules; the SQL that matters stays visible. |
| Conditional `UPDATE` instead of check-then-write | Exactly one request gets the last box or the job, with one short row lock and no retries ([SPEC section 8](docs/SPEC.md#8-how-the-last-box-and-the-job-stay-safe)). |
| Distance in SQL | Great-circle distance from the jobsite, nearest store first (R11). Routing and drive times come with a maps service. |
| OpenAPI generated from the route schemas | Typed clients for web now, iOS and Android later; CI fails if the contract drifts. |
| Spec first | [docs/SPEC.md](docs/SPEC.md) holds rules R1-R12, W1-W6 (web client) and O1-O3 (monitoring); test names start with the rule ID. |
| Light monitoring | Sentry for server errors, a request id on every log line, one uptime check and one stock alert ([SPEC section 14](docs/SPEC.md#14-running-and-monitoring)). |

More, with diagrams: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Not built yet

| Not built | When to add |
|---|---|
| Payments: card on file, the fee charged at delivery, refunds | Before the first paid delivery |
| Maps, routing, live driver location and arrival times | With the driver phone app |
| The supplier insights subscription (which crews keep making emergency orders, with consent) | Once stores have enough order history |
| Photo matching ("another one of these") | After the core flow has real users |
| Real sign-in and supplier onboarding | Before any real user. Today a dev stub names the user; permissions are real. |
| Push and SMS notifications when an order moves | With a queue and an outbox table |

## Authorization: what is real, what is stubbed

- **Real:** roles live in the database and are read on every request; `can()` decides every `/v1` route and denies by default; the acting user never comes from the request body.
- **Stubbed:** who the caller is. The client sends `X-Dev-User-Id` with a seeded user's id. The server refuses to start unless `AUTH_MODE=dev-stub` is set (R9), and `/v1/health` reports the stub.

## Before production

1. Managed sign-in with tokens verified at the API, MFA for admins and suppliers.
2. Payments, with the fee and item totals already computed on the server.
3. Paid hosting tiers, separate staging and production databases, backups with a tested restore.
4. A Sentry project per environment with an on-call route, and uptime checks every minute.
5. Per-user rate limits, retention rules and in-app account deletion.

The full table: [ARCHITECTURE section 9](docs/ARCHITECTURE.md#9-demo-hosting-versus-production).

## Built with an AI agent

The code, tests and docs were drafted with Claude Code from the SPEC. [CLAUDE.md](CLAUDE.md), [web/CLAUDE.md](web/CLAUDE.md) and [.claude/](.claude) hold its setup: the invariants, a `/spec-change` skill (SPEC first, then a failing test named by rule ID, then the code), a `/verify` skill, a read-only `spec-reviewer` agent, and a hook that blocks edits to `.env` files, generated files and committed migrations.

## Where to look

| File | What it holds |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | Rules R1-R12 and W1-W6 with their tests, permissions, API, errors, how the last box stays safe |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Diagrams, entities, access by role, stack, MVP vs later, production plan |
| [src/modules/orders/](src/modules/orders) | Orders and driver jobs: the stock SQL and the job steps |
| [src/modules/stores/](src/modules/stores) | Stores by distance, catalogs, restock |
| [test/integration/](test/integration) | Race, lock-wait, workflow, permission and privacy tests on real PostgreSQL |
| [openapi/openapi.json](openapi/openapi.json) | The API contract, generated from the route schemas |
| [web/](web) | The web client and the proof page |
