# TixFlow MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build TixFlow, a full-stack hybrid event & concert ticketing web application featuring real-time interactive seat maps, atomic anti-overselling reservations, dual-mode payment (Built-in Simulator + Midtrans Snap Sandbox), signed anti-replay QR e-tickets, an Organizer dashboard with WebRTC QR gate scanner, and k6 war-tiket load tests.

**Architecture:** TypeScript pnpm monorepo with `packages/shared` (Zod schemas, domain types, venue presets), `apps/api` (Fastify REST + SSE + Redis Pub/Sub + expiry worker + Drizzle ORM on PostgreSQL), and `apps/web` (Next.js App Router + Tailwind CSS + shadcn/ui). PostgreSQL `SELECT ... FOR UPDATE` with canonical `ORDER BY id ASC` locking and partial unique indexes guarantees zero overselling and anti-hoarding, while Redis drives real-time SSE seat broadcasts and rate limiting.

**Tech Stack:** pnpm workspaces, TypeScript, Next.js (App Router), Tailwind CSS, shadcn/ui, Fastify, Drizzle ORM, PostgreSQL 16, Redis 7, Zod, Vitest, Playwright, k6, `qrcode`, `html5-qrcode`, Docker Compose.

**Spec:** `docs/PRD.md`

## Global Constraints

- **Node & Package Manager:** Node.js >= 20, pnpm workspaces monorepo (`packages/shared`, `apps/api`, `apps/web`).
- **Local Infra:** Single-command `docker compose up` starts PostgreSQL 16 and Redis 7 with healthchecks; no S3/MinIO object storage in v1.
- **Reservation Rules:** Max `4` tickets per order (single event only); max `1` active `PENDING` order per `(user_id, event_id)` enforced by DB partial unique index; hold duration `600` seconds (10 minutes); flat `5%` service fee (`Math.round(subtotal * 0.05)`).
- **Concurrency & Locking:** All multi-seat reservations lock rows in ascending `seat_id` order (`ORDER BY id ASC`) inside a single PostgreSQL transaction; `available_quota >= 0` enforced by DB `CHECK` constraint.
- **Security:** HTTP-only `Secure` (in prod) `SameSite=Lax` JWT cookie; `argon2` or `bcryptjs` password hashing; timing-safe HMAC-SHA256 / SHA-512 comparisons for webhooks and QR signatures; RBAC & ownership checks on every protected route.
- **Demo Mode:** Controlled by `ENABLE_DEMO_AUTH=true`; Quick Demo Buyer creates an ephemeral per-session buyer user (`is_ephemeral = true`); seeded showcase events (`is_demo_protected = true`) cannot be deleted.
- **Payment Mode:** Controlled by `PAYMENT_PROVIDER=simulator | midtrans` (defaults to `simulator`). Webhook signature verification and idempotency key extraction live inside each `PaymentProvider` adapter.
- **Zero-Overselling & Anti-Replay:** Verified by automated parallel integration tests (50+ concurrent requests in Vitest; 500 VUs in k6) and concurrent double-scan check-in test.

## Review Focus

1. **Crossed-order seat deadlock:** Two buyers concurrently reserve `[seatA, seatB]` and `[seatB, seatA]` -> canonical `ORDER BY id ASC` prevents DB deadlock; exactly one succeeds (`201`) and one fails cleanly (`409 Conflict`). *(Pinned in Task 4)*
2. **Stale checkout payment attempt after expiry:** Buyer clicks "Bayar Sekarang" on an order whose `expires_at <= NOW()` before the 10-second worker runs -> `POST /api/orders/:id/pay` lazily expires the order, releases seats/quota, and returns `410 Gone`. *(Pinned in Task 6)*
3. **Duplicate webhook & late payment after expiry:** Duplicate webhook with same `(provider, idempotency_key)` returns `200 OK` without issuing duplicate tickets; success webhook arriving on an `EXPIRED` order transitions it to `LATE_PAYMENT_REVIEW` without reclaiming seats or incrementing confirmed revenue. *(Pinned in Task 6)*
4. **Concurrent double QR scan at the gate:** Two scanners submit the same valid QR payload simultaneously -> atomic `UPDATE tickets SET status = 'CHECKED_IN' WHERE id = $1 AND status = 'VALID'` lets exactly one return `200 SUCCESS` and the other return `409 ALREADY_USED` with the original `checked_in_at`. *(Pinned in Task 7)*
5. **Cross-user IDOR & Demo Organizer deletion guard:** Buyer A requesting/paying/cancelling Buyer B's order or viewing Buyer B's tickets gets `403/404`; Demo Organizer attempting to delete an `is_demo_protected = true` event gets `403 Forbidden`. *(Pinned in Tasks 2, 3, 6, 7)*

---

## File Structure Overview

