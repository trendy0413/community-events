# Jobsite Delivery: Spec

This spec comes first. Code and tests follow it. When behavior changes, this file changes first.

## 1. Purpose

On-demand delivery for the construction trades. A crew runs out of screws or forgets a tape measure in the middle of a job. Instead of someone driving 30 minutes to a store, the foreman orders the item from a nearby independent trade supplier and a driver brings it to the jobsite.

- **Contractors** find stores near their jobsite, search a store's catalog, order, and follow the order until it arrives.
- **Suppliers** (independent lumber yards and supply houses) keep their catalog and stock, and confirm or decline each order.
- **Drivers** take confirmed orders as delivery jobs, pick them up at the store and deliver them.
- **Admins** see all users and every store's orders.
- Planned clients: a phone app for contractors and drivers, a web screen for suppliers, all on the same REST API (`/v1`). This build has a web client that covers all three (section 10).

The first version is deliberately narrow: one dependable flow (order, confirm, take, pick up, deliver) that never sells stock twice and never sends two drivers. Payments, maps and the supplier insights subscription come later (section 12).

## 2. Users and roles

| Role | Can do |
|---|---|
| Contractor | See stores and catalogs, order to a jobsite, cancel their own order until a driver takes it, see their own orders |
| Supplier | Everything a store owner needs for their own stores: add products, restock, see incoming orders, confirm or decline them |
| Driver | See open delivery jobs and their own, take a job, mark it picked up, mark it delivered |
| Admin | See all users (with emails) and every store's orders. Read-only in this build. |

One person can hold more than one role, for example contractor and driver. The person can do everything that any of their roles allows.

## 3. Rules

