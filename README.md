# TixFlow

TixFlow is a full-stack event and concert ticketing application built as a TypeScript monorepo (`Next.js 15`, `Fastify 5`, `PostgreSQL 16`, `Redis 7`, `Drizzle ORM`). It handles hybrid ticketing (interactive seated maps plus standing quota tiers), atomic 10-minute reservations, dual-mode payment webhooks (built-in simulator and Midtrans Snap Sandbox), signed QR e-tickets, and an organizer dashboard with anti-replay gate check-in.

## System Architecture

```mermaid
flowchart LR
  Buyer["Buyer Browser (Next.js)"] -->|REST + Cookies| API["Fastify API (:4000)"]
  Org["Organizer & Gate Scanner"] -->|REST + WebRTC QR| API
  Buyer <-->|SSE /api/events/:id/stream| API
  API -->|ACID TX, FOR UPDATE, Partial Index| PG[("PostgreSQL 16")]
  API -->|Pub/Sub seat updates & Lua rate limits| Redis[("Redis 7")]
  API -->|10s expiry worker| PG
  API -->|createSession| Pay["Simulator or Midtrans Snap"]
  Pay -->|Signed Webhook POST| API
```

The monorepo is split into three workspace packages:

- `packages/shared`: Zod request/response schemas, deterministic venue presets (`INTIMATE_THEATER`, `CONCERT_HALL`, `OPEN_FIELD`), seat generator, and shared constants (`MAX_TICKETS_PER_ORDER = 4`, `HOLD_DURATION_SECONDS = 600`, `SERVICE_FEE_RATE = 0.05`).
- `apps/api`: Fastify 5 API with Drizzle ORM, PostgreSQL transactions, Redis Pub/Sub + SSE streaming, payment provider adapters, HMAC-signed e-tickets, and a 10-second order expiry worker.
- `apps/web`: Next.js 15 App Router frontend with 11 compiled routes covering catalog discovery, live SSE seat maps, two-step checkout, payment simulator UI, printable QR e-tickets, organizer KPIs, event creation, and WebRTC/manual gate check-in.

## Key Engineering Highlights

### Atomic anti-overselling and deadlock avoidance

`POST /api/orders/reserve` wraps every reservation inside a single PostgreSQL transaction:

- Seat IDs and tier IDs are sorted in ascending order before acquiring row locks (`SELECT ... FOR UPDATE`), so two buyers selecting overlapping seats in opposite order (`A-01, A-02` vs `A-02, A-01`) lock rows in the same global hierarchy (`orders -> seats ASC -> ticket_tiers ASC`) and do not deadlock. Deadlock error `40P01` still gets up to 4 jittered retries as a safety net.
- Quota tiers decrement conditionally (`UPDATE ... WHERE available_quota >= qty`) inside the transaction.
- The `orders` table defines a partial unique index `orders_one_pending_per_user_event` on `(user_id, event_id) WHERE status = 'PENDING'` to block seat hoarding by the same buyer.
- Abandoned holds are released by both a 10-second background worker (`apps/api/src/modules/orders/expiry-worker.ts`) and lazy expiry checks during reads and new reservations, so expired seats never stay stuck if the worker pauses.

### Real-time seat sync with SSE and Redis Pub/Sub

`GET /api/events/:id/stream` subscribes to the event's Redis channel before reading the initial snapshot from PostgreSQL. Updates committed mid-query are buffered in memory, replayed right after the `snapshot` event is written, and streamed as `update` events thereafter. Post-commit publish errors are logged without rolling back completed reservations.

### Per-provider webhook idempotency and late payment handling

Payment gateways implement a shared `PaymentProvider` interface selected by `PAYMENT_PROVIDER=simulator | midtrans`:

- **Simulator adapter**: verifies `HMAC-SHA256` on the raw JSON body (`x-simulator-signature`) with timing-safe comparison and uses `provider_event_id` as the idempotency key.
- **Midtrans Snap adapter**: verifies `SHA-512(order_id + status_code + gross_amount + serverKey)` against `signature_key` and builds a composite idempotency key (`transaction_id:transaction_status`, appending `fraud_status` for `capture` events).
- Both providers claim `(provider, idempotency_key)` in `payment_webhook_logs` via `UNIQUE` constraint and `ON CONFLICT DO NOTHING` before touching orders, returning HTTP `200` with `idempotent: true` on replays.
- When a successful payment webhook arrives after an order's 10-minute hold has expired, TixFlow does not reclaim seats that another buyer may already hold. It moves the order to `LATE_PAYMENT_REVIEW`, excludes it from confirmed gross revenue, and lets organizers mark it `RESOLVED_OFFLINE` with a resolution note.

### Signed e-tickets and anti-replay check-in

Each ticket receives a human-readable code (`TIX-XXXX-XXXX`, using a 32-character alphabet without ambiguous `0/O/1/I`) and an `HMAC-SHA256` QR payload (`ticketId.eventId.signature`). At the gate, `POST /api/checkin/verify` checks the signature with `crypto.timingSafeEqual`, checks `eventId` ownership, and runs an atomic conditional update (`WHERE id = $id AND event_id = $eventId AND status = 'VALID'`). Re-scanning returns HTTP `409` (`ALREADY_USED`) with the original `checkedInAt` timestamp. Organizers can also revoke a valid ticket (`CANCELLED`) without reopening the seat to preserve the audit trail.

### Other security and reliability details

- JWT sessions stored in HTTP-only cookies (`SameSite=Lax`, `Secure` when `NODE_ENV=production`).
- Production config validation in `apps/api/src/config.ts` rejects default dev secrets and requires `MIDTRANS_SERVER_KEY` when `PAYMENT_PROVIDER=midtrans`.
- Redis Lua script rate limiters protect `/api/auth/login` (10 requests / 60s per IP + email), `/api/orders/reserve` (20 requests / 60s per user), and `/api/checkin/verify` (60 requests / 60s per IP + staff ID).
- Ephemeral demo buyer accounts (`POST /api/auth/demo/buyer`) isolate concurrent reviewers so two tabs do not collide on the one-pending-order limit. Seeded showcase events set `isDemoProtected: true` so Demo Organizer cannot delete them.

## Seeded Data

`pnpm db:seed` is idempotent and inserts one organizer account plus three published events:

| Event | Venue Preset | Mode | Tiers |
| :--- | :--- | :--- | :--- |
| Aurora Symphony Night | `CONCERT_HALL` | Hybrid | VIP Seated (36), Tribune Seated (60), Festival Standing (120 quota) |
| Glass Harbor Chamber | `INTIMATE_THEATER` | Seated | VIP Seated (16), Regular Seated (24) |
| Senja Open Air Festival | `OPEN_FIELD` | Quota | Early Bird (100), Presale (200), Festival (300) |

Default seeded organizer credentials (from `.env.example`): `organizer@tixflow.local` / `organizer123`.

## Quick Start

Prerequisites: Node.js 20+, pnpm 12+, Docker (for PostgreSQL 16 and Redis 7).

```bash
# 1. Start PostgreSQL 16 and Redis 7
docker compose up -d

# 2. Optional: copy environment template to .env and adjust secrets/ports if needed
cp .env.example .env

# 3. Install dependencies, run migrations, and seed sample events
pnpm install
pnpm db:migrate
pnpm db:seed

# 4. Build shared/API/web packages and start dev servers (API :4000, Web :3000)
pnpm build
pnpm dev
```

API health check: `http://localhost:4000/api/health`  
Web app: `http://localhost:3000`

### Switching to Midtrans Snap Sandbox

Set these variables in `.env` and restart the API:

```env
PAYMENT_PROVIDER=midtrans
MIDTRANS_SERVER_KEY=SB-Mid-server-xxxx
MIDTRANS_CLIENT_KEY=SB-Mid-client-xxxx
MIDTRANS_IS_PRODUCTION=false
```

Point your Midtrans Sandbox notification URL to `POST /api/webhooks/payment/midtrans`.