- `docker-compose.yml`, `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.env.example` — Monorepo & local Postgres/Redis setup.
- `packages/shared/src/` — `types.ts`, `presets.ts` (3 deterministic venue presets + banner presets), `schemas.ts` (Zod validation schemas), `index.ts`.
- `apps/api/src/`
  - `config.ts`, `db/schema.ts`, `db/index.ts`, `db/seed.ts`, `redis/index.ts`
  - `plugins/auth.ts` (JWT cookie, RBAC, rate limit)
  - `modules/auth/` (`service.ts`, `routes.ts`)
  - `modules/events/` (`service.ts`, `routes.ts`)
  - `modules/orders/` (`reserve.ts`, `expiry-worker.ts`, `service.ts`, `routes.ts`)
  - `modules/realtime/` (`pubsub.ts`, `sse-routes.ts`)
  - `modules/payments/` (`provider.ts`, `simulator-adapter.ts`, `midtrans-adapter.ts`, `webhook-service.ts`, `routes.ts`)
  - `modules/tickets/` (`qr.ts`, `service.ts`, `checkin-routes.ts`, `routes.ts`)
  - `app.ts`, `server.ts`
- `apps/web/src/`
  - `lib/api.ts`, `lib/sse.ts`, `components/ui/*`
  - `app/(public)/page.tsx`, `app/(public)/events/[slug]/page.tsx`, `components/seat-map.tsx`
  - `app/(buyer)/checkout/[orderId]/page.tsx`, `app/(buyer)/mock-pay/[paymentRef]/page.tsx`, `app/(buyer)/tickets/page.tsx`
  - `app/(organizer)/organizer/page.tsx`, `app/(organizer)/organizer/events/new/page.tsx`, `app/(organizer)/organizer/events/[id]/checkin/page.tsx`
- `tests/e2e/checkout-flow.spec.ts`, `loadtests/war-tiket.js`, `README.md`

---

### Task 1: Monorepo Scaffold, Shared Package, DB Schema & Seed Data

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `docker-compose.yml`, `.env.example`, `.gitignore`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/presets.ts`, `packages/shared/src/schemas.ts`, `packages/shared/src/index.ts`
- Create: `apps/api/package.json`, `apps/api/tsconfig.json`, `apps/api/drizzle.config.ts`, `apps/api/src/config.ts`, `apps/api/src/db/schema.ts`, `apps/api/src/db/index.ts`, `apps/api/src/db/seed.ts`, `apps/api/src/redis/index.ts`
- Test: `packages/shared/src/presets.test.ts`, `apps/api/src/db/schema.test.ts`

**Interfaces:**
- Produces (`@tixflow/shared`):
  - `VENUE_PRESETS`: deterministic definitions for `'INTIMATE_THEATER'` (VIP Rows A–B 2×8=16, Regular Rows C–E 3×8=24, optional Standing), `'CONCERT_HALL'` (VIP Rows A–C 3×12=36, Tribune Rows D–H 5×12=60, optional Festival Standing), `'OPEN_FIELD'` (quota-only).
  - `BANNER_PRESETS`: array of curated cover URLs/labels.
  - `generateSeatsFromPreset(presetKey, activeZones)` returning `{ section, rowLabel, seatNumber, zoneKey }[]`.
  - `MAX_TICKETS_PER_ORDER = 4`, `HOLD_DURATION_SECONDS = 600`, `SERVICE_FEE_RATE = 0.05`.
  - Zod schemas for auth, event creation, reservation, checkout pay, and check-in.
- Produces (`apps/api/src/db`):
  - Drizzle tables: `users`, `events`, `ticketTiers`, `seats`, `orders`, `orderItems`, `tickets`, `paymentWebhookLogs` matching PRD Section 7 with all `UNIQUE`, `CHECK`, and partial unique index `UNIQUE(user_id, event_id) WHERE status = 'PENDING'`.
  - `seedDatabase(db)` idempotently seeding 1 Demo Organizer (`organizer@tixflow.local`) and 3 `is_demo_protected = true` showcase events (`HYBRID` Concert Hall, `SEATED`-only Intimate Theater, `QUOTA`-only Open Field).

- [ ] **Step 1: Scaffold workspace files, `docker-compose.yml` (Postgres 16 + Redis 7), and package manifests**

Create root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `docker-compose.yml`, `.env.example`, `.gitignore`, plus `packages/shared/package.json` and `apps/api/package.json` with Vitest, Drizzle ORM, Fastify, `pg`, `ioredis`, `zod`.

- [ ] **Step 2: Write failing unit tests for venue presets**

```ts
// packages/shared/src/presets.test.ts
import { describe, it, expect } from 'vitest';
import { generateSeatsFromPreset, VENUE_PRESETS } from './presets';