| ID | Rule | Source | Who is hurt if this breaks | Test |
|---|---|---|---|---|
| R1 | Stock never goes below zero, even when many crews order the same item at the same moment. An order takes all its lines or none. | core | A driver arrives at the store and the box is not there. The crew waits for nothing. | `R1 rejects an order when the stock is short`, `R1 50 parallel orders for 10 boxes give exactly 10`, `R1 R3 mixed orders and cancels keep the stock adding up`, `R1 an order with several lines takes all of them or none`, `R1 R4 R5 the delivery workflow works over HTTP: order, confirm, take, pick up, deliver`, `R1 50 parallel HTTP orders for 10 boxes give exactly 10`, `R1 a second order waits for the first and is told out of stock when the first commits`, `R1 a second order waits for the first and gets the box when the first rolls back` |
| R2 | Placing an order is safe to resend. The client names the order with its own id; sending the same order again returns it as it is now (200). A different order under a used id is refused. | core | A phone on a weak signal resends and the crew gets two deliveries and two bills. | `R2 sending the same order twice returns the same order`, `R2 10 parallel resends of one order give one order`, `R2 a different order under a used id is refused`, `R2 a resent order answers 200 with the same order` |
| R3 | A contractor can cancel until a driver takes the job; a supplier can decline until they confirm. Either puts the stock back at once. Doing it again changes nothing. | core | Stock stays blocked by an order nobody will deliver, or a repeated cancel creates stock that is not there. | `R3 cancel puts the stock back`, `R3 double cancel puts the stock back only once`, `R3 decline puts the stock back`, `R3 a contractor cannot cancel after a driver takes the job` |
| R4 | Exactly one driver gets each job, even when many take it at the same moment. Only orders the store has confirmed are jobs. A cancel and a take at the same moment never both go through. Taking it again keeps it. | core | Two drivers drive to the same store; or a driver drives to an order that was just cancelled. | `R4 10 parallel claims give exactly one driver`, `R4 an order the store has not confirmed cannot be taken`, `R4 a cancel and a claim at the same moment never both go through` |
| R5 | Only the driver who took the job marks it picked up, then delivered, in that order. Repeating a step changes nothing. | core | A delivery shows as done when nobody delivered it. | `R5 only the claiming driver picks up and delivers`, `R5 delivery needs the pickup first, and repeating a step changes nothing` |
| R6 | Only a store's supplier changes its catalog and answers its orders; admins can see the orders. Only contractors order. Only drivers take jobs. | core | One supplier reads or declines another supplier's orders. | `R6 only the store's supplier changes its catalog`, `R6 only the store's supplier sees and answers its orders`, `R6 only contractors order and only drivers take jobs` |
| R7 | Privacy: no endpoint shows another user's email to a non-admin. Drivers see what to bring, from which store, to which jobsite, never who ordered it. A contractor sees only their own orders. | privacy | Contractor contact details leak to drivers and other businesses. | `R7 no endpoint shows another user's email to a contractor`, `R7 no endpoint shows another user's email to a supplier`, `R7 no endpoint shows another user's email to a driver`, `R7 drivers never see who ordered, and contractors see only their own orders` |
| R8 | Every `/v1` route except `/v1/health` needs an identity. A missing, malformed or unknown user id gets 401. | added | Anyone could change data without an identity. | `R8 request without identity gets 401`, `R8 unknown user gets 401`, `R8 health answers without an identity` |
| R9 | The dev identity stub (section 9) runs only when `AUTH_MODE=dev-stub`. If `AUTH_MODE` is missing or has another value, the server refuses to start. | added | On a real deployment, anyone can act as any user. | `R9 server refuses to start without AUTH_MODE` |
| R10 | Input limits: product name 2-80 characters, unit 1-40, price 0-1,000,000 cents, stock 0-100,000; an order has 1-20 lines, each product once, quantity 1-99, a jobsite address of 3-200 characters with a latitude and longitude on the map. No NUL characters. Unknown fields are rejected. | added | Bad or huge input breaks screens or fills the database. | `R10 rejects invalid product input`, `R10 rejects invalid order input` |
| R11 | Given the jobsite's latitude and longitude, stores come nearest first, each with its distance in kilometres (great-circle, one decimal). | core | A crew orders from a yard across town and waits an hour. | `R11 stores come nearest first, with their distance`, `R11 lists by name without a point, and needs lat and lng together` |
| R12 | The server computes the money: each line at the product's price when the order was placed, plus a flat $35 delivery fee. A later price change does not move a placed order. | core | A contractor is charged a price they never saw. | `R12 the order total is the lines at the price when ordered plus the delivery fee` |

Source: `core` = the product's promise to contractors, suppliers or drivers. `privacy` = a rule between businesses. `added` = a safety rule for running the service.

Test names start with the rule ID, so `grep -rw R3 docs test` finds the rule and its tests. `npm run check:rules` checks this both ways: every rule has its tests, and every rule test is listed here.

The shared HTTP contract in sections 6 and 7 (one error shape, no caching) applies to every route, so it has no rule ID. The tests in `test/unit/http.test.ts` cover it.

## 4. Permissions

Each column shows one role alone. A person with two roles gets the rights of both.

| Action | Contractor | Supplier (owner) | Supplier (not owner) | Driver | Admin |
|---|---|---|---|---|---|
| See their own profile (`/v1/me`) | yes | yes | yes | yes | yes |
| List stores, view a store, search its catalog | yes | yes | yes | yes | yes |
| Add products, restock | no | yes | no | no | no |
| See a store's orders | no | yes | no | no | yes |
| Confirm or decline an order | no | yes | no | no | no |
| Order, cancel, see their own orders | yes | no | no | no | no |
| See jobs, take one, pick it up, deliver it | no | no | no | yes | no |
| See all users (with emails) | no | no | no | no | yes |

All checks go through one function, `can(actor, action, resource)`. It denies by default. The actor always comes from the identity header (section 9), never from the request body. Owner checks read the store's supplier from the database.

`test/unit/policy.test.ts` checks every cell of this table.

## 5. Data model

Data-model constraints have no rule ID of their own: they back up the rules in the database. `test/integration/schema.test.ts` covers each one.

**users**
- `id` uuid, `email`, `name`, `roles` (a set of `contractor`, `supplier`, `driver`, `admin`), `created_at`
- Emails are unique, ignoring upper and lower case. `roles` holds at least one role, and only these four.

**stores**
- `id`, `supplier_id` → users, `name`, `address`, `lat`, `lng` (on the map), `created_at`. A supplier may run several stores.

**products** (a store's catalog)
- `id`, `store_id` → stores, `name`, `unit` (for example `box of 1,000`), `price_cents` (0 or more), `stock`, `stock_received`, `created_at`
- `stock` is on the shelf now. `stock_received` is everything the supplier ever added. `CHECK (stock BETWEEN 0 AND stock_received)`.
- What open and delivered orders hold is `stock_received - stock` (O3 checks this).

**orders**
- `id` (chosen by the client, R2), `store_id` → stores, `contractor_id` → users, `jobsite_address`, `jobsite_lat`, `jobsite_lng`
- `items_cents`, `delivery_fee_cents` (R12), `status`, `driver_id` → users, `created_at`, and a time for each step: `confirmed_at`, `claimed_at`, `picked_up_at`, `delivered_at`, `cancelled_at`, `declined_at`
- `status` is one of `placed`, `confirmed`, `claimed`, `picked_up`, `delivered`, `cancelled`, `declined`.
- `driver_id` is set exactly when the status is `claimed`, `picked_up` or `delivered`. `delivered_at`, `cancelled_at` and `declined_at` are set exactly with their status.

**order_lines**
- `order_id` → orders, `product_id` → products, `quantity` (1-99), `unit_price_cents` (the price when ordered). One line per product per order.

Orders and their lines are never deleted; a cancelled or declined order stays as history. Database triggers reject any `DELETE` on them, and every foreign key uses `ON DELETE RESTRICT`, so no delete can change the stock that orders hold behind the order service. The one exception is the demo reset (W5) and the test setup: they empty all tables in one `TRUNCATE`, so stock and orders reach zero together.

```text
placed ──confirm──▶ confirmed ──take──▶ claimed ──pick up──▶ picked_up ──deliver──▶ delivered
  │                    │
  ├─decline─▶ declined │
  └─cancel──▶ cancelled ◀──cancel (until a driver takes it)