## 2-Minute Demo Walkthrough

1. Open `http://localhost:3000` and click **Demo Buyer** in the top navigation bar. This creates an isolated ephemeral buyer session.
2. Open **Aurora Symphony Night** (`/events/aurora-symphony-night-2027`), pick 1 available seat from the seat map, add 1 **Festival Standing** ticket, and click **Lanjut ke Checkout**.
3. On `/checkout/:orderId`, inspect the live server-synced 10-minute countdown, edit the contact name/email if desired, and click **Bayar Sekarang**.
4. On `/mock-pay/:paymentRef`, click **Simulate Success** to send a signed simulator webhook and verify status changes to `PAID` with `idempotent: false`. Click **Trigger Duplicate Webhook** right after to confirm HTTP `200`, `DUPLICATE`, and `idempotent: true` without creating extra tickets.
5. Click **Lihat E-Ticket Saya** (`/tickets`) to see the 2 signed QR e-tickets (`TIX-XXXX-XXXX`) and print layout. Copy one ticket code.
6. Click **Keluar**, then click **Demo Organizer**. Open **Dashboard EO** (`/organizer`), click **QR Scanner** on Aurora Symphony Night, paste the copied ticket code into **Kode Tiket Manual**, and click **Verifikasi Tiket**. The first scan returns green (`SUCCESS`); submitting the same code a second time returns amber (`ALREADY_USED`) with the prior check-in timestamp.

To observe live SSE updates, open the same event page in a second browser window (incognito) before reserving a seat in the first window.

## Running Tests

### Unit and integration tests

Requires PostgreSQL 16 and Redis 7 running via Docker Compose:

```bash
pnpm test
pnpm typecheck
```

Verified on 2026-12-26 (local Windows 11, Node `v22.16.0`, Docker Postgres 16 + Redis 7):

- `@tixflow/shared`: 1 file, 5/5 tests passed
- `@tixflow/api`: 7 files, 51/51 tests passed (includes 50 concurrent buyers racing for 5 quota tickets, lazy/worker expiry, webhook signature & idempotency, late payment review, SSE update delivery within 500ms, signed QR issuance, revoke, and anti-replay check-in)
- `@tixflow/web`: 3 files, 12/12 tests passed
- `pnpm typecheck`: passed across all 3 packages

### Playwright E2E

The Playwright config (`playwright.config.ts`) builds and starts `@tixflow/api` (`:4000`) and serves the built `@tixflow/web` bundle (`:3000`, overrideable via `PLAYWRIGHT_WEB_PORT` / `PLAYWRIGHT_API_PORT` if those ports are occupied), then executes the full 6-step buyer-to-gate-scanner flow in `tests/e2e/checkout-flow.spec.ts`.

```bash
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
```

If port 3000 is already occupied on your machine (for example by another local service):

```bash
# PowerShell
$env:PLAYWRIGHT_WEB_PORT='3100'; pnpm test:e2e

# bash / zsh
PLAYWRIGHT_WEB_PORT=3100 pnpm test:e2e
```

Verified on 2026-12-26 with `PLAYWRIGHT_WEB_PORT=3100`: `1 passed (13.0s)` (`checkout-flow.spec.ts` completed in `4.0s` with zero `pageerror` events).

## War-Tiket Load Test (k6)

`loadtests/war-tiket.js` creates a temporary `OPEN_FIELD` published event with a 20-ticket `QUOTA` tier, runs 500 concurrent VUs (1 iteration each: `POST /api/auth/demo/buyer` followed by `POST /api/orders/reserve` for 1 ticket), and verifies in `teardown()` that `availableQuota === 0`, `heldCount + soldCount === 20`, and `oversold === 0`.

Start the built API server (`node apps/api/dist/server.js`) against Postgres and Redis, then run:

```bash
# With local k6 CLI
k6 run -e BASE_URL=http://127.0.0.1:4000 loadtests/war-tiket.js

# With Docker (bash / zsh)
docker run --rm --add-host=host.docker.internal:host-gateway -i grafana/k6 \
  run -e BASE_URL=http://host.docker.internal:4000 - < loadtests/war-tiket.js
```