describe('VENUE_PRESETS', () => {
  it('generates 40 seats for INTIMATE_THEATER with VIP (16) and Regular (24)', () => {
    const seats = generateSeatsFromPreset('INTIMATE_THEATER', ['vip_seated', 'regular_seated']);
    expect(seats).toHaveLength(40);
    expect(seats.filter((s) => s.zoneKey === 'vip_seated')).toHaveLength(16);
    expect(seats.filter((s) => s.zoneKey === 'regular_seated')).toHaveLength(24);
  });

  it('generates 96 seats for CONCERT_HALL with VIP (36) and Tribune (60)', () => {
    const seats = generateSeatsFromPreset('CONCERT_HALL', ['vip_seated', 'tribune_seated']);
    expect(seats).toHaveLength(96);
    expect(seats.filter((s) => s.zoneKey === 'vip_seated')).toHaveLength(36);
    expect(seats.filter((s) => s.zoneKey === 'tribune_seated')).toHaveLength(60);
  });

  it('generates 0 seats for OPEN_FIELD', () => {
    expect(generateSeatsFromPreset('OPEN_FIELD', [])).toHaveLength(0);
    expect(VENUE_PRESETS.OPEN_FIELD.supportsSeatMap).toBe(false);
  });
});
```

- [ ] **Step 3: Run preset test to verify failure**

Run: `pnpm --filter @tixflow/shared test`
Expected: FAIL (module `./presets` not found).

- [ ] **Step 4: Implement `packages/shared/src/presets.ts`, `schemas.ts`, and `index.ts`**

Implement deterministic seat generation, `BANNER_PRESETS`, shared constants, and Zod schemas.

- [ ] **Step 5: Run preset test to verify pass**

Run: `pnpm --filter @tixflow/shared test`
Expected: PASS (3 tests).

- [ ] **Step 6: Write failing DB schema & constraint integration test**

```ts
// apps/api/src/db/schema.test.ts
// Verifies: (1) seedDatabase creates 1 organizer + 3 protected events (HYBRID, SEATED, QUOTA)
// (2) CHECK constraint rejects available_quota < 0
// (3) Partial unique index rejects 2nd PENDING order for same (user_id, event_id),
//     but allows a new PENDING order once the first is EXPIRED or PAID.
```

- [ ] **Step 7: Implement `apps/api/src/db/schema.ts`, SQL migration (including `CHECK` and partial unique index), `db/index.ts`, `db/seed.ts`, and `redis/index.ts`**

Start Postgres/Redis via `docker compose up -d`, push/apply migration, and verify constraints at DB level.

- [ ] **Step 8: Run DB schema test to verify pass**

Run: `pnpm --filter @tixflow/api test src/db/schema.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git init
git add .
git commit -m "chore: scaffold monorepo, shared presets, db schema, and seed data"
```

---

### Task 2: Authentication, RBAC & Ephemeral Demo Auth

**Files:**
- Create: `apps/api/src/plugins/auth.ts`, `apps/api/src/modules/auth/service.ts`, `apps/api/src/modules/auth/routes.ts`, `apps/api/src/app.ts`
- Test: `apps/api/src/modules/auth/routes.test.ts`

**Interfaces:**
- Consumes: `db`, `users` table, `config` (`JWT_SECRET`, `ENABLE_DEMO_AUTH`), `redis` (rate limiting).
- Produces:
  - Fastify decorators/hooks: `requireAuth`, `requireRole('ORGANIZER' | 'BUYER')`, `request.user: { id, email, name, role, isEphemeral }`.
  - Endpoints:
    - `POST /api/auth/register` -> creates `BUYER`, sets HTTP-only cookie, returns `201`.
    - `POST /api/auth/login` -> verifies password, sets HTTP-only cookie, returns `200`.
    - `POST /api/auth/logout` -> clears cookie, returns `200`.
    - `GET /api/auth/me` -> returns current user or `401`.
    - `POST /api/auth/demo/buyer` -> when `ENABLE_DEMO_AUTH=true`, creates unique ephemeral `BUYER` (`is_ephemeral = true`) and sets cookie; returns `403` when disabled.
    - `POST /api/auth/demo/organizer` -> when `ENABLE_DEMO_AUTH=true`, logs into seeded `organizer@tixflow.local`; returns `403` when disabled.
  - `buildApp(opts?)` factory in `apps/api/src/app.ts` for supertest/Fastify `inject` testing.

- [ ] **Step 1: Write failing auth & demo-isolation tests**

Test cases in `apps/api/src/modules/auth/routes.test.ts`:
- `register` + `login` + `me` + `logout` cookie lifecycle; duplicate email returns `409`.
- `POST /api/auth/demo/buyer` called twice creates two **distinct** `user.id` values with `isEphemeral: true`.
- `POST /api/auth/demo/organizer` returns `role: 'ORGANIZER'`.
- Both demo endpoints return `403` when `ENABLE_DEMO_AUTH=false`.
- `requireRole('ORGANIZER')` rejects a `BUYER` cookie with `403`.

- [ ] **Step 2: Run auth tests to verify failure**

Run: `pnpm --filter @tixflow/api test src/modules/auth/routes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `plugins/auth.ts`, `modules/auth/service.ts`, `modules/auth/routes.ts`, and `app.ts`**

Use `@fastify/cookie`, JWT signing (`jsonwebtoken` or `jose`), `bcryptjs` (cost 10), and Redis sliding-window rate limiter on `/api/auth/login`.

- [ ] **Step 4: Run auth tests to verify pass**

Run: `pnpm --filter @tixflow/api test src/modules/auth/routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/plugins apps/api/src/modules/auth apps/api/src/app.ts
git commit -m "feat(api): add auth, RBAC, and ephemeral demo login"
```

---

### Task 3: Event Catalog, Detail & Organizer Event Management

**Files:**
- Create: `apps/api/src/modules/events/service.ts`, `apps/api/src/modules/events/routes.ts`
- Modify: `apps/api/src/app.ts` (register event routes)
- Test: `apps/api/src/modules/events/routes.test.ts`