```

## 6. API (`/v1`)

| Method | Path | Who | Success |
|---|---|---|---|
| GET | `/v1/health` | anyone | 200 `{status, db, identity}`. 503 with the same body if the database is down (not problem+json). |
| GET | `/v1/me` | any user | 200 the current user |
| GET | `/v1/users` | admin | 200 all users |
| GET | `/v1/stores` | any user | 200 stores. Query: `lat` and `lng` (nearest first, with `distanceKm`, R11), `supplier=me`, `limit` 1-50 (default 20) |
| GET | `/v1/stores/{id}` | any user | 200 the store |
| GET | `/v1/stores/{id}/products` | any user | 200 the catalog by name, with stock. Query: `q` (part of the name, any case), `limit` |
| POST | `/v1/stores/{id}/products` | the store's supplier | 201 the product, with a `Location` header. Body: `{name, unit, priceCents, stock}` |
| POST | `/v1/products/{id}/restock` | the store's supplier | 200 the product. Body: `{quantity}` |
| GET | `/v1/stores/{id}/orders` | the store's supplier, admin | 200 its orders, newest first, with the contractor's name, never their email |
| PUT | `/v1/orders/{orderId}` | contractor | 201 a new order, or 200 the same order again (R2). Body: `{storeId, lines: [{productId, quantity}], jobsite: {address, lat, lng}}` |
| DELETE | `/v1/orders/{orderId}` | the order's contractor | 204, also when already cancelled or declined. Safe to resend. |
| GET | `/v1/me/orders` | contractor | 200 my orders, newest first. Query: `limit` |
| PUT | `/v1/orders/{orderId}/confirmed` | the store's supplier | 200 the order, now a job; also when it was already confirmed |
| PUT | `/v1/orders/{orderId}/declined` | the store's supplier | 200 the order; also when it was already declined |
| GET | `/v1/jobs` | driver | 200 `{open, mine}`: confirmed orders nobody has taken (oldest first), and my jobs; at most 50 in each list |
| PUT | `/v1/jobs/{orderId}/driver` | driver | 200 the job, now mine; also when it was already mine |
| PUT | `/v1/jobs/{orderId}/picked-up` | the job's driver | 200 the job, picked up; also when it already was |
| PUT | `/v1/jobs/{orderId}/delivered` | the job's driver | 200 the job, delivered; also when it already was |
| GET | `/docs`, `/openapi.json` | anyone | Swagger UI and the OpenAPI contract |

`anyone` = no identity needed. `any user` = any known user (R8). Writes a phone makes are `PUT` and `DELETE` on ids it already knows, so a resend after a dropped connection is always safe.

**Response schemas:** every `/v1` route declares a response schema. The server sends only the fields listed in it (an allow-list), so a new database column can never leak to clients.

**Changing `/v1`:** responses may gain fields, so clients must ignore fields they do not know. Removing or renaming a field, or changing its meaning, needs a new version. Request bodies are the other way round: unknown fields are rejected (R10). The R7 tests call every endpoint as each role and fail if a route the server answers is missing from their list.

Every `/v1` response sends `Cache-Control: no-store`, so stock is never cached by a browser or a proxy. Every response also carries an `X-Request-Id` header (O1, section 14).

**Order** (for its contractor, and for the store's supplier and admins)

```json
{
  "id": "8b2d…",
  "status": "confirmed",
  "store": { "id": "…", "name": "Buckeye Lumber & Supply", "address": "2150 W Buckeye Rd, Phoenix, AZ" },
  "contractor": { "id": "…", "name": "Contractor A" },
  "jobsite": { "address": "3120 N 24th St, Phoenix, AZ", "lat": 33.4842, "lng": -112.0302 },
  "lines": [{ "productId": "…", "name": "Drywall screws 1-5/8 in", "unit": "box of 1,000", "quantity": 2, "unitPriceCents": 2297 }],
  "itemsCents": 4594,
  "deliveryFeeCents": 3500,
  "totalCents": 8094,
  "driver": null,
  "createdAt": "2026-12-15T15:04:05.000Z"
}
```

A **Job** (for drivers) is the same without `contractor`, `itemsCents` and `totalCents` (R7): what to bring, from where, to where, and the fee.

A **Store** answers `{id, name, address, lat, lng, distanceKm, supplier: {id, name}}`; `distanceKm` is `null` without a point in the query. A **Product** answers `{id, storeId, name, unit, priceCents, stock}`.

**Health** (`GET /v1/health`): `{"status": "ok", "db": "ok", "identity": "dev-stub"}`. If the database does not answer: 503 with `"status": "unavailable", "db": "down"`.

## 7. Errors

Every error uses one shape, `application/problem+json`. A conflict:

```json
{
  "type": "about:blank",
  "title": "Conflict",
  "status": 409,
  "code": "OUT_OF_STOCK",
  "detail": "Only 1 box of 1,000 of Drywall screws 1-5/8 in left."
}
```

A validation error adds `errors`, one entry per field (`[{ "field": "lines.0.quantity", "message": "…" }]`). `errors` appears only for validation errors. Stack traces are never sent.

| Code | Status | When |
|---|---|---|
| `VALIDATION_FAILED` | 400 | Bad body, query or path value (for example a malformed UUID) |
| `UNAUTHENTICATED` | 401 | Missing, malformed or unknown identity (R8) |
| `FORBIDDEN` | 403 | The identity is known but not allowed (R6), another contractor's order, or another driver's job (R5) |
| `NOT_FOUND` | 404 | The store, product, order or route does not exist, or a product is not in this store's catalog |
| `OUT_OF_STOCK` | 409 | Not enough on the shelf for a line (R1) |
| `ORDER_ID_IN_USE` | 409 | The order id belongs to a different order (R2) |
| `ORDER_CLAIMED` | 409 | A driver has taken the order, so it can no longer be cancelled (R3) |
| `ORDER_NOT_PLACED` | 409 | Confirming a cancelled or declined order, or declining one the store already confirmed (R3) |
| `JOB_TAKEN` | 409 | Another driver has taken the job (R4) |
| `JOB_NOT_OPEN` | 409 | The order is not confirmed yet, or is cancelled or declined, so it cannot be taken (R4) |
| `JOB_NOT_PICKED_UP` | 409 | Marking delivered before the pickup (R5) |
| `INTERNAL_ERROR` | 500 | Unexpected server error. The detail is generic. |

## 8. How the last box and the job stay safe

Stock changes only inside the order service's transactions. Lock order in every transaction: the order row first, then its products in product id order, so two orders for the same products never deadlock.

**Place** (one transaction):
1. `INSERT INTO orders … ON CONFLICT (id) DO NOTHING RETURNING *`. A foreign key error on the store means `NOT_FOUND`. If no row comes back, the id exists: return that order (200) when it is the same contractor, store, jobsite and lines (a resend), otherwise `ORDER_ID_IN_USE`.
2. For each line, in product id order: `UPDATE products SET stock = stock - $qty WHERE id = $1 AND store_id = $2 AND stock >= $qty RETURNING price_cents`. If no row comes back, roll back everything and answer `OUT_OF_STOCK` (or `NOT_FOUND` if the product is not in this store).
3. Insert the lines at the prices just read, and set the order's `items_cents` (R12).

**Cancel / decline** (one transaction): one conditional `UPDATE orders SET status = 'cancelled' … WHERE id = $1 AND contractor_id = $2 AND status IN ('placed', 'confirmed')` (decline: `WHERE status = 'placed'`). Only if a row changed, put each line's quantity back, in product id order. Otherwise read the order: already cancelled or declined is 204/200, a taken order is `ORDER_CLAIMED`.

**Take a job:** one `UPDATE orders SET status = 'claimed', driver_id = $2 … WHERE id = $1 AND status = 'confirmed' AND driver_id IS NULL`. **Pick up / deliver:** one `UPDATE … WHERE id = $1 AND driver_id = $2 AND status = 'claimed'` (or `'picked_up'`). If nothing matched, read the order to tell a resend (200) from someone else's job (`FORBIDDEN`) or a step out of order.

Why this is safe:
- Under READ COMMITTED, a second `UPDATE` on the same product row waits for the first transaction to finish, then checks its `WHERE` again on the newest row. So the last box goes to exactly one order.
- The same holds for the order row: a second driver's take, or the contractor's cancel, waits for the first and then matches nothing. So a cancel and a take never both go through.
- The `WHERE` guard gives users a clear error. The `CHECK` constraints are a backup if future code forgets the guard.
- "Check, then update" (read the stock, then write it) is not used. Two requests can both see one box left.
- If the database connection drops during place, cancel or decline, the service runs it once more. Each is idempotent, so a retry can never take stock twice or give it back twice.

`test/integration/lock-wait.test.ts` shows the first point directly: it holds one order's transaction open on the last box, checks in `pg_blocking_pids` that a second order is waiting for it, then commits or rolls back the first.

## 9. Identity in this build (dev stub)

- This build uses a stand-in for real sign-in: the client sends `X-Dev-User-Id: <user id>`.
- The stub accepts only users that exist in the database. There is no sign-up endpoint.
- It runs only with `AUTH_MODE=dev-stub` (R9). `/v1/health` reports `identity: "dev-stub"`.
- Permissions (section 4) are real and are checked on every request.
- Production plan: a managed identity provider issues tokens (JWT). The API checks them with the provider's public keys (JWKS). Roles come from our database, so a role change takes effect right away.

## 10. Web client and live demo

A web client lets anyone try the flow in a browser, as any of the demo people, and a proof page ("Try to oversell it") runs the races live.

| ID | Rule | How checked |
|---|---|---|
| W1 | The web client holds no business rules: no stock math, no role checks, no copied validation, no price math. It shows the server's answer in plain words. | A lint rule stops `web/` from importing anything from `src/`. The `spec-reviewer` agent checks every `web/` change. |
| W2 | The person switcher changes who you are, never what you may do. The server decides. | The web client only sends the identity header. The permission tests (R6) prove the server decides. |
| W3 | Each run on the proof page creates its own product in the proof store, or its own product and order for the driver race, so runs from different visitors never mix. | `W3 each proof run creates its own product`, `W3 each driver race creates its own product and order` |
| W4 | The "No overselling" badge shows only when three numbers equal the stock: successful orders, the stock the product read back has gone (`stock` is 0), and the store's orders for that product. This only displays numbers the server returned. | `W4 badge shows only when the orders taken, the shelf and the store's orders all match the stock` |
| W5 | The demo holds only seeded fake people (`@example.com`). It has no sign-up. A reset script (`npm run demo:reset`) wipes and re-seeds the data, then places each seeded order and walks it to its step through the order service. It refuses a database that holds anyone outside the seed file. | `W5 seed data holds only @example.com people`, `W5 demo reset refuses a database with people outside the seed file`, `W5 demo reset wipes the data and seeds it again` |
| W6 | The "Exactly one driver" badge shows only when one take got 200, every other take got `409 JOB_TAKEN`, and the order read back is taken by that same driver. | `W6 badge shows only when one driver got the job and the order read back is claimed by that driver` |

