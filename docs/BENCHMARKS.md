# Verification & War-Tiket Benchmark Log

This document records detailed test verification runs and k6 concurrency benchmark results for TixFlow, kept separate from `README.md` so the main repository page stays concise.

## Test Suite Verification (2026-12-26)

- **Environment:** Windows 11, Node.js `v22.16.0`, pnpm `12.31.0`, Docker PostgreSQL 16 + Redis 7.
- **Unit & Integration (`pnpm test`):**
  - `@tixflow/shared`: 1 file, **5/5 passed**
  - `@tixflow/api`: 7 files, **51/51 passed** (includes 50-way quota race, crossed-order anti-deadlock, lazy/worker expiry, webhook signature & idempotency, late payment review, `< 500ms` SSE delivery, signed QR issuance, revoke, and concurrent double-scan check-in)
  - `@tixflow/web`: 3 files, **12/12 passed**
- **Typecheck (`pnpm typecheck`):** 0 errors across all 3 workspace packages.
- **Playwright E2E (`PLAYWRIGHT_WEB_PORT=3100 pnpm test:e2e`):** **1/1 passed** (`13.0s` total, `4.0s` test runtime, 0 `pageerror` events).

## k6 "War Tiket" Load Test (500 VUs vs 20 Tickets)

Script: [`loadtests/war-tiket.js`](../loadtests/war-tiket.js)

### Environment
- Single local Node.js `v22.16.0` API process (`node apps/api/dist/server.js`, default `pg.Pool` max 10 connections, default 4-thread libuv pool)
- Docker PostgreSQL 16 + Redis 7 on Windows 11
- Docker `grafana/k6:latest` targeting `http://host.docker.internal:4000`

### Observed Results

| Run | VUs | Bridge TCP Refused (`auth_failed`) | Authenticated VUs | `reserve_201` | `reserve_409` | `reserve_other` | Teardown `availableQuota` | `oversold` | `auth_duration` p95 | `reserve_duration` p95 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- | :--- |
| Run 1 | 500 | 29 | 471 | 20 | 451 | 0 | 0 | 0 | not split | not split |
| Run 2 | 500 | 59 | 441 | 20 | 421 | 0 | 0 | 0 | 29.96s | 1.52s |

### Analysis

- **Zero overselling:** Every connected VU received either `201 Created` (exact count `20`) or `409 Conflict` (`0` unexpected errors, `0` oversold, `availableQuota === 0` verified in `teardown()`).
- **Auth vs Reservation latency:** In Run 2, `auth_duration` (`avg=26.15s`, `med=29.72s`, `p95=29.96s`) dominated wall-clock time because 441 simultaneous `POST /api/auth/demo/buyer` requests each ran `bcrypt.hash(..., 10)` on Node's default 4-thread libuv pool. Once authenticated, `POST /api/orders/reserve` (`avg=1.35s`, `med=1.27s`, `p95=1.52s`, `max=11.37s`) serialized cleanly through `SELECT ... FOR UPDATE` on the single quota row.

> [!NOTE]
> **Windows / Docker Desktop Compatibility Caveat**
> The `auth_failed` counts (29 in Run 1, 59 in Run 2) and k6 exit code `99` above are specific to running `grafana/k6` inside Docker Desktop on Windows over the `host.docker.internal` VM bridge (`192.168.65.254:4000`), which drops some simultaneous TCP SYN connections at `t=0`. Running native `k6` directly on the host avoids the VM bridge bottleneck, and raising `UV_THREADPOOL_SIZE` (or pre-generating buyer cookies) isolates reservation throughput from bcrypt CPU contention.