**Interfaces:**
- Consumes: `VENUE_PRESETS`, `generateSeatsFromPreset`, `requireAuth`, `requireRole('ORGANIZER')`, `db` (`events`, `ticketTiers`, `seats`).
- Produces:
  - Public endpoints:
    - `GET /api/events` (query: `q`, `category`, `from`, `to`, `sort=date|price|popular`, `status=active|ended`) -> returns `PUBLISHED` & `SOLD_OUT` (never `DRAFT`).
    - `GET /api/events/:slug` -> returns event metadata, tiers with live `availableQuota` (applying lazy expiry visibility), and seat map array (id, section, rowLabel, seatNumber, tierId, effectiveStatus).
  - Organizer endpoints:
    - `GET /api/organizer/events` -> all events including `DRAFT`, plus KPI summary (`soldCount`, `capacity`, `confirmedGrossRevenueIdr`, `checkedInCount`, `latePaymentReviewCount`).
    - `POST /api/organizer/events` -> creates `DRAFT` or `PUBLISHED` event, generates deterministic `ticket_tiers` & `seats` from chosen `venue_preset` (`HYBRID`, `SEATED`-only, or `QUOTA`-only).
    - `PATCH /api/organizer/events/:id` -> updates event/tiers; enforces post-sale guard (rejects `409` if changing preset or lowering quota below `sold + held`).
    - `DELETE /api/organizer/events/:id` -> rejects `403 Forbidden` if `is_demo_protected === true`, rejects `409` if tickets sold.

- [ ] **Step 1: Write failing tests for catalog, preset generation, post-sale guard, and demo protection**

Include Review Focus #5 test: Demo Organizer calling `DELETE /api/organizer/events/:seededId` receives `403 Forbidden`. Also verify `DRAFT` events are hidden from `GET /api/events`, and creating `CONCERT_HALL` generates 96 seats + optional standing tier.

- [ ] **Step 2: Run event tests to verify failure**

Run: `pnpm --filter @tixflow/api test src/modules/events/routes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `modules/events/service.ts` and `routes.ts`, register in `app.ts`**

Ensure `GET /api/events/:slug` computes effective seat status as `AVAILABLE` when `status === 'HELD' && heldUntil <= NOW()` (lazy expiry visibility).

- [ ] **Step 4: Run event tests to verify pass**

Run: `pnpm --filter @tixflow/api test src/modules/events/routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/events apps/api/src/app.ts
git commit -m "feat(api): add event catalog, preset seat generation, and organizer CRUD"
```

---

### Task 4: Atomic Reservation Engine & Auto-Release Expiry Worker

**Files:**
- Create: `apps/api/src/modules/orders/reserve.ts`, `apps/api/src/modules/orders/expiry-worker.ts`, `apps/api/src/modules/orders/routes.ts`
- Modify: `apps/api/src/app.ts`
- Test: `apps/api/src/modules/orders/reserve.test.ts`

**Interfaces:**
- Consumes: `db`, `requireAuth`, `MAX_TICKETS_PER_ORDER`, `HOLD_DURATION_SECONDS`, `SERVICE_FEE_RATE`, optional `publishSeatUpdate(eventId, payload)` hook (wired in Task 5).
- Produces:
  - `POST /api/orders/reserve` (body: `{ eventId, seatIds?: string[], quotaItems?: { tierId: string, quantity: number }[] }`) -> returns `201 { orderId, orderCode, expiresAt, serverTime, subtotalIdr, serviceFeeIdr, totalIdr }` or `409 Conflict { code, unavailableSeatIds, unavailableTierIds }`.
  - `POST /api/orders/:id/cancel` -> buyer cancels own `PENDING` order -> `CANCELLED`, immediately releases seats & quota.
  - `GET /api/orders/:id` -> buyer fetches own order details (returns `404`/`403` for other users).
  - `expireOrderById(db, orderId)` and `sweepExpiredOrders(db)` (10-second interval worker).

- [ ] **Step 1: Write failing unit & concurrency tests in `apps/api/src/modules/orders/reserve.test.ts`**

Must include:
- Hybrid reservation (2 VIP seats + 2 Festival quota = 4 tickets) succeeds; 5 tickets rejected with `400`.
- Anti-hoarding: same user reserving a 2nd `PENDING` order on the same event returns `409 ACTIVE_PENDING_ORDER`.
- **Concurrency test (Zero Overselling):** 50 distinct users fire `Promise.all` for a tier with `total_quota = 5` -> assert exactly 5 `201` responses, 45 `409` responses, and DB `available_quota === 0`.
- **Review Focus #1 (Crossed-order deadlock):** 2 users concurrently reserve `[seatA, seatB]` and `[seatB, seatA]` -> assert 0 DB deadlock errors, 1 `201`, 1 `409`.
- **Auto-release & Lazy Expiry:** Order with `expires_at` in the past is swept by `sweepExpiredOrders` (seats back to `AVAILABLE`, quota restored); also a new buyer can immediately reserve an expired `HELD` seat even before the sweeper runs.
- **Manual cancel:** `POST /api/orders/:id/cancel` releases seats/quota; Buyer B cancelling Buyer A's order returns `403`.

- [ ] **Step 2: Run reservation tests to verify failure**

Run: `pnpm --filter @tixflow/api test src/modules/orders/reserve.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `reserve.ts`, `expiry-worker.ts`, and `routes.ts`**

