<p align="center">
  <img src="assets/tixflow-banner.jpg" alt="TixFlow - Hybrid Event & Concert Ticketing System" width="100%" />
</p>

<h1 align="center">TixFlow</h1>

<p align="center">
  <strong>Hybrid Event &amp; Concert Ticketing System</strong><br />
  Real-time interactive seat maps, atomic anti-overselling reservations, dual-mode payment webhooks, and anti-replay QR gate check-in.
</p>

<p align="center">
  <a href="https://tixflow-taupe.vercel.app"><img src="https://img.shields.io/badge/Live_Demo-tixflow--taupe.vercel.app-D93829?style=for-the-badge&logo=vercel&logoColor=white" alt="Live Demo" /></a>
  <a href="https://tixflow-psi.vercel.app/api/health"><img src="https://img.shields.io/badge/API_Health-Online-15803D?style=for-the-badge&logo=fastify&logoColor=white" alt="API Health" /></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Status-Portfolio_Project-141413?style=flat-square" alt="Portfolio Project" />
  <img src="https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Next.js-15-141413?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js 15" />
  <img src="https://img.shields.io/badge/Fastify-5-141413?style=flat-square&logo=fastify&logoColor=white" alt="Fastify 5" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 16" />
  <img src="https://img.shields.io/badge/Redis-7-DC382D?style=flat-square&logo=redis&logoColor=white" alt="Redis 7" />
  <img src="https://img.shields.io/badge/Playwright-E2E-2EAD33?style=flat-square&logo=playwright&logoColor=white" alt="Playwright" />
  <img src="https://img.shields.io/badge/License-MIT-D93829?style=flat-square" alt="MIT License" />
</p>

---

## Table of Contents

