# web/: guide for coding agents

The React web client and the proof page ("Try to oversell it"). It is a demo client for the API in `../src`. The rules it must follow are W1-W6 in `../docs/SPEC.md` section 10.

## Commands (run from the repo root)

```bash
npm --prefix web install
npm --prefix web run dev        # http://localhost:5173; forwards /v1, /docs and /openapi.json to the API on :3000
npm --prefix web run lint       # ESLint, including the W1 rule (no imports from ../src)
npm --prefix web run typecheck
npm --prefix web test           # logic tests (proof page counting and checks), no browser
npm --prefix web run build      # writes web/dist
npm run openapi                 # after an API contract change: regenerates src/api/schema.d.ts too
```

## Rules

- **No business rules (W1).** No stock math, no price or fee math, no role checks, no copied validation. Show what the server answered. For example, show the shelf count the server sent and let the server refuse an order with `OUT_OF_STOCK`; show `totalCents` from the order, never a sum of your own; never disable a button because of a rule.
- **Typed client only.** Every call goes through `src/api/client.ts` (generated from `openapi/openapi.json`). No hand-written `fetch`. No secrets or API URLs in the bundle: paths are relative.
- **Server errors in plain words.** Map each error code to text in one place, `src/api/problems.ts`. The text explains the server's answer; it never decides anything.
- **Identity is a header (W2).** The person switcher only changes the `X-Dev-User-Id` header. The server decides what that person may do.
- **Proof page (W3, W4, W6).** Each run creates its own product, or its own product and order. The "No overselling" badge shows only when the orders that got a box, the shelf read back and the store's orders all match the stock; "Exactly one driver" only when one claim got 200, the rest `JOB_TAKEN`, and the order read back is claimed by that driver.
- **Generated files are not edited:** `src/components/ui/` (shadcn/ui; add components with `npx shadcn add <name>`) and `src/api/schema.d.ts`.
- **Accessibility and phones.** Phone-first layouts. Every control has a label and keyboard focus. Results that change use `aria-live`. Status uses text and color, never color alone. Respect reduced motion.
- No analytics, cookies or external requests. The demo stores only the chosen person, in localStorage.

## Map

```text
src/api/       client.ts (typed client, identity header), problems.ts (error text), queries.ts (TanStack Query hooks)
src/demo/      the seeded demo people: data.ts holds their ids (the same as the API's src/db/demo-data.ts, kept so by a unit test), people.ts makes names and emails as the server does
src/pages/     one file per screen; pages/delivery/ holds the order, store and driver screens
src/proof/     the proof page and its logic (tested in *.test.ts)
src/components/        app shell and shared pieces; ui/ is generated
```
