# Architecture

On-demand supply delivery for construction crews. Contractors order from nearby independent supply stores to their jobsite, suppliers confirm the orders from their own stock, and drivers take the confirmed orders as delivery jobs. Web, iOS and Android clients all use one REST API. This build has the API, its database and a web client; the phone apps, payments, maps and real sign-in are designed here but not built.

The rules this architecture serves are in [SPEC.md](SPEC.md). This page explains the structure and the choices.

## 1. System

```mermaid
flowchart LR
  subgraph Clients
    web["Web client (built)<br/>React, typed client from OpenAPI"]
    ios["Contractor and driver apps (later)"]
  end
  subgraph API["REST API /v1 (Fastify, Node.js)"]
    identity["Identity check<br/>dev stub now; JWT later"]
    policy["can(actor, action, resource)<br/>deny by default"]
    stores["stores module<br/>stores by distance, catalogs, restock"]
    orders["orders module<br/>the only code that takes or returns stock;<br/>driver jobs"]
    users["users module"]
  end
  db[("PostgreSQL 16<br/>constraints back up every rule")]
  login["Managed login (later)"]
  pay["Payments (later)"]
  maps["Maps and routing (later)"]

  web -- "HTTPS JSON, X-Dev-User-Id" --> identity
  ios -.-> identity
  identity --> policy
  policy --> stores & orders & users
  stores & orders & users -- "SQL transactions" --> db
  login -. "tokens (JWKS)" .-> identity
  orders -. "charge at delivery" .-> pay
  orders -. "routes, ETAs" .-> maps
```

## 2. How the backend, database and clients interact

1. **Contract first.** Every route declares its input and output with Zod. The same schemas validate requests, type the code and generate the OpenAPI contract ([openapi/openapi.json](../openapi/openapi.json), checked in CI). Clients are generated from it: the web client today (`web/src/api/schema.d.ts`), Swift and Kotlin clients later.
2. **One request.** A client calls `/v1/...` with the identity header. In order:
   - The identity hook loads the user and their roles from the database ([src/auth/devAuth.ts](../src/auth/devAuth.ts)). No user, no request (401).
   - The route asks `can(actor, action, resource)` ([src/auth/policy.ts](../src/auth/policy.ts)). Everything not allowed is denied (403).
   - The service runs the business rule as one SQL transaction. The database's constraints back up each rule.
   - The response is serialized through its declared schema, so only listed fields leave the server.
   - Any error becomes one `application/problem+json` shape with a stable `code` (SPEC section 7).
3. **Clients hold no rules.** The web client shows what the server answered; it never counts stock, adds up prices or checks roles (SPEC W1). A phone app built later gets the same guarantees for free, because the rules live in one place.

The modules follow one layout: `routes.ts` (thin: parse, authorize, call, map), `service.ts` (the rule and the transaction), `repository.ts` (SQL with Kysely, a typed query builder that keeps the SQL visible), `schemas.ts` (Zod).

## 3. Core entities

```mermaid
erDiagram
  USERS ||--o{ STORES : "runs (as supplier)"
  STORES ||--o{ PRODUCTS : stocks
  STORES ||--o{ ORDERS : receives
  USERS ||--o{ ORDERS : "places (as contractor)"
  USERS |o--o{ ORDERS : "delivers (as driver)"
  ORDERS ||--|{ ORDER_LINES : has
  PRODUCTS ||--o{ ORDER_LINES : "ordered in"
  USERS {
    uuid id PK
    text email "unique, any case"
    text name
    text_array roles "contractor, supplier, driver, admin"
  }
  STORES {
    uuid id PK
    uuid supplier_id FK
    text name
    text address
    float lat
    float lng
  }
  PRODUCTS {
    uuid id PK
    uuid store_id FK
    text name
    text unit "box of 1,000, sheet, bag"
    int price_cents
    int stock "0 to stock_received"
    int stock_received "everything ever put on the shelf"
  }
  ORDERS {
    uuid id PK "chosen by the client"
    uuid store_id FK
    uuid contractor_id FK
    uuid driver_id FK "set exactly when taken"
    text jobsite_address
    float jobsite_lat
    float jobsite_lng
    int items_cents
    int delivery_fee_cents
    text status "placed, confirmed, claimed, picked_up, delivered, cancelled, declined"
  }
  ORDER_LINES {
    uuid order_id PK
    uuid product_id PK
    int quantity "1 to 99"
    int unit_price_cents "copied when placed"
  }
```