## 11. Assumptions

- Every known user can see every store and catalog. Prices are public.
- The delivery fee is flat ($35) in this build. Pricing experiments come with payments.
- A store confirms an order when the items are set aside; the driver picks them up later. There is no separate "ready" step yet.
- Distances are straight-line (great-circle). Road distance and drive time come with a routing service.
- In this build, admins can read everything and change nothing.

## 12. Out of scope (for now)

- Payments (card on file, the fee charged at delivery), refunds, receipts
- Maps, routing, live driver location and arrival times
- Photo matching ("I need another one of these") and suggested items
- The supplier insights subscription: which contractors keep making emergency orders at a store, with their consent
- Real sign-up and sign-in, supplier onboarding, multiple staff per store
- Notifications (push, SMS) when an order moves
- Pagination beyond `limit`
- Native iOS and Android apps

## 13. Definition of done

- R1-R12 each have a passing test on real PostgreSQL. The concurrency tests use real parallel connections.
- Errors use the shape and codes in section 7.
- The committed `openapi/openapi.json` matches the code (CI checks this).
- W1-W6 are checked as their table in section 10 says.
- O1-O3 have passing tests, and `docker compose up --build` serves the web client and the API on a fresh clone (CI checks both).
- On the live demo, the proof page shows "No overselling" on two runs in a row.