- [Overview](#overview)
- [Interface Screenshots](#interface-screenshots)
- [Features](#features)
- [Tech Stack](#tech-stack)
- [System Architecture](#system-architecture)
- [Project Structure](#project-structure)
- [Key Engineering Highlights](#key-engineering-highlights)
- [Prerequisites & Quick Start](#prerequisites--quick-start)
- [Environment Variables](#environment-variables)
- [API Reference](#api-reference)
- [2-Minute Demo Walkthrough](#2-minute-demo-walkthrough)
- [Testing & Benchmark](#testing--benchmark)
- [Engineering Trade-offs](#engineering-trade-offs)
- [Deployment](#deployment-100-free-forever-no-credit-card)
- [Roadmap](#roadmap)
- [Documentation](#documentation)
- [Author & Contact](#author--contact)
- [License](#license)

---

## Overview

**TixFlow** is a full-stack event and concert ticketing portfolio project built as a pnpm TypeScript monorepo. Unlike standard CRUD apps, ticketing systems face real-world concurrency, state-synchronization, and payment-integrity challenges: hundreds of buyers racing for the last seat, abandoned checkouts locking inventory indefinitely, duplicate payment gateway webhooks, and forged or reused QR tickets at the venue gate.

TixFlow solves these end-to-end with PostgreSQL row-level locking (`SELECT ... FOR UPDATE`), canonical lock ordering to prevent deadlocks, Redis Pub/Sub + Server-Sent Events (SSE) for sub-second seat updates, per-provider idempotent webhooks (Built-in Simulator + Midtrans Snap Sandbox), and HMAC-signed QR tickets with atomic single-use gate verification.

> **Language Note:** The user interface copy and button labels (e.g. *"Lanjut ke Checkout"*, *"Bayar Sekarang"*) are intentionally written in **Bahasa Indonesia** to match the Indonesian concert & event ticketing market (alongside Midtrans Snap integration), while source code, API contracts, and developer documentation are written in English.

---

## Interface Screenshots

| Storefront Event Catalog (`/`) | Real-Time Interactive Seat Map (`/events/[slug]`) |
| :---: | :---: |
| ![TixFlow Event Catalog](assets/screenshots/01-catalog.png) | ![TixFlow Interactive Seat Map](assets/screenshots/02-seat-map.png) |
| **Printable QR E-Tickets (`/tickets`)** | **Organizer QR Gate Scanner (`/organizer/events/[id]/checkin`)** |
| ![TixFlow QR E-Tickets](assets/screenshots/03-tickets-qr.png) | ![TixFlow QR Gate Scanner](assets/screenshots/04-organizer-checkin.png) |

---

## Features

### Buyer Experience
- **Event Discovery & Filtering:** Search by title/venue/city, filter by category, status (`PUBLISHED`, `SOLD_OUT`, `ENDED`), and date range, or sort by date, price, and popularity.
- **Hybrid Ticket Selection:** Supports `QUOTA`-only events (standing/general admission), `SEATED`-only events, and `HYBRID` concerts combining an interactive venue seat map with standing quota tiers (up to 4 tickets per order).
- **Real-Time Seat Map (SSE):** Live seat state synchronization (`AVAILABLE`, `SELECTED`, `HELD`, `SOLD`) across all connected browsers with color + icon + ARIA accessibility indicators.
- **2-Step Checkout with Server-Synced Countdown:** 10-minute temporary hold with clock-skew-compensated countdown, transparent 5% service fee breakdown, and editable buyer contact details.
- **Dual-Mode Payment:** Instant credit-card-free checkout via the **Built-in Payment Simulator** (supporting *Success*, *Failed*, *Expired*, and *Duplicate Webhook* triggers) or **Midtrans Snap Sandbox**.
- **Printable QR E-Tickets:** Dedicated `/tickets` page displaying physical-stub e-tickets with signed QR codes (`TIX-XXXX-XXXX`) and a clean `@media print` stylesheet.

### Organizer & Gate Operations
- **Organizer Dashboard:** Real-time KPI summary per event (sold vs capacity, occupancy percentage, **Confirmed Gross Revenue** strictly from `PAID` orders, check-in progress, and a separate alert counter for `LATE_PAYMENT_REVIEW` orders).
- **Preset Venue Event Creator:** Create `DRAFT` or `PUBLISHED` events using 3 deterministic venue presets (`CONCERT_HALL`, `INTIMATE_THEATER`, `OPEN_FIELD`) and built-in SVG concert posters or custom banner URLs, protected by post-sale edit guards.
- **Late Payment & Revoke Workflows:** Mark late-settled expired orders as `RESOLVED_OFFLINE` with audit notes, or manually revoke valid tickets (`VALID -> CANCELLED`) without breaking seat audit history.
- **WebRTC QR Gate Scanner:** Mobile-friendly camera QR scanner (`html5-qrcode`) plus manual `ticket_code` fallback with instant visual and audio feedback (`SUCCESS`, `ALREADY_USED` with original timestamp, `CANCELLED`, `INVALID`).

---

## Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS v4, `lucide-react` | SSR catalog, interactive SSE seat map, checkout, simulator UI, organizer dashboard |
| **Backend API** | Fastify 5, TypeScript, Zod | High-throughput REST API, SSE stream endpoint, webhook receiver, background expiry worker |
| **Database & ORM** | PostgreSQL 16, Drizzle ORM | ACID transactions, `SELECT FOR UPDATE`, `CHECK` constraints, partial unique index |
| **Cache & Real-Time** | Redis 7 (`ioredis`), Server-Sent Events (SSE) | Pub/Sub real-time seat broadcasts, atomic Lua rate limiters |
| **Payments** | Built-in Payment Simulator + Midtrans Snap Sandbox | Pluggable `PaymentProvider` adapter with per-provider signature & idempotency verification |
| **QR & Scanning** | `qrcode`, `html5-qrcode`, Node `crypto` (HMAC-SHA256) | Tamper-proof QR payload signing, rendering, and WebRTC camera scanning |
| **Testing & Load** | Vitest, Testing Library, Playwright, k6 | Unit tests, 50-way race/deadlock integration tests, full E2E browser flow, 500-VU war-tiket load test |
| **Infrastructure** | pnpm Workspaces, Docker Compose | Single-command local PostgreSQL 16 and Redis 7 setup |

---

## System Architecture

<p align="center">
  <img src="assets/system-architecture.svg" alt="TixFlow System Architecture Diagram" width="100%" />
</p>

---

## Project Structure

```text
tixflow/
├── assets/                     # README banner, architecture SVG, and UI screenshots
├── docs/
│   ├── PRD.md                  # Product Requirements Document (functional & technical spec)
│   └── BENCHMARKS.md           # Detailed test verification & k6 war-tiket benchmark logs
├── DESIGN.md                   # Visual direction, color tokens, typography, and a11y rules
├── docker-compose.yml          # Local PostgreSQL 16 & Redis 7 with healthchecks
├── packages/
│   └── shared/                 # Zod schemas, venue presets, seat generator, shared constants
├── apps/
│   ├── api/                    # Fastify 5 API, Drizzle schema/migrations/seed, SSE, workers
│   │   └── src/modules/
│   │       ├── auth/           # Register, login, logout, ephemeral Demo Buyer, Demo Organizer
│   │       ├── events/         # Public catalog, lazy-expiry detail, organizer CRUD & KPIs
│   │       ├── orders/         # Atomic reservation engine, cancel, 10s expiry worker
│   │       ├── realtime/       # Ref-counted Redis Pub/Sub & SSE stream routes
│   │       ├── payments/       # PaymentProvider adapters (Simulator + Midtrans) & webhooks
│   │       └── tickets/        # Signed QR issuance, manual revoke, anti-replay check-in
│   └── web/                    # Next.js 15 App Router frontend (11 routes, SVG poster presets)
├── tests/e2e/                  # Playwright end-to-end checkout & check-in suite
├── loadtests/
│   └── war-tiket.js            # k6 500-VU concurrency load test script
└── playwright.config.ts        # Playwright webServer & browser runner config
```

---

## Key Engineering Highlights

### 1. Atomic Anti-Overselling & Deadlock Avoidance
`POST /api/orders/reserve` wraps every reservation inside a single PostgreSQL transaction:
- Seat IDs and tier IDs are sorted in ascending order before acquiring row locks (`SELECT ... FOR UPDATE`), so two buyers selecting overlapping seats in opposite order (`A-01, A-02` vs `A-02, A-01`) lock rows in the same global hierarchy (`orders -> seats ASC -> ticket_tiers ASC`) and do not deadlock. PostgreSQL `40P01` still gets up to 4 jittered retries as a safety net.
- Quota tiers decrement conditionally (`UPDATE ... WHERE available_quota >= qty`) backed by a database `CHECK (available_quota >= 0)` constraint.
- A partial unique index `orders_one_pending_per_user_event` on `(user_id, event_id) WHERE status = 'PENDING'` blocks seat hoarding by the same buyer.
- Abandoned holds are released by both a 10-second background sweeper (`apps/api/src/modules/orders/expiry-worker.ts`) and lazy expiry checks on reads and new reservations.

### 2. Gap-Free Real-Time Seat Sync (SSE + Redis Pub/Sub)
`GET /api/events/:id/stream` subscribes to the event's Redis Pub/Sub channel *before* querying the initial PostgreSQL snapshot. Any seat transition committed mid-query is buffered in memory, replayed right after the `snapshot` event is written, and streamed as `update` events thereafter. A single shared, ref-counted Redis subscriber serves all connected SSE clients.

### 3. Per-Provider Webhook Idempotency & Late Payment Handling
Payment gateways implement a shared `PaymentProvider` interface selected by `PAYMENT_PROVIDER=simulator | midtrans`:
- **Simulator Adapter:** Verifies `HMAC-SHA256` on the raw JSON body (`x-simulator-signature`) with `crypto.timingSafeEqual` and uses `provider_event_id` as the idempotency key.
- **Midtrans Snap Adapter:** Verifies `SHA-512(order_id + status_code + gross_amount + serverKey)` against `signature_key`, validates `gross_amount` against `orders.total_idr`, and builds a composite idempotency key (`transaction_id:transaction_status`, appending `fraud_status` for `capture` events).
- Both providers claim `(provider, idempotency_key)` in `payment_webhook_logs` via `UNIQUE` constraint and `ON CONFLICT DO NOTHING` inside the settlement transaction, returning HTTP `200` with `idempotent: true` on duplicate deliveries.
- If a successful webhook arrives after an order's 10-minute hold has expired, TixFlow never reclaims seats that another buyer may already hold. It transitions the order to `LATE_PAYMENT_REVIEW`, excludes it from confirmed revenue, and lets organizers mark it `RESOLVED_OFFLINE` with a resolution note.

### 4. Signed E-Tickets & Anti-Replay Gate Check-In
Each paid ticket receives a human-readable code (`TIX-XXXX-XXXX`, using an unambiguous 32-character alphabet without `0/O/1/I`) and an `HMAC-SHA256` QR payload (`ticketId.eventId.signature`). At the gate, `POST /api/checkin/verify` validates the signature with `timingSafeEqual`, verifies `eventId`, and executes a single atomic conditional update (`WHERE id = $id AND event_id = $eventId AND status = 'VALID'`). Concurrent or repeated scans return HTTP `409` (`ALREADY_USED`) with the original `checkedInAt` timestamp.

### 5. Security & Demo Isolation
- HTTP-only JWT cookies (`SameSite=Lax`, `Secure` in production) with `bcryptjs` password hashing.
- Production config validation (`apps/api/src/config.ts`) rejects default dev secrets and enforces `MIDTRANS_SERVER_KEY` when `PAYMENT_PROVIDER=midtrans`.
- Atomic Redis Lua rate limiters protect `/api/auth/login` (10/60s), `/api/orders/reserve` (20/60s), and `/api/checkin/verify` (60/60s).
- Quick Demo Buyer (`POST /api/auth/demo/buyer`) creates isolated ephemeral per-session buyer accounts so concurrent reviewers can test real-time seat locking across two tabs without colliding on the one-pending-order limit. Seeded showcase events set `isDemoProtected: true` so Demo Organizer cannot delete them.

---

## Prerequisites & Quick Start

**Prerequisites:**
- **Node.js** `>= 20` (declared in `engines.node` in [`package.json`](package.json))
- **pnpm** `12.31.0` (pinned in `packageManager` and `engines.pnpm` in [`package.json`](package.json); install via `npm install -g pnpm@12.31.0` or `corepack enable`)
- **Docker** (for PostgreSQL 16 and Redis 7)

```bash
# 1. Clone the repository
git clone https://github.com/sensussandi/tixflow.git
cd tixflow

# 2. Start PostgreSQL 16 and Redis 7
docker compose up -d

# 3. Copy environment template (adjust ports/secrets if needed)
cp .env.example .env

# 4. Install dependencies, run migrations, and seed sample concerts
pnpm install
pnpm db:migrate
pnpm db:seed

# 5. Build packages and start dev servers (API :4000, Web :3000)
pnpm build
pnpm dev
```

- **Web App:** `http://localhost:3000`
- **API Health Check:** `http://localhost:4000/api/health`

### Seeded Data

`pnpm db:seed` is idempotent and inserts 1 Demo Organizer (`organizer@tixflow.local` / `organizer123`) plus 3 protected showcase events:

| Event | Venue Preset | Mode | Tiers |
| :--- | :--- | :--- | :--- |
| Aurora Symphony Night | `CONCERT_HALL` | Hybrid | VIP Seated (36), Tribune Seated (60), Festival Standing (120 quota) |
| Glass Harbor Chamber | `INTIMATE_THEATER` | Seated | VIP Seated (16), Regular Seated (24) |
| Senja Open Air Festival | `OPEN_FIELD` | Quota | Early Bird (100), Presale (200), Festival (300) |

### Switching to Midtrans Snap Sandbox

Update `.env` and restart the API:

```env
PAYMENT_PROVIDER=midtrans
MIDTRANS_SERVER_KEY=SB-Mid-server-xxxx
MIDTRANS_CLIENT_KEY=SB-Mid-client-xxxx
MIDTRANS_IS_PRODUCTION=false
```

Configure your Midtrans Sandbox Payment Notification URL to `POST <your-public-api-url>/api/webhooks/payment/midtrans`.

---

## Environment Variables

All configuration keys are documented in [`.env.example`](.env.example). Never commit real `.env` files or production secrets.

| Variable | Default (`.env.example`) | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | Runtime mode (`development`, `test`, `production`) |
| `PORT` | `4000` | Fastify API port |
| `WEB_ORIGIN` | `http://localhost:3000` | Allowed CORS origin & simulator redirect base URL |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4000` | API base URL used by `apps/web` (build-time for Next.js) |
| `DATABASE_URL` | `postgresql://tixflow:tixflow@localhost:5432/tixflow` | PostgreSQL 16 connection string |
| `REDIS_URL` | `redis://localhost:6379` | Redis 7 connection string |
| `JWT_SECRET` | `change-me-in-production-min-32-chars-secret` | Signing key for HTTP-only session JWTs (must be changed in prod) |
| `QR_SIGNING_SECRET` | `change-me-qr-signing-secret-min-32-chars` | HMAC-SHA256 signing key for QR ticket payloads (must be changed in prod) |
| `ENABLE_DEMO_AUTH` | `true` | Enables 1-click Demo Buyer & Demo Organizer buttons (`403` when `false`) |
| `DEMO_AUTH_RATE_LIMIT_MAX` | `30` | Max demo auth requests per 60s per IP (`0` disables limit for local load tests) |
| `COOKIE_SAME_SITE` | `lax` | Cookie `SameSite` policy (`lax` for same-site/localhost, `none` for cross-domain deploy; forces `Secure`) |
| `PAYMENT_PROVIDER` | `simulator` | Active payment adapter (`simulator` or `midtrans`) |
| `SIMULATOR_WEBHOOK_SECRET` | `dev-simulator-webhook-secret` | HMAC-SHA256 secret for simulator webhooks |
| `MIDTRANS_SERVER_KEY` | *(empty)* | Required when `PAYMENT_PROVIDER=midtrans` |
| `MIDTRANS_CLIENT_KEY` | *(empty)* | Midtrans Snap client key |
| `MIDTRANS_IS_PRODUCTION` | `false` | `false` for Midtrans Sandbox, `true` for Production |
| `SEED_ORGANIZER_EMAIL` | `organizer@tixflow.local` | Seeded organizer login email |
| `SEED_ORGANIZER_PASSWORD` | `organizer123` | Seeded organizer login password |

---

## API Reference

| Group | Method & Path | Access | Purpose |
| :--- | :--- | :--- | :--- |
| **Auth** | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | Public / Auth | Standard buyer auth & HTTP-only cookie session |
| **Demo Auth** | `POST /api/auth/demo/buyer`, `POST /api/auth/demo/organizer` | Public (if enabled) | Ephemeral demo buyer & seeded demo organizer login |
| **Events** | `GET /api/events`, `GET /api/events/:slug` | Public | Catalog search/filter & event detail with lazy-expiry seat snapshot |
| **Real-Time** | `GET /api/events/:id/stream` | Public | Server-Sent Events (`snapshot` + live `update` seat/quota deltas) |
| **Orders** | `POST /api/orders/reserve`, `GET /api/orders/active`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | Buyer (Owner) | Atomic 10-minute seat/quota hold, active order lookup, manual cancel |
| **Checkout** | `POST /api/orders/:id/pay` | Buyer (Owner) | Save contact details & create/reuse payment session (`410` if expired) |
| **Webhooks** | `POST /api/webhooks/payment/:provider` | Signed Provider | Provider-verified idempotent settlement, expiry, failure, & late payment |
| **Simulator** | `GET /api/simulator/sessions/:paymentRef`, `POST /api/simulator/trigger` | Buyer (Owner) | Built-in interactive payment simulator endpoints |
| **Tickets** | `GET /api/tickets/me` | Buyer (Owner) | List buyer's signed QR e-tickets |
| **Organizer** | `GET/POST /api/organizer/events`, `GET/PATCH/DELETE /api/organizer/events/:id` | Organizer | Event CRUD, KPI analytics, post-sale & demo-protection guards |
| **Operations** | `POST /api/organizer/orders/:id/resolve-late-payment`, `POST /api/organizer/tickets/:id/revoke` | Organizer | Offline late-payment resolution & manual ticket revocation |
| **Check-In** | `POST /api/checkin/verify` | Organizer | Atomic anti-replay QR & manual ticket code gate verification |

---

## 2-Minute Demo Walkthrough

1. Open **[tixflow-taupe.vercel.app](https://tixflow-taupe.vercel.app)** (or `http://localhost:3000` locally) and click **Demo Buyer** in the navbar (creates an isolated ephemeral buyer session).
2. Open **Aurora Symphony Night** (`/events/aurora-symphony-night-2027`), select 1 available seat on the seat map, add 1 **Festival Standing** ticket, and click **Lanjut ke Checkout**. *(Tip: open the same event in an incognito window beforehand to watch the seat switch to `HELD` in real time via SSE.)*
3. On `/checkout/:orderId`, inspect the server-synced 10-minute countdown, confirm contact details, and click **Bayar Sekarang**.
4. On `/mock-pay/:paymentRef`, click **Simulate Success** (`PAID`, `idempotent: false`). Immediately click **Trigger Duplicate Webhook** to verify HTTP `200`, `DUPLICATE`, and `idempotent: true` with zero duplicate tickets created.
5. Click **Lihat E-Ticket Saya** (`/tickets`) to inspect the 2 signed QR e-tickets (`TIX-XXXX-XXXX`) and print layout. Copy one ticket code.
6. Click **Keluar**, then click **Demo Organizer**. Open **Dashboard EO** (`/organizer`), open **QR Scanner** on Aurora Symphony Night, paste the copied ticket code into **Kode Tiket Manual**, and click **Verifikasi Tiket**. The first scan returns green (`SUCCESS`); submitting the same code again returns amber (`ALREADY_USED`) with the prior check-in timestamp.

---

## Testing & Benchmark

### Unit, Integration & E2E Tests

```bash
# Unit & integration tests (requires Docker Postgres 16 + Redis 7)
pnpm test
pnpm typecheck

# Playwright end-to-end browser flow
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
```

If port `3000` is occupied locally, override the web port with `PLAYWRIGHT_WEB_PORT=3100 pnpm test:e2e`.

### k6 "War Tiket" Load Test (500 VUs vs 20 Tickets)

`loadtests/war-tiket.js` creates a temporary 20-ticket quota event, fires 500 concurrent VUs (`POST /api/auth/demo/buyer` -> `POST /api/orders/reserve`), and verifies in `teardown()` that `availableQuota === 0` and `oversold === 0`:

```bash
# Recommended: native k6 CLI against local API
k6 run -e BASE_URL=http://127.0.0.1:4000 loadtests/war-tiket.js

# Alternative: Docker k6 (bash / zsh)
docker run --rm --add-host=host.docker.internal:host-gateway -i grafana/k6 \
  run -e BASE_URL=http://host.docker.internal:4000 - < loadtests/war-tiket.js
```

**Latest verification summary:** All 70 unit/integration tests, TypeScript checks, local Playwright E2E, k6 zero-overselling invariants (`20 x 201`, `0` oversold), and a full live production browser QA pass across all 10 routes on `https://tixflow-taupe.vercel.app` (`0` page errors, `0` 5xx responses) passed. Full dated run tables and latency breakdowns are archived in [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md).

> [!NOTE]
> **Windows / Docker Desktop Compatibility Note:** When running `grafana/k6` inside Docker Desktop on Windows against `host.docker.internal`, the VM network bridge can refuse a small fraction of simultaneous TCP SYN dials at `t=0`. That behavior is specific to the Windows Docker Desktop bridge environment; run native `k6` directly on the host for clean 500/500 connection bursts (details in [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)).

---

## Engineering Trade-offs

- **PostgreSQL row locks over Redis stock counters:** Keeping PostgreSQL as the single source of truth eliminates split-brain inventory bugs across cancellations, expirations, and late webhooks.
- **SSE over WebSockets:** Seat map updates are server-to-client broadcasts; SSE works over plain HTTP with native browser reconnection and lower operational overhead.
- **10-second polling sweeper + lazy expiry:** Avoids adding a separate BullMQ worker deployment while guaranteeing expired holds are never permanently stuck.
- **Deterministic venue presets over a drag-and-drop editor:** Three fixed zone-to-row presets keep seat generation and mobile grid rendering reliable while focusing engineering effort on concurrency, payment idempotency, and check-in integrity.
- **Preset SVG covers / URLs over S3/MinIO:** Keeps local setup self-contained with only PostgreSQL and Redis.

---

## Deployment (100% Free Forever, No Credit Card)

TixFlow is deployed on a 100% free, no-credit-card stack (**Vercel** for both Frontend & Serverless API + **Neon** PostgreSQL + **Upstash** Redis):

- **Live Web App:** https://tixflow-taupe.vercel.app
- **Live API Health:** https://tixflow-psi.vercel.app/api/health

To deploy your own instance:

1. **PostgreSQL 16 ([Neon](https://console.neon.tech)):** Create a `tixflow` database, copy the `postgresql://...?sslmode=require` connection string, and run `DATABASE_URL=... pnpm db:migrate && pnpm db:seed`.
2. **Redis 7 ([Upstash](https://console.upstash.com) or Vercel Redis):** Create a free Redis database and copy the `rediss://...` TLS URL for `REDIS_URL`.
3. **Backend API ([Vercel](https://vercel.com/new)):** Import `sensussandi/tixflow` with **Root Directory** = `apps/api` (uses [`apps/api/vercel.json`](apps/api/vercel.json) and [`apps/api/api/index.mjs`](apps/api/api/index.mjs)). Add `DATABASE_URL`, `REDIS_URL`, `NODE_ENV=production`, `COOKIE_SAME_SITE=none`, `ENABLE_DEMO_AUTH=true`, `DEMO_AUTH_RATE_LIMIT_MAX=30`, `PAYMENT_PROVIDER=simulator`, strong `JWT_SECRET`/`QR_SIGNING_SECRET`/`SIMULATOR_WEBHOOK_SECRET`, and `WEB_ORIGIN`.
4. **Frontend Web ([Vercel](https://vercel.com/new)):** Import `sensussandi/tixflow` with **Root Directory** = `apps/web` (uses [`apps/web/vercel.json`](apps/web/vercel.json)) and set `NEXT_PUBLIC_API_URL` to your deployed API URL. Then update `WEB_ORIGIN` on the API project to match your frontend URL and redeploy.

---

## Roadmap

- Virtual waiting room / queue for high-demand ticket drops.
- Multi-tenant organizer workspaces with split payouts and promo/voucher engine.
- Automated refund & ticket transfer workflows.
- Scheduled 24-hour public demo data reset job.

---

## Documentation

- [Product Requirements Document (`docs/PRD.md`)](docs/PRD.md)
- [Visual & UI Design Direction (`DESIGN.md`)](DESIGN.md)
- [Verification & Benchmark Logs (`docs/BENCHMARKS.md`)](docs/BENCHMARKS.md)

---

## Author & Contact

- **Project Status:** Full-Stack Portfolio Project
- **Author:** Sensus Sandi
- **GitHub:** [@sensussandi](https://github.com/sensussandi)
- **Email:** sensussandi74@gmail.com

Feel free to open an issue on GitHub or reach out via email for questions, feedback, or collaboration.

---

## License

This project is licensed under the [MIT License](LICENSE).