- **Stock is a counter on the product**, with `CHECK (stock BETWEEN 0 AND stock_received)`. Section 5 explains why a counter and not a sum over order lines.
- **Orders and their lines are never deleted.** A trigger rejects `DELETE`, and the foreign keys use `ON DELETE RESTRICT`. Stock can only change through the order service (and restock, which raises `stock` and `stock_received` together). The one exception is the demo reset and the test setup, which empty all tables in one `TRUNCATE`.
- **Stock adds up.** For every product, `stock` plus the quantities held by orders that are not cancelled or declined equals `stock_received`. The O3 check (`npm run check:counts`) runs this every 30 minutes on the live demo.
- **Prices are copied into the line** when the order is placed, so a later price change never moves a placed order (R12).
- Status and its timestamps agree by `CHECK`: a driver is set exactly when the order is claimed, picked up or delivered.

## 4. How the user types access the system

This build implements the authorization part (a real permission check on every request) and stubs only the identity part (who the caller is).

| Action (`can()` name) | Contractor | Supplier (runs the store) | Supplier (other store) | Driver | Admin |
|---|---|---|---|---|---|
| See their own profile (`me:read`) | yes | yes | yes | yes | yes |
| See stores and catalogs (`store:read`) | yes | yes | yes | yes | yes |
| Add products, restock, confirm or decline orders (`store:manage`) | no | yes | no | no | no |
| See a store's orders (`store:list-orders`) | no | yes | no | no | yes |
| Order, cancel, see their own orders (`order:own`) | yes | no | no | no | no |
| See jobs, take one, pick up, deliver (`job:work`) | no | no | no | yes | no |
| See all users with emails (`user:list`) | no | no | no | no | yes |
| **Designed, not built:** suspend a user, onboard a store | no | no | no | no | yes |

- **Now:** the client sends `X-Dev-User-Id`, a seeded demo user. The server runs only with `AUTH_MODE=dev-stub` and refuses to start otherwise (R9), so a real deployment cannot trust the header by accident.
- **Later:** a managed identity provider (Clerk, Auth0 or Cognito) signs users in and issues short-lived tokens (JWT). The API verifies them with the provider's public keys (JWKS) and maps the token's subject to our user. **Roles stay in our database**, so a role change takes effect on the next request and `can()` does not change at all.
- **Store staff later:** several people per store add a store membership table; `store:manage` then checks the membership instead of the store's one supplier.
- **Contractor companies later:** organizations and memberships add one more argument to `can()`, so a whole crew sees its company's orders, with a PostgreSQL row-level security policy as a second guard.

## 5. The last box and the one driver

Two crews order the last box at the same moment:

```mermaid
sequenceDiagram
  participant A as Order A
  participant B as Order B
  participant DB as PostgreSQL
  A->>DB: BEGIN, then INSERT order (A)
  B->>DB: BEGIN, then INSERT order (B)
  A->>DB: UPDATE products SET stock = stock - 1<br/>WHERE id = $1 AND stock >= 1
  Note over DB: A holds the product row lock
  B->>DB: the same UPDATE
  Note over B,DB: B waits for A's lock
  A->>DB: COMMIT (stock = 0)
  Note over DB: B re-checks its WHERE on the new row: no match
  DB-->>B: 0 rows updated
  B->>DB: ROLLBACK (its order row goes too)
  Note over B: 409 OUT_OF_STOCK
```

- **Why a conditional `UPDATE` on a counter.** Under PostgreSQL's default isolation (READ COMMITTED) the second `UPDATE` waits for the first, then re-checks its `WHERE` on the newest row. Exactly one order gets the last box, with one short row lock and no retries. "Read the stock, then write it" lets both orders see one box left.
- **Several lines.** An order takes its lines in product id order inside one transaction; if any line is short, everything rolls back. The same order everywhere means two orders for the same products never deadlock.
- **Why not `SERIALIZABLE`.** It is also correct, but it makes the loser fail with a serialization error that the code must retry. Under a rush that means many retries for a result the counter gives directly.
- **One driver per job** is the same pattern on the order row: `UPDATE orders SET status = 'claimed', driver_id = me WHERE id = $1 AND status = 'confirmed' AND driver_id IS NULL`. Ten drivers at once: one gets 200, nine get `409 JOB_TAKEN`. A cancel racing a take re-checks the status after the row lock, so only one of them goes through.
- **The `CHECK` is the backstop**, not the mechanism: the guard gives users a clear 409; the constraint stops future code that forgets the guard.
- **Proof.** [test/integration/orders.test.ts](../test/integration/orders.test.ts) races 50 parallel orders for 10 boxes and 10 drivers for one job on real PostgreSQL with more pooled connections than calls; [test/integration/lock-wait.test.ts](../test/integration/lock-wait.test.ts) shows B waiting on A in `pg_blocking_pids`; [mutants/mutants.json](../mutants/mutants.json) removes each guard on purpose and CI checks a test fails.