**End-to-end check:**

```bash
npm install
npm run db:up      # or set DATABASE_URL to any PostgreSQL 16
npm run migrate
npm test
```

Then start the API (`npm run dev`) and the web client (`npm --prefix web run dev`), open the proof page, and run "50 crews, 10 boxes" twice. Both runs must show exactly 10 orders taken and the "No overselling" badge.

## 14. Running and monitoring

**One command.** `docker compose up --build` starts the database, loads the demo data (the same reset as W5, which applies the migrations first), then starts the API and the web client. Nothing but Docker is needed. The web client is on `http://localhost:8080` and forwards `/v1`, `/docs` and `/openapi.json` to the API, like the live demo. Each start loads fresh demo data into the same database `npm run db:up` starts, so it replaces data made by hand there. (The reset still refuses a database with people outside the seed file.)

**Light monitoring, enough for an MVP.** Errors go to Sentry, every log line of a request carries its request id, one uptime check calls `/v1/health`, and one alert fires when a product's stock does not add up. No tracing, metrics stack or dashboards yet.

| ID | Rule | Why | Test |
|---|---|---|---|
| O1 | Every response carries an `X-Request-Id` header, and every log line written while handling that request carries the same id (`reqId`). An incoming `X-Request-Id` of 1-128 letters, digits, `.`, `_`, `:` or `-` is kept, so a proxy's id links its log to ours; anything else is replaced by a new UUID. An id a client sets is not checked for uniqueness: it links lines, it does not prove where they came from. | A user's error report, a proxy log and our log line must point at the same request. A raw header copied into the log could forge log lines. | `O1 every response carries a request id`, `O1 every log line of a request carries its request id`, `O1 a safe incoming request id is kept and any other is replaced` |
| O2 | A request that ends in a 500 is reported to the error tracker with its request id, method and route, and without headers or the body. Answers the client caused (4xx) are not reported. Without `SENTRY_DSN` the server reports nothing and only logs. | A server bug must reach us even when no one reads the logs. Client mistakes would bury it. Headers hold the identity. | `O2 an unexpected error is reported with its request id`, `O2 client errors are not reported`, `O2 error reports leave out the request and the user` |
| O3 | The stock check (`npm run check:counts`) lists every product whose stock does not add up: what was received must equal what is on the shelf plus what orders that are not cancelled or declined hold. It exits 1 when it finds any. | R1 and R3 depend on the stored stock. A mismatch means a bug or a manual edit, and must raise an alert, not wait for a crew standing at an empty shelf. | `O3 the stock check passes when every product adds up`, `O3 the stock check names a product whose stock does not add up` (mutant M10 makes it count cancelled orders; a test must fail) |

**Where the alerts go.** A scheduled GitHub workflow (`.github/workflows/monitor.yml`) runs every 30 minutes: it calls `/v1/health` on the live demo, then runs the stock check on its database. A failed run is the alert: GitHub emails the person who last changed the workflow's schedule (here the repository owner), if their Actions notifications are on. Every 30 minutes, not every minute, because the free demo database sleeps when idle and each check wakes it. Limits, accepted for a demo: GitHub may run a schedule late, and it pauses schedules in a repository with no commits for 60 days, without an alert. So the live demo also has an outside uptime check: Sentry calls `/v1/health` every 20 minutes and opens an issue after 2 failed checks in a row (one failure can be the database waking). Production checks every minute, from more than one region.