```powershell
# With Docker (PowerShell)
Get-Content -Raw loadtests/war-tiket.js | docker run --rm --add-host=host.docker.internal:host-gateway -i grafana/k6 `
  run -e BASE_URL=http://host.docker.internal:4000 -
```

### Real observed results (2026-12-26)

Environment: single local Node.js `v22.16.0` API process (`node apps/api/dist/server.js`, default `pg.Pool` max 10 connections, default libuv threadpool), Docker `grafana/k6:latest` targeting `http://host.docker.internal:4000`, Docker Postgres 16 + Redis 7 on Windows.

| Run | VUs | TCP Dial Refused (`auth_failed`) | Authenticated VUs | `reserve_201` | `reserve_409` | `reserve_other` | Teardown `availableQuota` | `oversold` | `auth_duration` p95 | `reserve_duration` p95 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- | :--- |
| Run 1 | 500 | 29 | 471 | 20 | 451 | 0 | 0 | 0 | not split | not split |
| Run 2 | 500 | 59 | 441 | 20 | 421 | 0 | 0 | 0 | 29.96s | 1.52s |

Notes from those runs:

- Both runs exited with code `99` solely because Docker Desktop's `host.docker.internal` bridge (`192.168.65.254:4000`) refused 29 (Run 1) and 59 (Run 2) simultaneous TCP SYN connections at `t=0`, tripping the strict `auth_failed == 0` and `reserve_409 == 480` thresholds.
- Every single authenticated request returned either `201` (exact count `20`) or `409` (`0` unexpected errors, `0` overselling).
- In Run 2, `auth_duration` (`avg=26.15s`, `med=29.72s`, `p95=29.96s`) dominated total time because 441 simultaneous `POST /api/auth/demo/buyer` calls each ran `bcrypt.hash(..., 10)` on Node's default 4-thread libuv pool. Once authenticated, `POST /api/orders/reserve` (`avg=1.35s`, `med=1.27s`, `p95=1.52s`, `max=11.37s`) serialized cleanly through `SELECT ... FOR UPDATE` on the single quota row.
- Running `k6` natively on the same host (without Docker Desktop's VM proxy) avoids bridge SYN drops, and pre-generating buyer cookies or raising `UV_THREADPOOL_SIZE` avoids measuring bcrypt CPU contention if you only want to benchmark reservation throughput.
- Each load test run leaves its temporary `OPEN_FIELD` event (`isDemoProtected: false`) in Postgres because `orders.event_id` uses `ON DELETE RESTRICT`; its 20 `PENDING` holds auto-expire after 10 minutes.

## Engineering Trade-offs

- **PostgreSQL row locks over Redis stock counters**: Keeping PostgreSQL as the source of truth avoids split-brain sync bugs between Redis and the DB across payment failures, manual cancellations, and late webhooks. The trade-off is single-row lock serialization on hot quota tiers (`p95=1.52s` at 441 simultaneous reservations on one process), which is acceptable for typical venue drops without adding a queue/waiting room.
- **SSE over WebSockets**: Seat updates are strictly server-to-client broadcasts. SSE works over standard HTTP with automatic browser reconnection and lower operational overhead than full-duplex WebSockets.
- **10-second polling worker plus lazy expiry**: An in-process `setInterval` sweep paired with lazy expiry avoids running BullMQ and a separate worker service while still preventing permanent orphan holds.
- **Deterministic venue presets over a drag-and-drop editor**: Three fixed zone-to-row presets keep the seat generator and responsive seat grid predictable, leaving more effort for concurrency, payment idempotency, and check-in correctness.
- **Banner URLs and preset SVGs over object storage**: Event banners reference local SVG presets or external `http(s)` URLs so local setup only needs PostgreSQL and Redis (no S3/MinIO).
- **Manual late-payment resolution over automated refunds**: Late settlements route to `LATE_PAYMENT_REVIEW` for offline organizer handling instead of issuing automatic refunds or stealing seats from another buyer.