## 6. Technology choices for an MVP

| Area | Choice | Why it fits an MVP |
|---|---|---|
| Language | TypeScript on Node.js 24 | One language for the API, the web client and React Native later; shared types from the contract. |
| API | Fastify 5 | Schema-first: one Zod schema validates, types and documents each route. Small, explicit, no DI container. Structured logs with request ids built in. |
| Database | PostgreSQL 16 | Transactions and constraints enforce the stock and job rules. Later: PostGIS for store search at scale, full-text search, pgvector. |
| SQL | Kysely + plain SQL migrations | Typed queries, but the SQL that matters stays readable. An ORM would hide the conditional `UPDATE`. |
| Contract | OpenAPI 3.1 from the route schemas | Generated clients for web now, Swift and Kotlin later; CI fails if it drifts. |
| Tests | Vitest on real PostgreSQL | Race tests need real connections and real locks; mocks would serialize the writes. |
| Web | Vite, React 19, Tailwind CSS 4, shadcn/ui, TanStack Query | Fast to build, static files, a typed client. |
| Demo hosting | Vercel + Neon | Nothing to install to try it. Demo only (section 9). |

Not chosen: Express (no built-in validation or contract), NestJS (heavy for one engineer), Next.js API routes (tie the API to one web app; the mobile apps need a standalone API), Python/FastAPI (good, but a second language next to React).

## 7. MVP versus later

| MVP (this build) | Later, when it is needed |
|---|---|
| Stores by straight-line distance, catalog search, on-demand orders, flat $35 fee | Road distance and drive times from a maps service; dynamic fees |
| Supplier confirms or declines; one driver per job; pickup and delivery steps | Live driver location and arrival times; photo at delivery |
| Real permission checks, dev identity stub | Managed login, MFA for suppliers and admins |
| Read-only admin | Suspend users, onboard stores, audit log |
| No payments | Card on file, charged at delivery; payouts to stores and drivers |
| No supplier data product | The insights subscription: which crews keep making emergency orders, with their consent |
| Web client | Contractor and driver phone apps on the same contract |
| Sentry for server errors, a request id on every log line, one uptime check, one stock alert | Traces and dashboards when there is traffic to read them (section 9) |
| No notifications | Push and SMS through a queue with an outbox table |

## 8. Scaling, security and third parties