Inside a single Drizzle transaction:
1. Sort `seatIds` ascending (`[...new Set(seatIds)].sort()`), run `SELECT ... FROM seats WHERE id IN (...) ORDER BY id ASC FOR UPDATE`.
2. Reclaim lazily expired holds (`status = 'HELD' AND held_until <= NOW()`) by expiring their stale orders first if encountered.
3. Verify all requested seats are `AVAILABLE`; decrement each `QUOTA` tier with `WHERE id = $1 AND available_quota >= $qty`.
4. Insert `orders` (catching partial unique index violation `23505` -> `409 ACTIVE_PENDING_ORDER`) and `order_items`, update seats to `HELD` with `held_until = NOW() + 600s`.
5. On commit, emit seat/quota delta event for SSE.

- [ ] **Step 4: Run reservation tests to verify pass**

Run: `pnpm --filter @tixflow/api test src/modules/orders/reserve.test.ts`
Expected: PASS (all concurrency & deadlock tests green).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/orders apps/api/src/app.ts
git commit -m "feat(api): add atomic reservation engine, anti-deadlock locking, and expiry worker"
```

---

### Task 5: Real-Time Seat Sync via Redis Pub/Sub & SSE

**Files:**
- Create: `apps/api/src/modules/realtime/pubsub.ts`, `apps/api/src/modules/realtime/sse-routes.ts`
- Modify: `apps/api/src/modules/orders/reserve.ts`, `apps/api/src/modules/orders/expiry-worker.ts`, `apps/api/src/app.ts`
- Test: `apps/api/src/modules/realtime/sse.test.ts`

**Interfaces:**
- Consumes: `redis` (publisher + dedicated subscriber connection), `events` & `seats` queries.
- Produces:
  - `publishEventSeatUpdate(eventId: string, update: SeatUpdateEvent)` publishing to Redis channel `event:${eventId}:updates`.
  - `GET /api/events/:id/stream` (SSE `text/event-stream`): immediately sends `event: snapshot` with current seats & tier quotas, then streams `event: update` messages as Redis Pub/Sub receives them, with 25-second `: heartbeat` comments and clean unsubscribe on client disconnect.

- [ ] **Step 1: Write failing SSE integration test**

Connect an HTTP stream client to `GET /api/events/:id/stream`, verify initial `snapshot` event arrives, trigger `POST /api/orders/reserve` from a buyer, and assert the SSE stream receives an `update` payload marking those seat IDs as `HELD` within 500 ms.

- [ ] **Step 2: Run SSE test to verify failure**

Run: `pnpm --filter @tixflow/api test src/modules/realtime/sse.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `pubsub.ts`, `sse-routes.ts`, and wire `publishEventSeatUpdate` into reserve/cancel/expiry flows**

- [ ] **Step 4: Run SSE test to verify pass**

Run: `pnpm --filter @tixflow/api test src/modules/realtime/sse.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/realtime apps/api/src/modules/orders apps/api/src/app.ts
git commit -m "feat(api): add Redis Pub/Sub and SSE real-time seat updates"
```

---

### Task 6: 2-Step Checkout, PaymentProvider Adapters (Simulator + Midtrans Snap) & Idempotent Webhooks

**Files:**
- Create: `apps/api/src/modules/payments/provider.ts`, `apps/api/src/modules/payments/simulator-adapter.ts`, `apps/api/src/modules/payments/midtrans-adapter.ts`, `apps/api/src/modules/payments/webhook-service.ts`, `apps/api/src/modules/payments/routes.ts`
- Modify: `apps/api/src/app.ts`
- Test: `apps/api/src/modules/payments/payments.test.ts`

**Interfaces:**
- Consumes: `db` (`orders`, `orderItems`, `seats`, `paymentWebhookLogs`), `publishEventSeatUpdate`, `issueTicketsForOrder(tx, order)` (stubbed or wired with Task 7 — define exact signature in `modules/tickets/service.ts` or export callback).
- Produces:
  - `PaymentProvider` interface:
    - `readonly name: 'simulator' | 'midtrans'`
    - `createSession(order): Promise<{ paymentRef: string; paymentUrl: string }>`
    - `verifyWebhook(headers, rawBody, parsedBody): { valid: boolean }`
    - `parseWebhook(parsedBody): { idempotencyKey: string; orderCode: string; outcome: 'PAID' | 'FAILED' | 'EXPIRED' }`
  - Endpoints:
    - `POST /api/orders/:id/pay` (body: `{ contactName, contactEmail }`) -> validates ownership, lazily checks `expires_at <= NOW()` (if expired, releases & returns `410 Gone`), saves contact info, idempotently creates/returns `{ paymentRef, paymentUrl }`.
    - `POST /api/webhooks/payment/:provider` -> delegates verification & parsing to provider adapter, inserts `payment_webhook_logs` (`UNIQUE(provider, idempotency_key)`), handles `PENDING -> PAID | FAILED | EXPIRED` and `EXPIRED -> LATE_PAYMENT_REVIEW`.
    - `POST /api/simulator/trigger` (enabled when `PAYMENT_PROVIDER=simulator` or demo mode) -> helper used by `/mock-pay/:paymentRef` to dispatch a real HMAC-signed webhook (`success`, `failed`, `expired`, `duplicate`) to `/api/webhooks/payment/simulator`.
    - `POST /api/organizer/orders/:id/resolve-late-payment` (body: `{ resolutionNote }`) -> transitions `LATE_PAYMENT_REVIEW -> RESOLVED_OFFLINE`.