- **Scaling.** The API is stateless, so it scales out. Contention is per product row and per order row, so a run on one item serializes its own orders (about one short transaction each) while other products and stores are unaffected. A connection pooler (PgBouncer, or the host's) keeps database connections bounded as instances grow. Add rate limits per user once there are real accounts. Set statement and lock timeouts per transaction (`SET LOCAL`, which works through a transaction-mode pooler) and answer 503 when one fires: today a stuck transaction would hold a product row until the host ends the request.
- **Security.** Identity from a verified token, never from the body. Deny-by-default `can()` on every route. Response allow-lists, so a new column never leaks. Security headers on every response (`@fastify/helmet`). Input limits on every field (R10). Secrets only in the host's environment.
- **Third parties.** Login (Clerk, Auth0 or Cognito), payments (Stripe), maps and routing (Google Maps or Mapbox), email (Postmark or SES), push (APNs and FCM), SMS (Twilio, with US business registration time planned in). All behind small interfaces, called from a queue rather than inside a request, so a provider outage never blocks an order.

## 9. Demo hosting versus production

The live demo is for trying the flow, not for production:

- **API:** one Vercel project; Fastify runs as one Function in `iad1`, next to the database. Its build applies migrations on production deploys ([scripts/vercel-build.ts](../scripts/vercel-build.ts)).
- **Web:** a second Vercel project ([web/vercel.json](../web/vercel.json)) serves the static build and forwards `/v1`, `/docs` and `/openapi.json` to the API project, so the browser sees one origin. (Vercel's Fastify preset sends every path to the function and does not serve a `public/` folder, so one project could not serve both.)
- **Database:** Neon PostgreSQL 16 (free tier, `aws-us-east-1`). Its pooled connection for the app, the direct one for migrations and the nightly reset.
- **Guards:** fake `@example.com` people only, no sign-up, a firewall rule of at most 400 writes per minute per IP, `noindex`, and a nightly reset with a live check ([.github/workflows/demo-ops.yml](../.github/workflows/demo-ops.yml)).
- **Monitoring:** every 30 minutes [monitor.yml](../.github/workflows/monitor.yml) calls `/v1/health`, then checks that every product's stock adds up with its orders (`npm run check:counts`); a failed run emails whoever last changed its schedule (the repository owner). GitHub pauses schedules after 60 days without commits, so Sentry's uptime monitor also calls `/v1/health` every 20 minutes and opens an issue after 2 failures in a row. With `SENTRY_DSN` set (it is on the live API), server errors (500s) go to Sentry with their request id; without it they are only logged. Not every minute: the free database sleeps when idle, and each check wakes it.
- **Local copy:** `docker compose up --build` runs the same stack on one machine: PostgreSQL, a one-off setup (migrations, demo data), the API, and nginx serving the web client and forwarding the API paths, as the web project does here.

| Area | Demo now | Production | Add when |
|---|---|---|---|
| Accounts | Personal accounts | Company-owned GitHub org, Vercel team, cloud root with MFA, app store accounts | Before the first real user |
| Web hosting | Vercel Hobby | Vercel Pro team or any CDN | Before launch (Hobby is non-commercial) |
| API runtime | One Vercel Function | Vercel Functions on Pro; containers (for example ECS Fargate) for WebSockets, workers, long jobs. Same Fastify code. | When real-time or background work arrives |
| Database | Neon Free: sleeps when idle, small compute | Neon paid (always on) or RDS/Aurora; point-in-time restore; a separate staging database | Before launch |
| Identity | Dev stub | Managed login, JWT verified at the API, roles from our database | Before launch |
| Tenancy | None | Organizations and memberships; company check in `can()`; row-level security | With the first business customer |
| Background jobs | None | A queue (pg-boss first, SQS later) and an outbox table | With the first notification |
| Abuse protection | One firewall rule per IP | WAF rules and per-user limits in the API | Before launch |
| Monitoring | Sentry for server errors (O2), a request id on every log line (O1), uptime checks from Sentry (every 20 minutes) and GitHub, a count alert every 30 minutes (O3, [monitor.yml](../.github/workflows/monitor.yml)); host logs kept one hour | The same, plus log retention, uptime checks every minute from several regions, an on-call route | Before launch |
| Environments | One demo | Dev, staging, production; add-only migrations in CD | With the second engineer |
| Backups | Not needed (fake data) | Point-in-time restore, a tested restore, written recovery targets | Before launch |
| Infrastructure setup | CLI and dashboard | Terraform or Pulumi | With two or more environments |
| Data rules | Nightly wipe | Retention rules; in-app account deletion (the app stores require it) | Before the mobile launch |

**Path:** launch on managed platforms (Vercel Pro, Neon paid, managed login, Sentry), which is fastest for one engineer. Move the API into containers on AWS with RDS when live driver tracking or background jobs arrive. The Fastify code does not change.

## 10. How the phone apps use the API

- **Generated clients.** Swift and Kotlin clients come from `openapi/openapi.json`, the same way the web client's types do.
- **Weak signal on a jobsite.** The app makes the order id itself and sends `PUT /v1/orders/{orderId}`. A resend after a dropped connection returns the same order (200) instead of placing a second one. Cancel (`DELETE`) and every driver step (`PUT .../driver`, `.../picked-up`, `.../delivered`) are safe to resend too.
- **Stable errors.** Apps branch on `code` (`OUT_OF_STOCK`, `JOB_TAKEN`...), never on message text.
- **Old app versions.** Responses may gain fields and clients ignore unknown ones (SPEC section 6); removing or renaming a field needs `/v2`. Request bodies reject unknown fields, so a typo in an app fails loudly in testing.
- **Money.** The server sends cents and totals; the apps only format them.