- [ ] **Step 1: Write failing payment & webhook tests in `apps/api/src/modules/payments/payments.test.ts`**

Must include:
- **Review Focus #2 (Stale checkout):** `POST /api/orders/:id/pay` on an order with `expires_at` in the past returns `410 Gone` and releases seats to `AVAILABLE`.
- **Review Focus #5 (IDOR):** Buyer B calling `POST /api/orders/:orderA/pay` receives `403`.
- **Simulator signature & idempotency (Review Focus #3):** Invalid HMAC returns `401`; valid success webhook transitions `PENDING -> PAID`, seats `HELD -> SOLD`; sending exact same webhook twice returns `200 OK` without error or duplicate side effects.
- **Midtrans SHA-512 verification:** Valid `SHA-512(order_id + status_code + gross_amount + serverKey)` passes and extracts composite `transaction_id:transaction_status`; tampered signature returns `401`.
- **Late payment edge case (Review Focus #3):** Success webhook arriving after order is `EXPIRED` transitions order to `LATE_PAYMENT_REVIEW`, leaves seats untouched (even if now owned by another buyer), excludes order from Organizer `confirmedGrossRevenueIdr`, and allows Organizer to mark `RESOLVED_OFFLINE` with `resolutionNote`.

- [ ] **Step 2: Run payment tests to verify failure**

Run: `pnpm --filter @tixflow/api test src/modules/payments/payments.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `provider.ts`, `simulator-adapter.ts`, `midtrans-adapter.ts`, `webhook-service.ts`, and `routes.ts`**

Use `crypto.timingSafeEqual` for both Simulator HMAC-SHA256 and Midtrans SHA-512 comparisons. Keep `MidtransSnapAdapter` using `fetch` against `https://app.sandbox.midtrans.com/snap/v1/transactions` with Basic Auth (`serverKey:`) and `custom_expiry` aligned to remaining hold minutes.

- [ ] **Step 4: Run payment tests to verify pass**

Run: `pnpm --filter @tixflow/api test src/modules/payments/payments.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/payments apps/api/src/app.ts
git commit -m "feat(api): add 2-step checkout, Simulator & Midtrans adapters, and idempotent webhooks"
```

---

### Task 7: Signed E-Ticket Issuance, Manual Revoke & Anti-Replay QR Gate Check-In

**Files:**
- Create: `apps/api/src/modules/tickets/qr.ts`, `apps/api/src/modules/tickets/service.ts`, `apps/api/src/modules/tickets/routes.ts`
- Modify: `apps/api/src/modules/payments/webhook-service.ts` (call `issueTicketsForOrder` inside `PENDING -> PAID` tx), `apps/api/src/app.ts`
- Test: `apps/api/src/modules/tickets/tickets.test.ts`

**Interfaces:**
- Consumes: `db` (`tickets`, `orders`, `orderItems`, `events`), `config.QR_SIGNING_SECRET`, `requireAuth`, `requireRole('ORGANIZER')`.
- Produces:
  - `signQrPayload({ ticketId, eventId }): string` and `verifyQrPayload(payload): { valid: boolean; ticketId?: string; eventId?: string }` using HMAC-SHA256 (`timingSafeEqual`).
  - `issueTicketsForOrder(tx, order)`: mints 1 `Ticket` per unit (`TIX-XXXX-XXXX`, `ownerName = order.contactName`, `ownerEmail = order.contactEmail`, `status = 'VALID'`).
  - `GET /api/tickets/me` -> returns logged-in buyer's tickets with `qrPayload`, event info, tier, seat label, and status.
  - `POST /api/organizer/tickets/:id/revoke` -> Organizer sets `VALID -> CANCELLED` (`cancelled_at = NOW()`, does not reopen seat).
  - `POST /api/checkin/verify` (body: `{ eventId, qrPayload?: string, ticketCode?: string }`) -> returns `200 { status: 'SUCCESS', ticket }`, `409 { status: 'ALREADY_USED', checkedInAt, ticket }`, or `400 { status: 'CANCELLED' | 'INVALID' }`.

- [ ] **Step 1: Write failing tests in `apps/api/src/modules/tickets/tickets.test.ts`**

Must include:
- Order `PENDING -> PAID` mints exact number of tickets (e.g. 2 seated + 2 quota = 4 tickets) with valid signed QR payloads and copied `contactName`/`contactEmail`.
- Tampered QR signature or wrong `eventId` returns `400 INVALID`.
- **Review Focus #4 (Concurrent double scan):** Two simultaneous `Promise.all` calls to `POST /api/checkin/verify` with the same valid QR -> assert exactly 1 `200 SUCCESS` and 1 `409 ALREADY_USED` with non-null `checkedInAt`.
- **Manual revoke:** Organizer revokes a `VALID` ticket -> subsequent scan returns `400 CANCELLED`, and the seat remains `SOLD`.
- **Review Focus #5 (IDOR):** Buyer B cannot see Buyer A's tickets in `GET /api/tickets/me`.

- [ ] **Step 2: Run ticket & check-in tests to verify failure**

Run: `pnpm --filter @tixflow/api test src/modules/tickets/tickets.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `qr.ts`, `service.ts`, `routes.ts`, and wire `issueTicketsForOrder` into `webhook-service.ts`**

- [ ] **Step 4: Run ticket & check-in tests (plus payment tests) to verify pass**

Run: `pnpm --filter @tixflow/api test`
Expected: PASS (all API unit & integration tests green).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/tickets apps/api/src/modules/payments apps/api/src/app.ts
git commit -m "feat(api): add signed QR e-tickets, manual revoke, and atomic anti-replay check-in"
```

---

### Task 8: Frontend — Auth, Event Catalog, Detail & Real-Time Interactive Seat Map

**Files:**
- Create: `apps/web/package.json`, `apps/web/next.config.ts`, `apps/web/tsconfig.json`, `apps/web/src/lib/api.ts`, `apps/web/src/lib/sse.ts`
- Create: `apps/web/src/app/layout.tsx`, `apps/web/src/app/page.tsx`, `apps/web/src/app/login/page.tsx`, `apps/web/src/app/events/[slug]/page.tsx`
- Create: `apps/web/src/components/navbar.tsx`, `apps/web/src/components/seat-map.tsx`, `apps/web/src/components/ticket-selector.tsx`
- Test: `apps/web/src/components/seat-map.test.tsx`

**Interfaces:**
- Consumes: API endpoints from Tasks 2, 3, 4, 5 (`/api/auth/*`, `/api/events`, `/api/events/:slug`, `/api/events/:id/stream`, `/api/orders/reserve`).
- Produces:
  - Responsive Next.js App Router storefront with Navbar (showing auth state + 1-click **Demo Buyer** & **Demo Organizer** login buttons when enabled).
  - Event Catalog with search, category filter, date/price sort, and `SOLD_OUT` badges.
  - Event Detail page with accessible **Interactive Seat Map** (`AVAILABLE`, `SELECTED`, `HELD`, `SOLD` using distinct colors + icons/aria-labels), quota `- / +` controls, 4-ticket cap indicator, active `PENDING` order banner, live SSE subscription with auto-reconnect, and "Lanjut ke Checkout" reservation action.

- [ ] **Step 1: Scaffold Next.js App Router app (`apps/web`) with Tailwind CSS, shadcn/ui base components, and Vitest + Testing Library**

- [ ] **Step 2: Write failing component test for `SeatMap`**

Test `apps/web/src/components/seat-map.test.tsx`:
- Renders `AVAILABLE`, `HELD`, `SOLD`, `SELECTED` seats with accessible labels/icons.
- Clicking `HELD` or `SOLD` seat does not trigger selection.
- Enforces max 4 total tickets across selected seats + quota.

- [ ] **Step 3: Run frontend component test to verify failure**

Run: `pnpm --filter @tixflow/web test`
Expected: FAIL.

- [ ] **Step 4: Implement `lib/api.ts`, `lib/sse.ts`, `navbar.tsx`, `seat-map.tsx`, `ticket-selector.tsx`, and pages (`/`, `/login`, `/events/[slug]`)**

- [ ] **Step 5: Run component test and Next.js typecheck/build**

Run: `pnpm --filter @tixflow/web test && pnpm --filter @tixflow/web build`
Expected: PASS & clean production build.

- [ ] **Step 6: Commit**

```bash
git add apps/web
git commit -m "feat(web): add storefront, quick demo auth, and real-time SSE interactive seat map"
```

---

### Task 9: Frontend — 2-Step Checkout, Payment Simulator UI & My Tickets (QR + Print)

**Files:**
- Create: `apps/web/src/app/checkout/[orderId]/page.tsx`, `apps/web/src/app/mock-pay/[paymentRef]/page.tsx`, `apps/web/src/app/tickets/page.tsx`
- Create: `apps/web/src/components/countdown-timer.tsx`, `apps/web/src/components/ticket-card.tsx`
- Test: `apps/web/src/components/countdown-timer.test.tsx`

**Interfaces:**
- Consumes: `GET /api/orders/:id`, `POST /api/orders/:id/pay`, `POST /api/orders/:id/cancel`, `POST /api/simulator/trigger`, `GET /api/tickets/me`.
- Produces:
  - `/checkout/[orderId]`: Server-skew-compensated countdown timer (`expiresAt`, `serverTime`), itemized summary with 5% service fee, editable 1-contact form (`contactName`, `contactEmail`), "Batalkan Pesanan", and "Bayar Sekarang" button (redirects to Simulator or triggers Midtrans Snap).
  - `/mock-pay/[paymentRef]`: Interactive Payment Simulator page with 4 buttons (`Simulate Success`, `Simulate Failed`, `Simulate Expired`, `Trigger Duplicate Webhook`) showing live webhook HTTP status & idempotency badge before redirecting to `/tickets`.
  - `/tickets`: Buyer's e-tickets rendered with crisp QR codes (`qrcode`), status badges (`VALID`, `CHECKED_IN`, `CANCELLED`), and `@media print` print-friendly PDF view.

- [ ] **Step 1: Write failing test for `CountdownTimer` (server clock-skew compensation & expiry callback)**

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @tixflow/web test src/components/countdown-timer.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement `countdown-timer.tsx`, `ticket-card.tsx`, `/checkout/[orderId]`, `/mock-pay/[paymentRef]`, and `/tickets`**

- [ ] **Step 4: Run tests & build**

Run: `pnpm --filter @tixflow/web test && pnpm --filter @tixflow/web build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web
git commit -m "feat(web): add 2-step checkout, Payment Simulator UI, and printable QR e-tickets"
```

---

### Task 10: Frontend — Organizer Dashboard, Event Creator & WebRTC QR Gate Scanner

**Files:**
- Create: `apps/web/src/app/organizer/page.tsx`, `apps/web/src/app/organizer/events/new/page.tsx`, `apps/web/src/app/organizer/events/[id]/page.tsx`, `apps/web/src/app/organizer/events/[id]/checkin/page.tsx`
- Create: `apps/web/src/components/qr-scanner.tsx`
- Test: `apps/web/src/components/qr-scanner.test.tsx`

**Interfaces:**
- Consumes: `GET/POST/PATCH/DELETE /api/organizer/events*`, `POST /api/organizer/orders/:id/resolve-late-payment`, `POST /api/organizer/tickets/:id/revoke`, `POST /api/checkin/verify`.
- Produces:
  - `/organizer`: KPI summary cards (Sold vs Capacity, Occupancy %, Confirmed Gross Revenue, Check-In Progress, Late Payment Review alert badge) and event list.
  - `/organizer/events/new`: Event creation form with 3 preset venue layout cards (`Intimate Theater`, `Concert Hall`, `Open Field`), zone activation & pricing inputs, and banner preset picker / URL input.
  - `/organizer/events/[id]`: Tier sales breakdown, recent orders table with "Tandai Selesai Offline" modal for `LATE_PAYMENT_REVIEW`, and attendee ticket list with "Revoke Tiket" action.
  - `/organizer/events/[id]/checkin`: WebRTC camera QR scanner (`html5-qrcode`) + manual `ticket_code` input fallback + instant color/icon/audio feedback for `SUCCESS`, `ALREADY_USED` (showing `checkedInAt`), and `CANCELLED`/`INVALID`.

- [ ] **Step 1: Write failing test for `QrScanner` manual fallback & status feedback rendering (`SUCCESS`, `ALREADY_USED`, `CANCELLED`)**

- [ ] **Step 2: Run test to verify failure**

Run: `pnpm --filter @tixflow/web test src/components/qr-scanner.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement Organizer dashboard pages and `qr-scanner.tsx`**

- [ ] **Step 4: Run tests & build**

Run: `pnpm --filter @tixflow/web test && pnpm --filter @tixflow/web build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web
git commit -m "feat(web): add Organizer dashboard, preset event creator, and QR gate scanner"
```

---

### Task 11: Playwright E2E, k6 "War Tiket" Load Test & Portfolio README

**Files:**
- Create: `tests/e2e/checkout-flow.spec.ts`, `playwright.config.ts`, `loadtests/war-tiket.js`, `README.md`

**Interfaces:**
- Consumes: Running full stack (`docker compose up` + API + Web).
- Produces:
  - Playwright E2E test verifying the full 2-minute portfolio demo: Quick Demo Buyer -> select seat + quota -> Checkout -> Payment Simulator (`Simulate Success` + `Trigger Duplicate Webhook` idempotency check) -> view QR e-ticket -> Quick Demo Organizer -> QR Check-In `SUCCESS` -> re-scan returns `ALREADY_USED`.
  - k6 script (`loadtests/war-tiket.js`): 500 concurrent VUs competing for a 20-ticket quota tier, asserting `sold_count === 20`, `oversold === 0`, and clean `409 Conflict` responses for the remaining 480 requests.
  - `README.md`: Project overview, architecture Mermaid diagram, 1-command local setup, 2-minute recruiter demo guide, engineering trade-offs, and how to run the k6 war-tiket benchmark.

- [ ] **Step 1: Write Playwright E2E test `tests/e2e/checkout-flow.spec.ts` and `playwright.config.ts`**

- [ ] **Step 2: Write k6 script `loadtests/war-tiket.js`**

- [ ] **Step 3: Run full test suite (Unit + Integration + Playwright E2E)**

Run: `pnpm test && pnpm test:e2e`
Expected: All tests PASS.

- [ ] **Step 4: Run k6 war-tiket benchmark against local stack (if `k6` installed; document exact command & output)**

Run: `k6 run loadtests/war-tiket.js`
Expected: 20 reservations succeeded, 0 overselling, all thresholds passed.

- [ ] **Step 5: Write `README.md` with architecture diagram, setup instructions, 2-minute demo walkthrough, and benchmark results**

- [ ] **Step 6: Commit**

```bash
git add tests/e2e playwright.config.ts loadtests README.md
git commit -m "test,docs: add Playwright E2E, k6 war-tiket load test, and portfolio README"
```
