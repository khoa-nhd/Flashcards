# Performance Deep Dive and Optimization Roadmap

**Repository:** `D:\DangKhoa\project\flashcards`  
**Stack:** React 19 + Vite 8 SPA · Hono 4 on Node 24 · Vercel (single function) · Supabase Postgres (PostgREST + RLS + RPC)  
**Schema version audited:** 21 (`supabase/migrations/20261103090000_pvp.sql`)  
**Date:** 5 November 2026  
**Status:** Read-only audit. No production, infrastructure, or schema changes were made.

---

## How to read this

This document is a priority-ordered roadmap, not a grab bag of best practices. Every recommendation is tied to something observed in this repository or measured against the deployed site. Where a fact could not be verified without owner access, it is labelled **Unverified** and paired with the exact command or dashboard check needed to confirm it.

Sections:

1. [Executive summary](#1-executive-summary)
2. [Measured baseline](#2-measured-baseline)
3. [The topology problem](#3-the-topology-problem)
4. [Area 1 — Server response and TTFB](#4-area-1--server-response-and-ttfb)
5. [Area 2 — Database and query performance](#5-area-2--database-and-query-performance)
6. [Area 3 — Multi-layer caching](#6-area-3--multi-layer-caching)
7. [Area 4 — Frontend and static assets](#7-area-4--frontend-and-static-assets)
8. [The hidden fifth bottleneck — write-path fan-out](#8-the-hidden-fifth-bottleneck--write-path-fan-out)
9. [Prioritized roadmap (P0 / P1 / P2)](#9-prioritized-roadmap)
10. [Verification playbook](#10-verification-playbook)
11. [Appendices](#11-appendices)

---

## 1. Executive summary

The site is not slow because React is slow, or because Postgres lacks an index. It is slow because a request from Vietnam travels through a chain of four hops on three continents before it touches data:

```
Browser (Vietnam)
  → Vercel edge, Hong Kong (hkg1)
    → Vercel function, Washington DC (iad1)
      → Supabase Postgres / PostgREST, likely Sydney (ap-southeast-2)
```

Every authenticated API request pays that triangle. A review answer then performs **17–26 sequential PostgREST/Auth round trips** for a 2,500-card account, including two full reads of the user's vocabulary, before it returns. The measured medians reflect this: HTML TTFB around 0.5 s on a warm edge cache, but API TTFB from 0.9 s to 1.7 s and occasional multi-second outliers.

### The five findings that matter

| # | Finding | Evidence | Leverage |
|---|---|---|---|
| 1 | **Function and database are on opposite sides of the Pacific.** | `X-Vercel-Id` shows `hkg1::iad1`; Supabase DB resolves to Sydney (`2406:da1c:…`, AS16509). | **Highest.** Co-locating the function with the DB removes roughly 200–250 ms per DB round trip. |
| 2 | **Each write fans out into a dozen or more sequential queries.** | `POST /api/review-action` → `recordDay()` → `StudyGoalsService.progress()` → `listLiveRecords()` + `addedOn()` → `listEntries()` + `studyDayCounts` + `recordStudyDay` + `listMetStudyDays` + `coveredDays()` → `GameService.sync()` → `gameAfter()`. | **Very high.** One aggregate RPC can replace most of it. |
| 3 | **Read endpoints over-fetch every live card or every entry.** | `/api/vocabulary`, `/api/review-queue`, `/api/plan`, `/api/weak-words`, `/api/study-goals`, `/api/game`, `/api/export` each call `listLiveRecords()` or `listEntries()`. | **High.** Aggregate in SQL; paginate the rest. |
| 4 | **The initial bundle is 965 KB raw / 270 KB gzip because all 23 pages are statically imported.** | `src/App.tsx` imports every page; Vite emits one `index-*.js`. | **Medium-high.** Route-level `lazy()` cuts the first load substantially. |
| 5 | **No shared cache layer exists.** | Only a 30 s in-process `settingsCache` and a 60 s schema-version cache. Serverless instances are ephemeral and duplicated. | **Medium.** Redis removes repeated reads and protects Postgres. |

### Expected outcome by stage

These are planning targets, not guarantees. The P0 column assumes the Supabase region is confirmed as Sydney and the function is moved to `syd1`. The P2 column assumes the SQL, cache, and frontend work is complete.

| Metric | Current | P0 target | P2 target |
|---|---|---|---|
| API TTFB, p50 (Vietnam → edge) | 0.9–1.7 s | 0.35–0.55 s | 0.25–0.40 s |
| API TTFB, p95 | 2.8–3.8 s | 1.0 s | 0.7 s |
| Review answer server time | 1.5–4 s (est.) | 0.6–1.2 s | 0.2–0.4 s |
| Initial JS, gzip | 270 KB | 270 KB (unchanged in P0) | 120–160 KB |
| DB round trips per answer | 17–26 | 14–23 | 4–6 |
| Cold start, function | Unmeasured | Measure | < 800 ms |

The single most valuable hour of work is confirming the Supabase region and changing one line in `vercel.json`. Do that before touching SQL.

---

## 2. Measured baseline

### 2.1 Method

Production timings were collected from a single vantage point in Vietnam with `curl.exe` on Windows. The in-app browser was unavailable, so no Lighthouse trace, CPU profile, or RUM data exists. Each sample records:

- `time_starttransfer` — time to first byte, including DNS, TCP, TLS, edge, function, and origin.
- `time_appconnect` — time after TLS completes, a rough proxy for "server after network setup".
- Response headers (`X-Vercel-Cache`, `Age`, `X-Vercel-Id`, `Cache-Control`).

Five samples per endpoint, two runs on different occasions. The network path to Hong Kong was visibly variable, so treat medians as the signal and maxima as noise, not as server performance.

### 2.2 Production HTTP results

**Run A**

| Endpoint | TTFB min | TTFB median | TTFB max | Server after TLS (median) | Cache status |
|---|---:|---:|---:|---:|---|
| `/` (HTML) | 0.316 s | 0.504 s | 3.832 s | 0.073 s | `HIT`, `Age: 536` |
| `/api/health` | 0.467 s | 0.881 s | 1.176 s | 0.546 s | `MISS`, `no-store` |
| `/api/config` | 0.467 s | 1.021 s | 2.836 s | 0.299 s | `MISS`, `no-store` |
| `/assets/index-DIXE9ZGL.js` | — | 0.442 s | — | — | `HIT`, `Age: 485` |

**Run B**

| Endpoint | TTFB median |
|---|---:|
| `/` (HTML) | 1.910 s |
| `/api/health` | 1.258 s |
| `/api/config` | 1.673 s |

Earlier cold samples were worse: HTML 2.294 s, health 2.747 s, config 2.524 s, with one 13.061 s outlier. That outlier is almost certainly network or edge scheduling, not application code, but it is a reminder that the current path has no latency budget to spare.

**What the headers say**

- `X-Vercel-Cache: HIT` with `Age` in the hundreds of seconds on `/` and hashed assets confirms Vercel's edge cache is working despite `Cache-Control: public, max-age=0, must-revalidate`.
- API responses are `no-store` and `MISS`. They cannot be edge-cached because they carry `Authorization`, which Vercel refuses to cache.
- `X-Vercel-Id` format `hkg1::iad1::…` means the edge PoP is Hong Kong and the function region is Washington DC (`iad1`).
- No `alt-svc` header was advertised on the HTTP/1.1 response, and Windows `curl.exe` has no `--http2`, so HTTP/2 or HTTP/3 support remains **Unverified**. Check with `curl --http2 -I` from a Unix host or Chrome DevTools → Protocol.

### 2.3 Supabase region evidence

```
db.nexrcrliyxtelxkujphe.supabase.co
  → 2406:da1c:10e4:6400:3673:1461:6783:27d4
  → GeoIP: Sydney, AU
  → AS16509 (Amazon)
```

Supabase's direct database hostname resolves to an AWS Sydney address, which strongly indicates project region `ap-southeast-2`. This is **inferred, not confirmed**. Confirm at **Supabase Dashboard → Project Settings → Infrastructure → Region** before changing Vercel regions; moving the function to the wrong continent would make latency worse.

**Confirmed 2026-12-10 by the owner: the Supabase region is Sydney (`ap-southeast-2`).** `vercel.json` now has `"regions": ["syd1"]`. Before/after medians of `GET /api/pvp` are still to be recorded here after the deploy (the `x-vercel-id` header should contain `::syd1`; expect the median to drop by at least 40%).

Independent confirmation: `GET https://nexrcrliyxtelxkujphe.supabase.co/rest/v1/` returned `401` with `CF-RAY: …-HKG` and `Server: cloudflare`, TTFB 1.212 s. The REST edge is Hong Kong, but the database behind it is the origin that matters for query latency.

### 2.4 Local build measurements

Built with the repository's Vite 8 configuration. Gzip and Brotli sizes are transfer sizes.

| Artifact | Raw | Gzip | Brotli |
|---|---:|---:|---:|
| `dist/assets/index-*.js` | 965,128 B (941.7 KiB) | 270.3 KiB | 216.5 KiB |
| `dist/assets/index-*.css` | 70.8 KiB | 13.5 KiB | 11.4 KiB |
| `dist/assets/supabase-auth-*.js` (lazy) | 212.0 KiB | 54.3 KiB | 46.0 KiB |
| `dist-server/index.js` (self-host bundle) | 549,870 B | — | — |

The main bundle contains React, the router, every page, the offline store, the FSRS scheduler, the game logic, and ten font CSS imports. The `supabase-auth` chunk is already split, which proves the build can split; the pages simply are not.

**Caveat:** the deployed asset is `index-DIXE9ZGL.js`; the local build produced `index-DYnGMOYp.js`. The production build is newer or built from a different commit. Re-run `npm run build` on the deployed commit before treating these numbers as exact production sizes.

### 2.5 What is not measured

| Missing signal | Why it matters | How to get it |
|---|---|---|
| Lighthouse / Core Web Vitals | LCP, INP, CLS, and render-blocking are unknown. | `npx lighthouse https://… --preset=desktop --output=json` or PageSpeed Insights. |
| RUM | Real users on real networks are not represented by one curl vantage point. | Vercel Speed Insights, or a small `web-vitals` beacon. |
| APM traces | Per-query time inside the function is invisible. | Add `Server-Timing` (Section 4.3), then Vercel observability or OpenTelemetry. |
| `pg_stat_statements` | Cannot rank slow queries or see call counts. | Enable the extension and run the queries in Section 5.2. |
| Table sizes and bloat | Index choices depend on row counts and dead-tuple ratio. | `pg_stat_user_tables`, `pg_total_relation_size`. |
| Function cold-start time | `bootstrap.ts` statically imports `web-push`, `@supabase/supabase-js`, and every service. | Vercel function logs, or a synthetic request after 15 minutes idle. |

---

## 3. The topology problem

### 3.1 The triangle

The user is in Vietnam. Vercel routes the request to the nearest edge PoP, Hong Kong. The serverless function is pinned to `iad1` (Washington DC) by Vercel's default. The function then opens HTTPS connections to Supabase, whose database is probably in Sydney.

```
                    ┌─────────────────────────────┐
   Hanoi/Vietnam    │  Vercel edge PoP  hkg1       │
   user ───────────▶│  TLS, cache, routing         │
                    └──────────────┬──────────────┘
                                   │  ~200–250 ms
                                   ▼
                    ┌─────────────────────────────┐
                    │  Vercel function  iad1       │
                    │  Hono + Supabase JS          │
                    └──────────────┬──────────────┘
                                   │  ~200–250 ms per connection
                                   ▼
                    ┌─────────────────────────────┐
                    │  Supabase Postgres           │
                    │  ap-southeast-2 (Sydney)     │
                    │  PostgREST + RLS + RPC       │
                    └─────────────────────────────┘
```

Each API request crosses the Pacific twice. Each *sequential* database call inside the function adds another round trip on the function↔database leg. With 17–26 sequential calls on a review answer, the topology multiplies the fan-out: 17 calls × 200 ms is 3.4 seconds before any query execution time.

### 3.2 Why moving the function is the highest-leverage change

| Change | What it removes | Effort | Risk |
|---|---|---|---|
| Function `iad1` → `syd1` | One trans-Pacific hop on **every DB call** | One line in `vercel.json` | Low; re-deploy and test |
| Redis cache | Repeated DB calls | New dependency + code | Medium |
| SQL aggregation | 10+ calls per answer | Migration + service rewrite | Medium |
| Route splitting | Initial download | Frontend refactor | Low |

Moving the function does not make the user→edge leg faster, but it makes the edge→function→database path local. For a user in Vietnam, the ideal would be a function in Singapore (`sin1`) with a database in Singapore. Since the database is in Sydney, `syd1` is the correct compromise. If Supabase offers a Singapore region on this project's plan, migrating the database to Singapore and pinning the function to `sin1` would be better for Vietnamese users; that is a larger, riskier migration and belongs in P2.

### 3.3 Vercel configuration

Vercel supports per-function regions. The project currently sets only `maxDuration`.

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": "vite",
  "buildCommand": "vite build",
  "outputDirectory": "dist",
  "regions": ["syd1"],
  "rewrites": [
    { "source": "/api/(.*)", "destination": "/api" },
    { "source": "/((?!api/|assets/).*)", "destination": "/index.html" }
  ],
  "functions": {
    "api/index.ts": {
      "maxDuration": 300,
      "regions": ["syd1"]
    }
  },
  "headers": [
    {
      "source": "/assets/(.*)",
      "headers": [
        { "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }
      ]
    },
    {
      "source": "/sw.js",
      "headers": [
        { "key": "Cache-Control", "value": "public, max-age=0, must-revalidate" },
        { "key": "Service-Worker-Allowed", "value": "/" }
      ]
    },
    {
      "source": "/index.html",
      "headers": [
        { "key": "Cache-Control", "value": "public, max-age=0, must-revalidate" }
      ]
    }
  ]
}
```

Notes:

- `regions` at the top level applies to all functions; the per-function `regions` is explicit and overrides it. Keeping both is harmless and documents intent.
- **Hobby** allows one region; **Pro** allows up to five. Confirm the plan before assuming multi-region is available.
- Vercel's edge network still serves static assets from the nearest PoP. Only the function moves.
- Do not set `regions: ["sin1"]` unless the database is confirmed in Singapore. A function in Singapore talking to Sydney is better than `iad1`→Sydney, but worse than `syd1`→Sydney.
- After deploying, verify with `curl -sI https://…/api/health | findstr x-vercel-id`. The second segment should read `syd1`.

### 3.4 Supabase connection path

The app does not open a raw Postgres connection. It uses `@supabase/supabase-js`, which talks to PostgREST over HTTPS. Three implications:

1. **Pooling is PostgREST's job.** Supabase's PostgREST instance maintains its own pool to Postgres. The Node function does not need `pg.Pool` unless you add direct SQL access.
2. **Supavisor is relevant only for direct connections.** If you later add `postgres.js` or `pg` for hot paths, use the transaction-mode pooler on port `6543` (IPv4) and set `prepare: false`. Session mode on `5432` is for long-lived processes, not serverless.
3. **HTTPS setup cost is real.** Each cold function instance establishes TLS to PostgREST. The verifier is created once per app instance, but `createSupabaseAccounts` calls `connect(accessToken)` twice per request: once to read the schema version and once to build the database. Each `connect` creates a new Supabase client, which prevents connection reuse. A cached schema version should be checked before constructing a client, and the HTTP client should be reused per instance with the user's JWT passed per request. The service graph is also constructed per request; that is correct for auth isolation but expensive.

### 3.5 Verification steps for this section

```bash
# 1. Confirm the function region after deploy
curl -sI https://<production-host>/api/health | grep -i x-vercel-id

# 2. Confirm the database region from the dashboard
#    Supabase Dashboard → Project Settings → Infrastructure → Region

# 3. Measure the function↔database leg directly from a machine in the function region
#    (run from a syd1 VM or a Sydney-based shell)
time curl -s -o /dev/null -w '%{time_starttransfer}\n' \
  https://<project-ref>.supabase.co/rest/v1/

# 4. Measure from the user's network
curl -s -o /dev/null -w 'dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer}\n' \
  https://<production-host>/api/health
```

If step 3 is ~20–40 ms and step 4 is ~300–500 ms, the function is co-located and the remaining latency is the user→edge leg. If step 3 is still ~200 ms, the function is not in the same region as the database.

---

## 4. Area 1 — Server response and TTFB

### 4.1 Where the time goes

The measured "server after TLS" numbers are the most diagnostic part of the baseline:

| Endpoint | TTFB median | After TLS | Gap attributable to edge/function/DB |
|---|---:|---:|---:|
| `/` (cached HTML) | 0.504 s | 0.073 s | ~0.43 s network + edge |
| `/api/health` | 0.881 s | 0.546 s | ~0.34 s network; **0.55 s inside function** |
| `/api/config` | 1.021 s | 0.299 s | ~0.72 s network; **0.30 s inside function** |

`/api/health` does no database work. Its 0.55 s "after TLS" time is therefore function invocation, cold-start or scheduling, plus response overhead. That is the floor for every API request. `/api/config` is only slightly better. If health takes half a second, no SQL optimization will make a review answer feel fast until the function placement and cold-start cost are addressed.

Three distinct TTFB contributors, in order of impact:

1. **Network path** (user → edge → function). Dominated by the `iad1` placement; fixed by Section 3.3.
2. **Function startup and framework overhead.** `bootstrap.ts` imports every service, `web-push`, and `@supabase/supabase-js` at module load. `create-app.ts` then registers 100+ routes and middleware. Cold starts pay this once per instance.
3. **Origin work** (auth + PostgREST). Dominated by sequential queries; fixed in Sections 5 and 8.

### 4.2 Reduce function cold-start cost

Current import graph, simplified:

```
api/index.ts
 └─ server/bootstrap.ts
     ├─ @supabase/supabase-js
     ├─ web-push
     ├─ all services (review, vocabulary, analytics, game, competition, pvp, notifications…)
     ├─ mock stores and sample data
     └─ server/create-app.ts (all route schemas and handlers)
```

Concrete changes, in order of value:

**a. Load `web-push` only when reminders are configured.** It is a Node-only package with a non-trivial dependency graph, and the Vercel request path does not need it.

```ts
// server/bootstrap.ts — replace the static import
// import webPush from 'web-push';

// inside the reminders branch, before createWebPushSender:
const webPush = (await import('web-push')).default;
```

`buildApp` is synchronous today, so this requires either making it async or moving the import into `createWebPushSender`'s caller. A simpler intermediate step: keep `buildApp` sync, but move the `web-push` import into a lazily initialized module inside `notification-service.ts`.

**b. Split the mock and Supabase paths.** In production, `MockVocabularyRepository`, `createMemoryGameStore`, `createMemoryCompetitionStore`, `createMemoryPvpStore`, and the sample rules are never used, but they are bundled and parsed. Dynamic-import the mock branch:

```ts
if (config.mode === 'supabase') {
  // accounts path only; no mock imports
  return buildSupabaseApp(config);
}
const { buildMockApp } = await import('./bootstrap-mock.js');
return buildMockApp(config, env);
```

This also shrinks the function bundle and improves cold-start parse time. It is a refactor, not a one-line change; do it after the region move.

**c. Keep the app instance at module scope.** `getApp()` already memoizes with `shared ??= buildApp()`. Good. Do not move `buildApp()` inside the `fetch` handler.

**d. Avoid per-request client construction where safe.** `createSupabaseAccounts` builds the service graph per request, which is correct for auth isolation, but it also calls `connect(accessToken)` twice: once for the schema-version check and once for the database. Each call creates a Supabase client. Check the cached schema version before constructing a client, and reuse a module-scope client with the user's JWT passed per request. The auth verifier is already per instance; keep it that way.

**e. Pin Node 24 and enable compile caching for self-host.** Vercel manages its own runtime; for `npm start`, set `NODE_COMPILE_CACHE=/var/cache/node` (Node 22+) so V8 bytecode is reused across restarts.

**f. Verify JWTs locally with asymmetric signing keys.** The auth guard calls `accounts.open()` on every request, which calls `verifier.verify()`, which uses `client.auth.getClaims(accessToken)`. With Supabase's legacy symmetric (HS256) JWT secret, `getClaims` may ask Supabase Auth to validate the token, adding a network round trip to every API request. With asymmetric signing keys (ECC P-256), it can fetch the project's JWKS once and verify locally. Check **Supabase Dashboard → Authentication → Signing Keys**; if the project still uses the legacy secret, plan a migration. Existing sessions may need to refresh, so test the sign-in flow in a preview before rollout. `Server-Timing` will show whether auth is a meaningful share of request time.

### 4.3 Make server time visible with `Server-Timing`

You cannot optimize what you cannot see. Add a timing middleware before the routes. It costs microseconds and exposes auth/database breakdowns in Chrome DevTools → Network → Timing.

```ts
// server/create-app.ts — near the other app.use() calls
app.use('/api/*', async (c, next) => {
  const started = performance.now();
  await next();
  const appMs = performance.now() - started;
  const parts = [`app;dur=${appMs.toFixed(1)}`];
  const detail = timingHeader(c);
  if (detail) parts.push(detail);
  c.header('Server-Timing', parts.join(', '));
});
```

For finer breakdowns, record durations rather than start times:

```ts
// a small helper in server/timing.ts
export type Timing = { durations: Record<string, number> };

export function recordTiming(c: Context, name: string, ms: number): void {
  const timing = (c.get('timing') as Timing | undefined) ?? { durations: {} };
  timing.durations[name] = ms;
  c.set('timing', timing);
}
export function timingHeader(c: Context): string {
  const timing = c.get('timing') as Timing | undefined;
  if (!timing) return '';
  return Object.entries(timing.durations)
    .map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`)
    .join(', ');
}
```

Instrument the auth guard and the repository's `readAll`:

```ts
const authStarted = performance.now();
const session = await accounts.open(token, { timeZone });
recordTiming(c, 'auth', performance.now() - authStarted);

const dbStarted = performance.now();
const rows = await readAll(...);
recordTiming(c, 'db', performance.now() - dbStarted);
```

Then the response carries:

```
Server-Timing: auth;dur=182.4, db;dur=611.2, app;dur=812.7
```

`Server-Timing` is a normal response header and is preserved by Vercel. If a CDN is in front, make sure it does not cache API responses.

### 4.4 Correct cache headers per route

The global `Cache-Control: no-store` on `/api/*` is safe but blunt. It makes `/api/health` and `/api/config` uncacheable even though they contain no user data. Split the policy:

```ts
// server/create-app.ts
// Keep the global default private…
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
});

// …then opt public, non-user routes into edge caching.
app.get('/api/config', (c) => {
  const body: AppConfigResponse = {
    mode: config.mode,
    auth: usesAccounts ? 'account' : 'none',
    supabase: usesAccounts ? config.supabase : null,
  };
  c.header('Cache-Control', 'public, max-age=300, s-maxage=86400, stale-while-revalidate=600');
  c.header('Vercel-CDN-Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=600');
  return c.json(body);
});

app.get('/api/health', (c) => {
  c.header('Cache-Control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=60');
  return c.json({
    ok: config.issues.length === 0,
    mode: config.mode,
    access: usesAccounts ? 'account' : 'open',
    writesRequested: config.writesRequested,
    issues: config.issues,
  });
});
```

Why this is safe:

- `/api/config` returns only the public Supabase URL and anon key. It is already shipped to every browser. Caching it for a day at the edge is correct.
- `/api/health` is a liveness probe. Thirty seconds of staleness is acceptable; do not cache it for a day, or a broken deploy will look healthy.
- `Vercel-CDN-Cache-Control` is read by Vercel's CDN and removed before the response reaches the browser. That lets you cache aggressively at the edge while keeping browsers revalidating.
- Function-set headers override `vercel.json` headers. That is why the route handler must set the final policy.
- Never apply this to routes that read the `Authorization` header. Vercel does not cache requests with `Authorization`, and a shared cache in front of them would be a data leak.

### 4.5 Compression and protocol

**Vercel:** static assets and function responses are compressed automatically (Brotli where the client supports it). Do not add a compression middleware; it would double-compress or waste CPU. Verify with:

```bash
curl -sI -H 'Accept-Encoding: br' https://<host>/assets/index-*.js | grep -i content-encoding
```

**Self-host:** terminate TLS at Nginx or Apache and enable Brotli with gzip fallback. Serve precompressed `.br`/`.gz` files when available to avoid per-request compression.

**HTTP/2 and HTTP/3:** Vercel's edge supports HTTP/2 and HTTP/3, but the baseline could not confirm negotiation from Windows `curl`. HTTP/2 multiplexing matters for the SPA's many asset requests; HTTP/3 matters on lossy mobile networks. For self-host, Nginx 1.25+ with `http_v3_module` is the shortest path. Apache 2.4 supports HTTP/2 natively; HTTP/3 is not production-ready in mainline Apache, so put a CDN in front if you need it.

### 4.6 Self-host reverse proxy: Nginx

The app can run outside Vercel via `npm start` (`@hono/node-server`). In that case the reverse proxy is responsible for TLS, compression, HTTP/2/3, static caching, and optionally a micro-cache in front of public GETs.

```nginx
# /etc/nginx/nginx.conf — top level
worker_processes auto;
load_module modules/ngx_http_brotli_filter_module.so;
load_module modules/ngx_http_brotli_static_module.so;

events { worker_connections 4096; }

http {
  include       mime.types;
  default_type  application/octet-stream;
  sendfile      on;
  tcp_nopush    on;
  keepalive_timeout 65;
  server_tokens off;

  # Compression: Brotli for clients that accept it, gzip as fallback.
  brotli on;
  brotli_comp_level 5;
  brotli_types text/plain text/css application/javascript application/json image/svg+xml;
  gzip on;
  gzip_comp_level 5;
  gzip_min_length 1024;
  gzip_types text/plain text/css application/javascript application/json image/svg+xml;

  # Cache zone for the SPA shell and public API responses only.
  proxy_cache_path /var/cache/nginx/flashcards levels=1:2 keys_zone=fc_cache:20m
                   max_size=1g inactive=1d use_temp_path=off;

  map $http_authorization $fc_bypass {
    default 1;
    ""      0;
  }

  upstream flashcards_app {
    server 127.0.0.1:3000;
    keepalive 64;
  }

  server {
    listen 80;
    listen 443 ssl;
    listen 443 quic reuseport;          # nginx 1.25+, http_v3_module
    http2 on;
    http3 on;

    ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    add_header Alt-Svc 'h3=":443"; ma=86400' always;

    # Hashed assets are immutable.
    location /assets/ {
      root /srv/flashcards/dist;
      expires 1y;
      add_header Cache-Control "public, max-age=31536000, immutable" always;
      access_log off;
      try_files $uri =404;
    }

    # The service worker must revalidate so updates are picked up.
    location = /sw.js {
      root /srv/flashcards/dist;
      add_header Cache-Control "public, max-age=0, must-revalidate" always;
      add_header Service-Worker-Allowed "/" always;
    }

    # Public, non-user API responses may be micro-cached for a few seconds.
    location = /api/config {
      proxy_pass http://flashcards_app;
      proxy_http_version 1.1;
      proxy_set_header Connection "";
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;

      proxy_cache fc_cache;
      proxy_cache_key "$scheme$request_method$host$request_uri";
      proxy_cache_valid 200 1h;
      proxy_cache_lock on;
      proxy_cache_background_update on;
      proxy_cache_use_stale updating error timeout http_500 http_502 http_503 http_504;
      proxy_hide_header Cache-Control;
      proxy_hide_header Set-Cookie;
      add_header X-Cache-Status $upstream_cache_status always;
      add_header Cache-Control "public, max-age=300, s-maxage=3600, stale-while-revalidate=600" always;
    }

    # Everything under /api/ is private when an Authorization header is present.
    location /api/ {
      proxy_pass http://flashcards_app;
      proxy_http_version 1.1;
      proxy_set_header Connection "";
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;

      proxy_cache fc_cache;
      proxy_cache_key "$scheme$request_method$host$request_uri";
      proxy_cache_bypass $fc_bypass;
      proxy_no_cache $fc_bypass;
      proxy_cache_valid 200 5s;
      proxy_cache_lock on;
      proxy_cache_background_update on;
      add_header X-Cache-Status $upstream_cache_status always;
      add_header Cache-Control "private, no-store" always;
    }

    # SPA shell: cache at the edge/proxy, revalidate in the browser.
    location / {
      root /srv/flashcards/dist;
      try_files $uri $uri/ /index.html;
      add_header Cache-Control "public, max-age=0, must-revalidate" always;
    }
  }
}
```

Important details:

- `proxy_cache_bypass` and `proxy_no_cache` use the same `$fc_bypass` map. Any request with an `Authorization` header goes straight to the app and is never stored.
- `proxy_hide_header Cache-Control` on `/api/config` prevents the app's default `no-store` from leaking into the cached response. Without it, the browser would see both `no-store` and `public` and choose the stricter one, defeating the cache.
- `proxy_cache_lock` collapses concurrent misses for the same key into one upstream request. This matters for `/api/config` after a deploy, when many clients miss simultaneously.
- `proxy_cache_use_stale ... updating` serves stale content while one worker refreshes, which hides origin latency from users.
- Do not put `add_header` in both the `location` and a parent `server` block without understanding inheritance; Nginx replaces inherited headers when a location defines any `add_header`. The config above is intentionally explicit per location. In particular, the server-level `Alt-Svc` is not inherited by locations that define their own `add_header`; repeat `add_header Alt-Svc 'h3=":443"; ma=86400' always;` in those locations, or use `more_set_headers`.
- HTTP/3 requires a UDP firewall rule for port 443 and a compatible OpenSSL/BoringSSL build. Test with `curl --http3 -I https://example.com`.
- If the app is behind Cloudflare, set `real_ip_header CF-Connecting-IP` and `set_real_ip_from` Cloudflare ranges; otherwise rate limits and logs see Cloudflare IPs.

### 4.7 Self-host reverse proxy: Apache

Apache 2.4 with `mod_http2`, `mod_brotli`, `mod_headers`, and `mod_proxy_http` is a valid alternative. HTTP/3 is not in mainline Apache; terminate QUIC at a CDN or use Nginx in front.

```apache
# /etc/apache2/sites-available/flashcards.conf
<VirtualHost *:443>
  ServerName example.com
  Protocols h2 http/1.1

  SSLEngine on
  SSLCertificateFile      /etc/letsencrypt/live/example.com/fullchain.pem
  SSLCertificateKeyFile   /etc/letsencrypt/live/example.com/privkey.pem
  SSLProtocol             all -SSLv3 -TLSv1 -TLSv1.1
  Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"

  DocumentRoot /srv/flashcards/dist

  <IfModule mod_brotli.c>
    AddOutputFilterByType BROTLI_COMPRESS text/html text/css application/javascript application/json image/svg+xml
    BrotliCompressionQuality 5
  </IfModule>
  <IfModule mod_deflate.c>
    AddOutputFilterByType DEFLATE text/html text/css application/javascript application/json image/svg+xml
  </IfModule>

  # Hashed assets: immutable.
  <LocationMatch "^/assets/">
    Header always set Cache-Control "public, max-age=31536000, immutable"
    Require all granted
  </LocationMatch>

  # SPA fallback + shell revalidation.
  <Location "/">
    FallbackResource /index.html
    Header always set Cache-Control "public, max-age=0, must-revalidate"
  </Location>

  # API proxy. Do not cache authenticated responses.
  ProxyPreserveHost On
  ProxyPass        /api/ http://127.0.0.1:3000/api/
  ProxyPassReverse /api/ http://127.0.0.1:3000/api/
  <LocationMatch "^/api/(?!config$)">
    Header always set Cache-Control "private, no-store"
  </LocationMatch>

  # Public config can be cached by a CDN in front; Apache itself does not cache.
  <Location "/api/config">
    Header always set Cache-Control "public, max-age=300, s-maxage=3600, stale-while-revalidate=600"
    Header always set Vary "Accept-Encoding"
  </Location>

  ErrorLog  ${APACHE_LOG_DIR}/flashcards-error.log
  CustomLog ${APACHE_LOG_DIR}/flashcards-access.log combined
</VirtualHost>
```

If you need Apache to cache responses itself, enable `mod_cache` + `mod_cache_disk` and add `CacheEnable disk /api/config`; keep authenticated `/api/` paths out of the cache with `CacheDisable`. In most deployments a CDN in front is simpler and faster than Apache's disk cache.

### 4.8 CDN and edge caching

**On Vercel today:**

- Static HTML and hashed assets are already edge-cached (`X-Vercel-Cache: HIT`). The `max-age=0, must-revalidate` policy protects browsers from stale HTML while the CDN keeps a copy.
- API responses with `Authorization` are not cached. Do not try to force it.
- `/api/config` is the one API route worth caching at the edge. Set `Vercel-CDN-Cache-Control` as shown in 4.4.
- Vercel's edge cache is not guaranteed to be globally warm. A `HIT` in Hong Kong does not imply a `HIT` in Frankfurt. That is fine for a Vietnam-first audience; it is a reason to keep the HTML shell small and cacheable everywhere.

**Behind Cloudflare (self-host or Vercel custom domain):**

```
Cache Rule 1: URI path equals /api/config
  → Eligible for cache, Edge TTL 1 hour, Browser TTL 5 minutes

Cache Rule 2: URI path starts with /assets/
  → Eligible for cache, Edge TTL 1 year, Browser TTL 1 year

Cache Rule 3: URI path starts with /api/
  → Bypass cache

Cache Rule 4: URI path equals / and /index.html
  → Eligible for cache, Edge TTL 5 minutes, Browser TTL 0
```

Do not enable "Cache Everything" on a zone that serves authenticated API traffic. Cloudflare respects `Cache-Control: private, no-store`, but a misconfigured rule can override it. Keep the API bypass rule explicit. Cache Rules are evaluated in order and the first match wins; keep the `/api/config` allow rule above the general `/api/` bypass, as shown.

### 4.9 Full-page caching

This is a single-page app, so "full-page caching" means caching the HTML shell, not rendering per-user HTML on the server.

Three layers, cheapest first:

1. **Edge/proxy cache of `index.html`** (already active on Vercel). Keep the shell free of user-specific data. It currently is: `index.html` contains only meta tags and the module script.
2. **Service worker** (`public/sw.js`) caches `/` and `/index.html` network-first, hashed assets cache-first. This makes repeat visits fast and offline-capable. Ensure `sw.js` itself is revalidated (Section 3.3 headers) so a new deploy is picked up.
3. **Pre-rendered shell or route-level HTML** is not worth it for this app. The shell is tiny; the cost is the 965 KB JS bundle, not the HTML. Spend effort on Section 7 instead.

If you later add marketing pages or a logged-out landing page, those are ideal candidates for static generation at the edge. The authenticated app should stay a SPA.

### 4.10 TTFB checklist

| Check | Current | Target |
|---|---|---|
| Function region matches DB region | No (`iad1` vs Sydney) | Yes (`syd1`) |
| HTML shell edge-cached | Yes | Yes |
| Hashed assets immutable | Implicit | Explicit `immutable` |
| `/api/config` CDN-cached | No (`no-store`) | 1 day at edge |
| `/api/health` cacheable | No | 30 s at edge |
| `Server-Timing` present | No | Yes |
| Compression | Vercel automatic | Verify Brotli |
| HTTP/2 or HTTP/3 | Unverified | Verify |
| Cold-start imports trimmed | No | `web-push` and mocks lazy |

---

## 5. Area 2 — Database and query performance

### 5.1 How data access works today

There is no ORM and no raw `pg` client in the request path. The server uses `@supabase/supabase-js`, which sends PostgREST requests over HTTPS:

```
Hono service
  → supabase-js  → PostgREST  → PostgreSQL
                      │
                      ├─ RLS policies evaluate auth.uid()
                      ├─ security_invoker views (vocabulary_cards, effective_reviews)
                      └─ RPC functions (record_fsrs_review, study_day_counts, game_*)
```

Consequences:

- **Every `.select()` is an HTTP round trip.** A page of 1,000 rows is one request; 5,000 rows is five sequential requests because `readAll` pages with `.range(from, to)`. This is the N+1 problem at the transport level, not the ORM level.
- **RLS is applied to every row.** Indexes must include `user_id` as the leading column, or Postgres will scan broadly and filter.
- **Views are `security_invoker`.** They do not bypass RLS, which is correct. They also do not cache.
- **Writes go through RPCs for atomicity.** `record_fsrs_review`, `undo_fsrs_review`, `record_practice`, and `record_study_day` are Postgres functions. Good. The problem is how many *separate* RPC/HTTP calls the Node service makes around them.

### 5.2 Measure before changing anything

#### Enable `pg_stat_statements`

Supabase supports the extension. Run once in the SQL Editor:

```sql
create extension if not exists pg_stat_statements;
```

Then, after a day of traffic:

```sql
-- Top 20 statements by total execution time.
select
  calls,
  round(total_exec_time::numeric, 1) as total_ms,
  round(mean_exec_time::numeric, 2) as mean_ms,
  round((100 * total_exec_time / sum(total_exec_time) over ())::numeric, 2) as pct,
  rows,
  left(query, 160) as query
from pg_stat_statements
where query not ilike '%pg_stat_statements%'
order by total_exec_time desc
limit 20;
```

```sql
-- Statements with the worst mean time and at least 50 calls.
select calls, round(mean_exec_time::numeric, 2) as mean_ms,
       round(max_exec_time::numeric, 2) as max_ms, left(query, 200) as query
from pg_stat_statements
where calls >= 50
order by mean_exec_time desc
limit 20;
```

If `pg_stat_statements` is unavailable on the plan, use `pg_stat_activity` during a load test and `auto_explain` with `log_min_duration_statement = 250`.

#### Table and index size

```sql
select
  relname,
  n_live_tup,
  n_dead_tup,
  pg_size_pretty(pg_total_relation_size(relid)) as total_size,
  seq_scan,
  idx_scan,
  round(100.0 * n_dead_tup / greatest(n_live_tup + n_dead_tup, 1), 1) as dead_pct
from pg_stat_user_tables
order by pg_total_relation_size(relid) desc;
```

```sql
select schemaname, relname, indexrelname, idx_scan,
       pg_size_pretty(pg_relation_size(indexrelid)) as size
from pg_stat_user_indexes
order by idx_scan asc, pg_relation_size(indexrelid) desc;
```

An index with `idx_scan = 0` after a week is either unused or redundant. Do not delete it until you have checked the query plans that depend on it.

#### `EXPLAIN (ANALYZE, BUFFERS)` templates

Run these as the authenticated user, not as `postgres`, so RLS is part of the plan. In the SQL Editor, `auth.uid()` is null; use a transaction with `set local role authenticated` and `set local request.jwt.claims`:

```sql
begin;
set local request.jwt.claims = '{"sub":"<user-uuid>","role":"authenticated"}';
set local role authenticated;

explain (analyze, buffers, verbose)
select *
from public.vocabulary_cards
where user_id = '<user-uuid>'
  and deleted_at is null
order by created_at, id;

rollback;
```

Do the same for:

```sql
-- Review queue
explain (analyze, buffers)
select *
from public.vocabulary_cards
where user_id = '<user-uuid>'
  and deleted_at is null
  and suspended_at is null
  and coalesce(fsrs_due::date, due_on) <= current_date
order by coalesce(fsrs_due, due_on::timestamptz) nulls first;

-- Daily analytics
explain (analyze, buffers)
select * from public.review_daily_stats(current_date - 30, current_date);

-- Weak words
explain (analyze, buffers)
select * from public.weak_word_days();

-- Study-day counts
explain (analyze, buffers)
select * from public.study_day_counts(current_date);
```

Read the plan for: `Seq Scan` on a table with a `user_id` filter, `Nested Loop` with a high loop count, `Rows Removed by Filter` close to `Rows`, and `Buffers: shared read` much larger than `hit`. Those are the signals to add an index or rewrite the query.

### 5.3 Missing indexes

The existing indexes are sensible for the original schema. The newer query shapes need a few more. This is the proposed migration; it is **not applied**.

```sql
-- supabase/migrations/20261105090000_hot_path_indexes.sql
-- Schema version 22: indexes for the FSRS hot paths.
-- Additive only. Safe to re-run.

create or replace function public.app_schema_version() returns integer
language sql stable security invoker set search_path = ''
as $$ select 22 $$;

-- 1. Daily analytics: one user's reviews in a date range, grouped by mode.
--    The partial predicate lets the planner skip practice rows entirely.
create index if not exists review_logs_analytics_idx
  on public.review_logs (user_id, reviewed_on, review_mode)
  include (action, duration_ms, vocabulary_id, reviewed_at, id)
  where kind = 'review';

-- 2. Per-card history: "has this card been seen before?" and per-card stats.
create index if not exists review_logs_card_history_idx
  on public.review_logs (user_id, vocabulary_id, reviewed_at desc, id desc)
  where kind = 'review';

-- 3. Weak words: scans a user's review + practice rows, grouped by card and day.
create index if not exists review_logs_weak_days_idx
  on public.review_logs (user_id, vocabulary_id, reviewed_on desc)
  include (kind, action, answer_correct, grading, reviewed_at, id)
  where kind in ('review', 'practice');

-- 4. Latest-answer and undo lookups.
create index if not exists review_logs_user_time_id_idx
  on public.review_logs (user_id, reviewed_at desc, id desc);

-- 5. Vocabulary list: stable keyset pagination and the "added on" count.
create index if not exists vocabulary_live_order_idx
  on public.vocabulary (user_id, created_at, id)
  where deleted_at is null;

-- 6. Met study days for the streak. The primary key (user_id, day) already
--    covers lookups; this partial index keeps the scan small.
create index if not exists study_days_met_idx
  on public.study_days (user_id, day)
  where met;

-- 7. Review queue: the fallback due day, per user, only for unsuspended cards.
create index if not exists card_states_queue_idx
  on public.card_states (user_id, due_on, fsrs_due)
  where suspended_at is null;
```

Production notes:

- `CREATE INDEX` takes a `SHARE` lock that blocks writes for the duration. On a large `review_logs`, use `CREATE INDEX CONCURRENTLY`. It cannot run inside a transaction block, so run it statement-by-statement in the Supabase SQL Editor (or with `psql` autocommit), not inside a `begin…commit`, and not inside a migration runner that wraps files in a transaction.
- `CONCURRENTLY` can fail and leave an `INVALID` index. Check `pg_index.indisvalid` and drop/recreate if needed.
- `INCLUDE` columns make the index larger and add write cost. Add them only if `EXPLAIN` shows an `Index Only Scan` replacing a heap fetch; otherwise drop the `INCLUDE` and keep the key columns.
- The `review_logs_analytics_idx` may make the existing `review_logs_user_day_idx` redundant. Keep both until `pg_stat_user_indexes` shows the old one unused for a full week.
- Run `analyze public.review_logs;` after creating the indexes so the planner sees fresh statistics.

### 5.4 Query rewrites

#### a. Replace `review_daily_stats`'s correlated `EXISTS`

Current shape:

```sql
with mine as (
  select e.*,
         exists (
           select 1 from public.effective_reviews p
           where p.user_id = e.user_id
             and p.vocabulary_id = e.vocabulary_id
             and (p.reviewed_at, p.id) < (e.reviewed_at, e.id)
         ) as seen_before
  from public.effective_reviews e
  where e.user_id = (select auth.uid())
    and e.reviewed_on between p_from and p_to
)
select … from mine group by reviewed_on, review_mode;
```

For a user with 10,000 reviews in the range, that is 10,000 index probes. A window function over the card's history answers the same question in one pass:

```sql
create or replace function public.review_daily_stats(p_from date, p_to date)
returns table (
  day date, review_mode text, reviews integer, remembered integer,
  not_remembered integer, repeat_reviews integer, repeat_remembered integer,
  duration_ms bigint, timed_reviews integer, cards integer
)
language sql stable security invoker set search_path = ''
as $$
  with scoped as (
    select e.*,
           row_number() over (
             partition by e.vocabulary_id
             order by e.reviewed_at, e.id
           ) > 1 as seen_before
    from public.effective_reviews e
    where e.user_id = (select auth.uid())
      and e.reviewed_on between p_from and p_to
  )
  select
    reviewed_on,
    review_mode,
    count(*)::integer,
    count(*) filter (where action = 'remember')::integer,
    count(*) filter (where action = 'not_remember')::integer,
    count(*) filter (where seen_before)::integer,
    count(*) filter (where seen_before and action = 'remember')::integer,
    coalesce(sum(duration_ms), 0)::bigint,
    count(duration_ms)::integer,
    count(distinct vocabulary_id)::integer
  from scoped
  group by reviewed_on, review_mode
  order by reviewed_on, review_mode;
$$;
```

**Caveat:** this version only sees rows inside `[p_from, p_to]`. The first review in the window may not be the card's first ever. If `p_from` is always 30–365 days ago and the account is older, the count of "first time" reviews will be wrong. Two correct options:

1. Keep the `EXISTS` but make it an index-only probe with `review_logs_card_history_idx`; measure first.
2. Compute `seen_before` against the full history with `row_number()` over all of the user's reviews, then filter to the range. That is one sequential index scan but no per-row probes. For analytics endpoints, this is usually faster.

Do not ship option 2 without comparing plans on real data. The existing correlated form may already be fine for accounts with a few thousand rows.

#### b. Bound `weak_word_days`

The current function reads **all** review and practice history for the user, every time `/api/weak-words` or `/api/analytics` is called. Add a lower bound and a wrapper:

```sql
create or replace function public.weak_word_days(p_from date)
returns table (
  vocabulary_id uuid, day date, review_answers integer, review_fails integer,
  practice_answers integer, practice_fails integer, day_points numeric, last_action text
)
language sql stable security invoker set search_path = ''
as $$
  with answers as (
    select
      e.vocabulary_id,
      e.reviewed_on as day,
      e.kind = 'review' as is_review,
      case when e.kind = 'review' then e.action = 'remember' else e.answer_correct end as remembered,
      case when e.grading = 'auto' then 1.0 else 0.5 end as weight,
      e.reviewed_at,
      e.id
    from public.review_logs e
    where e.user_id = (select auth.uid())
      and e.kind in ('review', 'practice')
      and e.reviewed_on >= p_from
      and not exists (select 1 from public.review_logs u where u.undoes_log_id = e.id)
  ),
  per_day as (
    select
      a.vocabulary_id, a.day,
      count(*) filter (where a.is_review)::integer as review_answers,
      count(*) filter (where a.is_review and not a.remembered)::integer as review_fails,
      count(*) filter (where not a.is_review)::integer as practice_answers,
      count(*) filter (where not a.is_review and not a.remembered)::integer as practice_fails,
      least(1, coalesce(sum(a.weight) filter (where a.remembered), 0))::numeric as day_points,
      (array_agg(case when a.remembered then 'remember' else 'not_remember' end
                 order by a.reviewed_at desc, a.id desc))[1] as last_action
    from answers a
    group by a.vocabulary_id, a.day
  )
  select * from per_day
  order by vocabulary_id, day;
$$;

-- Backwards-compatible wrapper for the deployed client.
create or replace function public.weak_word_days()
returns table (
  vocabulary_id uuid, day date, review_answers integer, review_fails integer,
  practice_answers integer, practice_fails integer, day_points numeric, last_action text
)
language sql stable security invoker set search_path = ''
as $$ select * from public.weak_word_days(current_date - 365); $$;

revoke all on function public.weak_word_days(date) from anon, authenticated, public;
grant execute on function public.weak_word_days(date) to authenticated;
```

Then change the service to call the bounded variant with a window that matches the UI (90 or 365 days). The weak-word rule probably does not need answers older than a year; confirm with the product owner before truncating.

#### c. Aggregate the study-goal facts in one RPC

`StudyGoalsService.progress()` currently does:

```
listLiveRecords()          -- all live cards
studyDayCounts(today)      -- RPC
addedOn(today)             -- listEntries() → all cards again
recordStudyDay(...)        -- RPC
listMetStudyDays()         -- scan study_days
coveredDays(...)           -- GameService.sync()
```

At minimum, return the counts and met days from one function:

```sql
create or replace function public.study_goal_facts(p_day date, p_time_zone text)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with live as (
    select c.vocabulary_id, c.fsrs_due, c.due_on, c.fsrs_state, c.suspended_at, c.date_added
    from public.vocabulary_cards c
    where c.user_id = (select auth.uid())
      and c.deleted_at is null
  ),
  due as (
    select
      count(*) filter (
        where suspended_at is null
          and fsrs_state is not null
          and (fsrs_due at time zone p_time_zone)::date <= p_day
      )::integer as due_total,
      count(*) filter (
        where suspended_at is null
          and fsrs_state is not null
          and (fsrs_due at time zone p_time_zone)::date < p_day
      )::integer as overdue,
      count(*) filter (
        where suspended_at is null
          and fsrs_state is null
          and coalesce(due_on, p_day) <= p_day
      )::integer as new_waiting,
      count(*) filter (where date_added = p_day)::integer as added_today
    from live
  ),
  met as (
    select coalesce(array_agg(day order by day), '{}'::date[]) as days
    from public.study_days
    where user_id = (select auth.uid()) and met
  ),
  counts as (
    select * from public.study_day_counts(p_day)
  )
  select jsonb_build_object(
    'due', due_total, 'overdue', overdue, 'new_waiting', new_waiting,
    'added_today', added_today,
    'reviews', counts.reviews, 'practice', counts.practice,
    'met_days', days
  )
  from due, met, counts;
$$;

revoke all on function public.study_goal_facts(date, text) from anon, authenticated, public;
grant execute on function public.study_goal_facts(date, text) to authenticated;
```

This returns one row and one round trip instead of loading every card. It still scans `study_days` for met days; add `study_days_met_idx` and cap the array if the account is years old. A `streak` calculation in SQL could return only the current streak, but the game's freeze logic needs the day list, so keep the list for now.

#### d. A real review-queue RPC

The current `/api/review-queue` loads every live card and filters/sorts in Node. Move the filter and order into SQL, and return only the page the client will show:

```sql
create or replace function public.review_queue(
  p_day date,
  p_time_zone text,
  p_allow_not_due boolean default false,
  p_ids uuid[] default null,
  p_limit integer default 100
)
returns setof public.vocabulary_cards
language sql stable security invoker set search_path = ''
as $$
  select c.*
  from public.vocabulary_cards c
  where c.user_id = (select auth.uid())
    and c.deleted_at is null
    and c.suspended_at is null
    and (p_ids is null or c.id = any(p_ids))
    and (
      p_allow_not_due
      or (c.fsrs_state is not null
          and (c.fsrs_due at time zone p_time_zone)::date <= p_day)
      or (c.fsrs_state is null and coalesce(c.due_on, p_day) <= p_day)
    )
  order by
    case when c.fsrs_state is not null then 0 else 1 end,
    c.fsrs_due nulls last,
    c.due_on nulls last,
    c.created_at,
    c.id
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
$$;

revoke all on function public.review_queue(date, text, boolean, uuid[], integer) from anon, authenticated, public;
grant execute on function public.review_queue(date, text, boolean, uuid[], integer) to authenticated;
```

`security invoker` keeps RLS in force. The function returns `setof public.vocabulary_cards`, which PostgREST serializes as an array. Add a matching composite index (Section 5.3, item 7) and verify with `EXPLAIN` that the plan uses it.

**Why not do everything in SQL?** The FSRS scheduling decision is in TypeScript (`ts-fsrs`) and the game logic is in TypeScript. Keep those. The goal is to reduce *round trips*, not to move business logic into Postgres.

### 5.5 Connection pooling

Because the app uses PostgREST, most pooling is already handled:

- **PostgREST pool:** Supabase runs PostgREST with a pool sized to the compute add-on. Check **Project Settings → Database → Connection pooling** and the PostgREST logs for `pool timeout` or `too many connections`.
- **Supavisor:** if you add a direct `pg`/`postgres.js` client for a hot path, use transaction mode on port `6543`. Set `prepare: false` (transaction pooling does not support prepared statements across sessions) and keep the client at module scope:

```ts
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL!, {
  prepare: false,
  max: 3,              // per function instance; keep small
  idle_timeout: 20,
  connect_timeout: 10,
});
```

- **Never** open a pool per request. In serverless, that multiplies connections by concurrent invocations and exhausts Postgres.
- **IPv4 vs IPv6:** the direct host resolved to IPv6 in the baseline. Supavisor's pooler hostname provides IPv4; use it if the runtime lacks IPv6 egress.

### 5.6 Read replicas

Supabase read replicas are useful for analytics, exports, and admin reporting. They are not a drop-in fix for the review path:

- Replicas are asynchronous. A review answer written to the primary may not be visible on the replica for tens to hundreds of milliseconds. The next `GET /api/study-goals` could read stale data.
- RLS still applies, but the JWT must be forwarded to the replica's PostgREST endpoint. Supabase read replicas expose their own connection details; confirm whether the REST API is replicated or only Postgres.
- Use replicas only for endpoints that tolerate staleness: `/api/analytics`, `/api/export`, `/api/insights`, `/api/weak-words` (if a few seconds stale is acceptable).
- Route writes and read-after-write endpoints to the primary. Do not build a generic "read from replica" router without a consistency model.

For this app, **fixing the query count and adding indexes will outperform a read replica** until the user base is much larger. Put replicas in P2.

### 5.7 N+1 and over-fetching checklist

| Location | Current behavior | Fix |
|---|---|---|
| `supabase-accounts.ts` `verifier.verify` | `auth.getClaims` per request; may call Supabase Auth if HS256 | Asymmetric signing keys + local JWKS verification |
| `supabase-database.ts` `readAll` | Sequential 1,000-row pages | Keyset pagination or SQL aggregate; never load all cards for a count |
| `StudyGoalsService.progress` | `listLiveRecords` + `listEntries` | `study_goal_facts` RPC |
| `ReviewService.getFsrsQueue` | `listLiveRecords` for every queue request | `review_queue` RPC with `limit` |
| `AnalyticsService` | Calls `review_daily_stats` + `card_review_stats` + `weak_word_days` | One RPC returning all three, or parallel calls |
| `GameService.sync` | Reads answers/metrics/practice separately | One `game_facts` RPC |
| `ExportService` | Loads every card and entry | Streaming export or server-side ZIP; paginate |
| `createSupabaseAccounts` | Two Supabase clients per request (schema check + database) | Check cached schema version first; reuse client per instance |

### 5.8 Acceptance targets

| Metric | Current | Target after indexes + RPCs |
|---|---:|---:|
| DB round trips per review answer | 17–26 | 4–6 |
| DB round trips per dashboard boot | 8–12 (est.) | 3–4 |
| `study_day_counts` p95 | Unmeasured | < 20 ms |
| `weak_word_days` p95 | Unmeasured; unbounded scan | < 50 ms with 365-day bound |
| Review queue p95 | Unmeasured; full table read | < 40 ms for 100 cards |
| Postgres CPU during a 50-user load test | Unmeasured | < 60% sustained |

---

## 6. Area 3 — Multi-layer caching

### 6.1 The cache hierarchy

```
Browser
  ├─ HTTP cache (hashed assets: 1 year immutable)
  ├─ Service worker (app shell + hashed assets, network-first for navigation)
  └─ IndexedDB (offline vocabulary store, 60 s max-age in VocabularyStore)
        │
Vercel edge (hkg1)
  ├─ Static HTML / assets (already cached)
  └─ /api/config only (public, no Authorization)
        │
Function instance (syd1 after P0)
  ├─ In-process settings cache (30 s, 5,000 entries)
  ├─ Schema-version cache (60 s while behind)
  └─ Redis (shared across instances, survives deploys)
        │
Postgres
  ├─ shared_buffers / OS page cache
  └─ Query plans and indexes
```

The missing layer is the shared cache between the function and Postgres. In-process caches do not help much in serverless: each instance has its own copy, instances are created and destroyed unpredictably, and a cold instance starts empty. Redis is the first shared cache worth adding.

### 6.2 What to cache, and for how long

| Endpoint | Cache? | Key | TTL | Invalidate on |
|---|---|---|---|---|
| `/api/config` | Edge + browser | path | 1 day edge / 5 min browser | Deploy or env change |
| `/api/health` | Edge | path | 30 s | Deploy |
| `/api/vocabulary` | Redis | `vocab:{user}:{epoch}` | 60 s | Any vocabulary write |
| `/api/study-goals` | Redis | `goals:{user}:{day}:{epoch}` | 30 s | Any answer, goal change |
| `/api/analytics` | Redis | `analytics:{user}:{from}:{to}:{epoch}` | 5 min | Any answer, undo |
| `/api/weak-words` | Redis | `weak:{user}:{window}:{epoch}` | 5 min | Any answer, undo |
| `/api/game` | Redis | `game:{user}:{day}:{epoch}` | 30 s | Any answer, purchase, claim |
| `/api/review-queue` | Redis or none | `queue:{user}:{day}:{epoch}` | 15 s | Any answer, add, archive |
| `/api/review-action` | **Never** | — | — | — |
| `/api/export` | **Never** | — | — | — |
| `/api/ai/*` | **Never** | — | — | — |

Rules:

- **Never cache a response that contains a write result or a one-time token.** Review actions, undo, imports, auth, AI conversations, and exports stay uncached.
- **Cache after authorization, not before.** The key includes the authenticated user id. A shared cache must never serve user A's data to user B.
- **Do not cache at the CDN when `Authorization` is present.** Vercel already refuses; a self-hosted Nginx or Cloudflare rule must explicitly bypass.
- **Jitter TTLs** by ±10% to avoid synchronized expiry across users after a deploy.

### 6.3 Redis cache-aside in Hono

Use Upstash Redis (HTTP, serverless-friendly) or a self-hosted Redis with `ioredis`. The interface below works with either; the Upstash version avoids TCP connection limits on Vercel. Install it first:

```bash
npm install @upstash/redis
```

```ts
// server/cache.ts
import { Redis } from '@upstash/redis';

const redis = Redis.fromEnv(); // UPSTASH_REDIS_REST_URL / TOKEN

export interface CacheOptions {
  ttlSeconds: number;
  /** Bump to invalidate every key for this user without scanning. */
  epoch: string;
}

export async function cached<T>(
  key: string,
  options: CacheOptions,
  load: () => Promise<T>,
): Promise<T> {
  const fullKey = `${key}:${options.epoch}`;
  const hit = await redis.get<T>(fullKey);
  if (hit !== null) return hit;

  // Stampede guard: one loader per key, everyone else waits briefly.
  const lockKey = `lock:${fullKey}`;
  const locked = await redis.set(lockKey, '1', { nx: true, px: 5_000 });
  if (!locked) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const value = await redis.get<T>(fullKey);
      if (value !== null) return value;
    }
    // Fall through and load rather than fail the request.
  }

  try {
    const value = await load();
    const jitter = 0.9 + Math.random() * 0.2;
    await redis.set(fullKey, value, { ex: Math.max(1, Math.round(options.ttlSeconds * jitter)) });
    return value;
  } finally {
    if (locked) await redis.del(lockKey);
  }
}
```

Usage in a route:

```ts
app.get('/api/study-goals', async (c) => {
  const scope = requireScope(c);
  const today = calendarDateInTimeZone(new Date(), scope.timeZone);
  const epoch = await userEpoch(scope.session.userId);
  const body = await cached(
    `goals:${scope.session.userId}:${today}`,
    { ttlSeconds: 30, epoch },
    () => requireStudyGoals(c).progress(),
  );
  return c.json(body);
});
```

`userEpoch` is a counter, not a timestamp:

```ts
export async function userEpoch(userId: string): Promise<string> {
  return (await redis.get<string>(`epoch:${userId}`)) ?? '0';
}

export async function bumpUserEpoch(userId: string): Promise<void> {
  await redis.incr(`epoch:${userId}`);
}
```

Call `bumpUserEpoch` after any successful write in the user's scope: review answer, undo, practice, vocabulary create/update/delete, import, goal save, game purchase/claim. The old keys become unreachable and expire on their own; no `SCAN`/`KEYS` is needed. This is the single most important design choice in the caching layer. Key-by-key deletion is error-prone and does not handle list/detail fan-out.

**Where to call `bumpUserEpoch`:** the cleanest place is a Hono middleware after a successful mutating request. Register it after the auth guard and before the routes, alongside the other `app.use()` calls:

```ts
app.use('/api/*', async (c, next) => {
  await next();
  const method = c.req.method;
  const status = c.res.status;
  const scope = c.get('scope') as Scope | undefined;
  if (scope?.session && method !== 'GET' && method !== 'HEAD' && status >= 200 && status < 300) {
    const userId = scope.session.userId;
    // Fire-and-forget is acceptable for cache invalidation; a failed bump only
    // delays freshness until the TTL expires.
    void bumpUserEpoch(userId);
  }
});
```

If `void` is unreliable in the serverless runtime, use `waitUntil` from `@vercel/functions`:

```ts
import { waitUntil } from '@vercel/functions';
waitUntil(bumpUserEpoch(userId));
```

For self-host with `@hono/node-server`, `void` is fine; the process stays alive.

### 6.4 What not to cache in Redis

- **Auth tokens or refresh tokens.** Never store them in a shared cache.
- **Full review history for export.** It is large, rarely requested, and better streamed.
- **AI conversation contents.** Privacy-sensitive and already persisted in Postgres.
- **Anything derived from a request body.** Cache keys must not include unsanitized input; hash or omit.

### 6.5 Memcached vs Redis

| Property | Redis | Memcached |
|---|---|---|
| Data structures | Strings, hashes, lists, sets, sorted sets | Strings only |
| Persistence | Optional RDB/AOF | None |
| Pub/sub | Yes | No |
| Atomic counters (`INCR`) | Yes | Yes |
| Serverless fit | Upstash REST or managed Redis | TCP only; connection churn |
| Eviction | LRU/LFU configurable | LRU |
| Operational complexity | Higher | Lower |

For this app, Redis wins because of `INCR` for epochs and because Upstash offers an HTTP API that fits Vercel's ephemeral functions. Memcached is a reasonable choice only if you already run it and need a simple string cache; it would still work for the cache-aside pattern, but you would store epochs as strings and use `add`/`incr` carefully.

### 6.6 HTTP browser caching

Current policy:

| Resource | Current header | Problem | Recommended |
|---|---|---|---|
| `/index.html` | `public, max-age=0, must-revalidate` | Correct, but no edge `s-maxage` | `public, max-age=0, s-maxage=300, stale-while-revalidate=86400` |
| `/assets/*` | None explicit | Vercel caches, but browser policy is unclear | `public, max-age=31536000, immutable` |
| `/sw.js` | None explicit | A stale worker can pin an old app | `public, max-age=0, must-revalidate` |
| `/api/*` | `no-store` | Correct for private data | Keep, except public routes |
| `/api/config` | `no-store` | Wastes a request per boot | `public, max-age=300, s-maxage=86400` |
| Fonts (bundled CSS + woff2) | Hashed by Vite | Fine | `public, max-age=31536000, immutable` |

Add `ETag` support for JSON responses that are not cached. Hono's `c.json()` does not set an ETag. For large list endpoints, an ETag lets a browser revalidate with `304` and skip the body:

```ts
import { createHash } from 'node:crypto';

function etagOf(body: unknown): string {
  return `"${createHash('sha1').update(JSON.stringify(body)).digest('base64url')}"`;
}

app.get('/api/vocabulary', async (c) => {
  const body = await requireVocabulary(c).list();
  const etag = etagOf(body);
  c.header('ETag', etag);
  c.header('Cache-Control', 'private, no-cache');
  if (c.req.header('if-none-match') === etag) return c.body(null, 304);
  return c.json(body);
});
```

`private, no-cache` means "store in the browser, but revalidate every time." The `304` still costs a round trip, but it saves the body. Do not use `no-store` if you want revalidation; `no-store` forbids storing the response at all.

**Service worker:** `public/sw.js` caches `/` and `/index.html` network-first, hashed assets cache-first, and never caches `/api/*`. Keep it that way. Add a version constant and delete old caches on `activate` so a deploy does not leave stale assets. The current worker already does this; verify the cache name changes per build.

### 6.7 OPcache, bytecode, and the Node equivalent

**OPcache does not apply to this application.** There is no PHP in the request path. If you put a PHP-based admin tool or reverse proxy in front, its OPcache settings are independent of this app's performance. For completeness, the production OPcache configuration would be:

```ini
; php.ini — only relevant if a PHP tier exists
opcache.enable=1
opcache.enable_cli=0
opcache.memory_consumption=256
opcache.interned_strings_buffer=16
opcache.max_accelerated_files=20000
opcache.validate_timestamps=0
opcache.save_comments=1
opcache.jit=1255
opcache.jit_buffer_size=128M
```

Do not add a PHP tier just to use OPcache. It would add a network hop, not remove one.

**The Node equivalent is V8 compile cache.** Node 22+ can persist compiled bytecode to disk:

```bash
# self-host only; Vercel manages its own runtime
export NODE_COMPILE_CACHE=/var/cache/flashcards-node
export NODE_COMPILE_CACHE_PORTABLE=1
node dist-server/index.js
```

This reduces startup parse/compile time on the first request after a restart. It does not help Vercel, where you do not control the filesystem or the runtime flags.

**Other bytecode-level wins:**

- Ship the server as a single esbuild bundle (`dist-server/index.js` already is) to reduce module resolution and `stat` calls.
- Keep `NODE_ENV=production` so React and libraries skip development branches.
- Do not enable `--enable-source-maps` in production; source map parsing costs memory and startup time.
- For the browser, Vite already minifies and splits vendor code. The remaining win is fewer bytes (Section 7), not better bytecode.

### 6.8 Cache invalidation scenarios

| Event | What becomes stale | Action |
|---|---|---|
| Review answer applied | goals, analytics, weak words, game, queue, vocabulary (mastery) | `INCR epoch:{user}` |
| Undo | Same as above | `INCR epoch:{user}` |
| Vocabulary create/update/delete | vocabulary, queue, goals (added today) | `INCR epoch:{user}` |
| Import | vocabulary, analytics, goals, game | `INCR epoch:{user}` |
| Goal change | goals | `INCR epoch:{user}` |
| Game purchase/claim | game, collection, shop | `INCR epoch:{user}` |
| Deploy | `/api/config`, HTML, assets | New asset hashes; edge cache revalidates |
| Time zone change | goals, analytics day boundaries | `INCR epoch:{user}` and include the zone in keys |

Including the time zone in day-scoped keys is important. A user who travels from Hanoi to London can legitimately have a different "today"; a key like `goals:{user}:{day}` without the zone can serve yesterday's or tomorrow's view. Add `:{timeZone}` to day-scoped keys, or bump the epoch on settings change (the table above does the latter).

### 6.9 Caching acceptance targets

| Metric | Current | Target |
|---|---|---|
| Redis hit rate, read endpoints | 0% (no cache) | > 70% |
| Postgres queries per dashboard boot | 8–12 | 2–4 on a cache hit |
| `/api/study-goals` p50 after cache | ~0.6–1.2 s | < 50 ms |
| Cache invalidation lag after a write | N/A | < 100 ms (epoch bump) |
| Cache-related data leaks | N/A | Zero; keys always include user id |

---

## 7. Area 4 — Frontend and static assets

### 7.1 What the browser actually downloads

The initial route loads:

| Resource | Raw | Gzip | Notes |
|---|---:|---:|---|
| `index-*.js` | 965 KB | 270 KB | React, router, all 23 pages, stores, FSRS, game logic |
| `index-*.css` | 70.8 KB | 13.5 KB | Tailwind output |
| Font files | Not measured | — | 10 `@font-face` sources (6 Public Sans, 4 Source Serif 4) |
| `manifest.webmanifest`, icon | Tiny | — | Fine |

The JavaScript is the problem. 270 KB gzip is roughly 1–2 seconds of parse/compile on a mid-range Android phone, before React renders anything. The CSS and fonts are secondary.

### 7.2 Route-level code splitting

Every page is statically imported in `src/App.tsx`, so Rollup puts them all in the entry chunk. The fix is `React.lazy()` per route. Keep the dashboard, review, add, and bank pages eager because they are the common entry points; lazy-load the rest.

```tsx
// src/App.tsx
import { lazy, Suspense, type ReactNode } from 'react';

// Eager: the first screen and the two most common actions.
import { DashboardPage } from './pages/DashboardPage.js';
import { ReviewPage } from './pages/ReviewPage.js';
import { AddPage } from './pages/AddPage.js';
import { BankPage } from './pages/BankPage.js';

// Lazy: everything reached from navigation, not from the first paint.
const CalendarPage = lazy(() => import('./pages/CalendarPage.js').then((m) => ({ default: m.CalendarPage })));
const ChatPage = lazy(() => import('./pages/ChatPage.js').then((m) => ({ default: m.ChatPage })));
const AchievementsPage = lazy(() => import('./pages/AchievementsPage.js').then((m) => ({ default: m.AchievementsPage })));
const AdminPage = lazy(() => import('./pages/AdminPage.js').then((m) => ({ default: m.AdminPage })));
const BossPage = lazy(() => import('./pages/BossPage.js').then((m) => ({ default: m.BossPage })));
const PlayPage = lazy(() => import('./pages/PlayPage.js').then((m) => ({ default: m.PlayPage })));
const PvpPage = lazy(() => import('./pages/PvpPage.js').then((m) => ({ default: m.PvpPage })));
const CollectionPage = lazy(() => import('./pages/CollectionPage.js').then((m) => ({ default: m.CollectionPage })));
const ShopPage = lazy(() => import('./pages/ShopPage.js').then((m) => ({ default: m.ShopPage })));
const FriendsPage = lazy(() => import('./pages/FriendsPage.js').then((m) => ({ default: m.FriendsPage })));
const LeaguePage = lazy(() => import('./pages/LeaguePage.js').then((m) => ({ default: m.LeaguePage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage.js').then((m) => ({ default: m.ProfilePage })));
const CollectionsPage = lazy(() => import('./pages/CollectionsPage.js').then((m) => ({ default: m.CollectionsPage })));
const HelpPage = lazy(() => import('./pages/HelpPage.js').then((m) => ({ default: m.HelpPage })));
const ImportPage = lazy(() => import('./pages/ImportPage.js').then((m) => ({ default: m.ImportPage })));
const InsightsPage = lazy(() => import('./pages/InsightsPage.js').then((m) => ({ default: m.InsightsPage })));
const PracticePage = lazy(() => import('./pages/PracticePage.js').then((m) => ({ default: m.PracticePage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage.js').then((m) => ({ default: m.SettingsPage })));
const WeakWordsPage = lazy(() => import('./pages/WeakWordsPage.js').then((m) => ({ default: m.WeakWordsPage })));

const PAGES: Record<RouteKey, { title: string; render: () => ReactNode }> = {
  dashboard: { title: 'Dashboard', render: () => <DashboardPage /> },
  review: { title: 'Review', render: () => <ReviewPage /> },
  add: { title: 'Add vocabulary', render: () => <AddPage /> },
  import: { title: 'Import', render: () => <ImportPage /> },
  // …the rest as before
};
```

Wrap the route outlet in one boundary:

```tsx
// src/App.tsx — inside AppShell
<Suspense
  fallback={
    <div className="flex h-full items-center justify-center gap-3 text-muted">
      <Spinner className="size-5" />
      <span role="status">Loading…</span>
    </div>
  }
>
  {PAGES[route].render()}
</Suspense>
```

Notes:

- The `.then((m) => ({ default: m.X }))` form is required because the pages use named exports. Changing every page to `export default` is a larger, noisier diff.
- Vite creates one chunk per dynamic import, plus shared chunks for code used by several pages. Keep an eye on the number of chunks; HTTP/2 handles many, but each is a request.
- Do not lazy-load the `WordDetailPanel`, `AuthScreen`, or `AppShell`; they are part of the first interaction.
- `Suspense` around the route means a slow chunk shows a spinner instead of blocking the whole shell. Good.
- If a chunk fails to load after a deploy (old HTML references a deleted hash), show a reload prompt. A simple `window.location.reload()` on `ChunkLoadError` is enough for this app.

**Expected effect:** the entry chunk drops by roughly the weight of the 19 lazy pages. The exact number depends on shared code; measure with `rollup-plugin-visualizer`. A realistic target is 120–160 KB gzip for the first route.

### 7.3 Prefetch likely next routes

Lazy loading trades initial download for navigation delay. Prefetch on intent to hide it:

```tsx
// src/lib/route-prefetch.ts
import type { RouteKey } from './router.js';

const prefetch: Partial<Record<RouteKey, () => Promise<unknown>>> = {
  review: () => import('./pages/ReviewPage.js'),
  add: () => import('./pages/AddPage.js'),
  bank: () => import('./pages/BankPage.js'),
  practice: () => import('./pages/PracticePage.js'),
  insights: () => import('./pages/InsightsPage.js'),
  settings: () => import('./pages/SettingsPage.js'),
};

export function prefetchRoute(route: RouteKey): void {
  void prefetch[route]?.();
}
```

Call it from the nav link's `onMouseEnter` and `onFocus`, not from a `useEffect` that prefetches everything. Prefetching all routes defeats the split.

```tsx
<Link
  to={ROUTES.review}
  onMouseEnter={() => prefetchRoute('review')}
  onFocus={() => prefetchRoute('review')}
>
  Review
</Link>
```

Vite also emits `<link rel="modulepreload">` for the entry's static imports. Dynamic chunks are fetched on demand; the prefetch above warms them.

### 7.4 Async, defer, and render-blocking resources

Vite emits `<script type="module" src="/assets/index-*.js">`. Module scripts are deferred by default: they do not block HTML parsing and execute after the document is parsed. There is no need to add `defer` or `async`; adding `async` to the entry would make execution order nondeterministic and is wrong for an app with a single entry.

What *is* render-blocking:

- The CSS `<link rel="stylesheet">` that Vite injects. At 13.5 KB gzip, it is acceptable. Inlining critical CSS would save one round trip but complicate the build; do it only if Lighthouse shows a large render-blocking penalty.
- The 10 font CSS imports in `src/main.tsx`. They are bundled into the same CSS file, and the browser only downloads a font file when a matching glyph is used. `font-display: swap` (Fontsource's default) prevents invisible text. Verify with DevTools → Network → Font.

Do not add `async` to the service worker registration; it is already a separate script. Consider moving `registerServiceWorker()` to `window.addEventListener('load', …)` so it does not compete with the first render:

```ts
// src/main.tsx
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => registerServiceWorker(), { once: true });
}
```

### 7.5 Resource hints

The app talks to two origins: its own (Vercel) and Supabase. The Supabase origin is discovered at runtime from `/api/config`, so a static `preconnect` in `index.html` would be wrong for other environments. Inject it after the config loads, before the auth client is created:

```ts
// src/lib/preconnect.ts
export function preconnect(url: string): void {
  const origin = new URL(url).origin;
  if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'preconnect';
  link.href = origin;
  link.crossOrigin = 'anonymous';
  document.head.append(link);
}
```

Call it in the boot path:

```ts
const config = await fetchAppConfig();
if (config.supabase !== null) preconnect(config.supabase.url);
```

Also add a static DNS prefetch for the Supabase project host, which is safe even if the environment changes:

```html
<link rel="dns-prefetch" href="//nexrcrliyxtelxkujphe.supabase.co" />
```

Do not preconnect to font CDNs: the fonts are bundled and served from the same origin. Do not preload the Supabase JS chunk unless auth is on the critical path; it is already lazy (`supabase-auth-*.js`, 54 KB gzip) and only needed when the user signs in or restores a session.

### 7.6 Fonts

`src/main.tsx` imports 10 Fontsource CSS files:

```
Public Sans: latin 400/500/600, vietnamese 400/500/600
Source Serif 4: latin 400/600, vietnamese 400/600
```

Each `@font-face` points to a separate `.woff2`. That is up to 10 font files, and the browser may download several on the first screen. Three optimizations, in order:

1. **Use variable fonts.** `@fontsource-variable/public-sans` and `@fontsource-variable/source-serif-4` ship one file per subset that covers all weights. Replace six Public Sans files with two (latin + vietnamese), and four Source Serif files with two. This typically cuts font bytes by 50–70%.
2. **Drop unused weights.** Audit `font-weight` classes. If 500 is only used for one label, remove it. Every weight is a file.
3. **Subset aggressively.** The app is Vietnamese-first; latin + vietnamese is correct. Do not add cyrillic/greek subsets.

```bash
npm install @fontsource-variable/public-sans @fontsource-variable/source-serif-4
```

```ts
// src/main.tsx — variable font alternative
import '@fontsource-variable/public-sans/wght.css';
import '@fontsource-variable/source-serif-4/wght.css';
```

Check that the variable packages include the Vietnamese subset; if not, import the explicit `vietnamese-wght.css` files. Verify the emitted font files in `dist/assets` and compare total bytes before/after.

Keep `font-display: swap`. Do not preload every font; preload only the body font if Lighthouse shows a font-related LCP delay. Preloading the wrong subset wastes bandwidth for users who never render those glyphs.

### 7.7 Images and media

There are currently **no `<img>` elements in `src/`**; the icon is an inline SVG data URI and the logo is SVG. Image optimization is therefore not a current bottleneck. When images are added (illustrations, avatars, screenshots), use:

```html
<picture>
  <source srcset="/img/hero.avif" type="image/avif" />
  <source srcset="/img/hero.webp" type="image/webp" />
  <img
    src="/img/hero.jpg"
    alt="…"
    width="1200"
    height="630"
    loading="lazy"
    decoding="async"
  />
</picture>
```

Rules:

- **LCP image:** `loading="eager"` and `fetchpriority="high"`, not lazy.
- **Everything below the fold:** `loading="lazy"` and `decoding="async"`.
- **Always set `width` and `height`** to reserve space and avoid CLS.
- **Serve AVIF first, WebP second, JPEG/PNG fallback.** AVIF typically saves 30–50% over WebP at the same quality.
- **Use a CDN transform** (Vercel Image Optimization, Cloudflare Images, or `sharp` at build time) rather than committing five sizes. Generate `srcset` for 400/800/1200/1600 px.
- **Do not lazy-load the logo or above-the-fold icons.** They are small SVGs; inline them or serve them eagerly.

### 7.8 Build configuration

Add a bundle visualizer so regressions are visible:

```bash
npm install -D rollup-plugin-visualizer
```

```ts
// vite.config.ts
import { visualizer } from 'rollup-plugin-visualizer';
import type { PluginOption } from 'vite';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    apiDevServer(),
    // Keep the visualizer last. v7 understands Rolldown; the cast only satisfies Vite's plugin type.
    visualizer({ filename: 'dist/stats.html', gzipSize: true, brotliSize: true }) as PluginOption,
  ],
  build: {
    target: 'es2022',
    cssCodeSplit: true,
    reportCompressedSize: true,
    // Vite 8 builds with Rolldown. `rollupOptions` still runs but is deprecated.
    rolldownOptions: {
      output: {
        // Optional: keep React in a long-lived chunk that survives app deploys.
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
```

Notes:

- Vite 8.3 uses **Rolldown**, not Rollup. Use `build.rolldownOptions`; `build.rollupOptions` is deprecated. Rolldown also does not accept Rollup's object form of `manualChunks` (`{ react: ['react'] }`); use `output.codeSplitting.groups` as above, or a function-form `manualChunks`. If both are present, `manualChunks` is ignored.
- The React group is optional. It lets the framework chunk stay cached across app deploys, but it adds one request. Measure before keeping it.
- Do not manually chunk every page; dynamic `import()` already creates route chunks. Over-splitting causes waterfall requests.
- `rollup-plugin-visualizer` v7 supports Rolldown but must be last in `plugins`, and its type may need a `PluginOption` cast. If the build emits several reports, pass `emitFile: true` and read the path Vite prints.
- `target: 'es2022'` is safe for modern browsers and avoids transpiling async/await and optional chaining. Do not add a legacy plugin.
- `reportCompressedSize: true` makes Vite print gzip sizes during the build; watch the entry chunk.

### 7.9 Frontend acceptance targets

| Metric | Current | Target |
|---|---:|---:|
| Initial JS, gzip | 270 KB | 120–160 KB |
| Initial CSS, gzip | 13.5 KB | ≤ 15 KB |
| Font files on first screen | Up to 10 | 2–4 |
| LCP (mobile, p75) | Unmeasured | < 2.5 s |
| INP (p75) | Unmeasured | < 200 ms |
| CLS (p75) | Unmeasured | < 0.1 |
| Routes lazy-loaded | 0 / 23 | 19 / 23 |
| Initial requests | 1 JS + 1 CSS + fonts | ≤ 8 |

---

## 8. The hidden fifth bottleneck — write-path fan-out

The four requested areas explain read latency. They do not explain why answering a flashcard feels slow. That is a write-path problem, and it is the second-highest-leverage change after the region move.

### 8.1 What happens on `POST /api/review-action`

`create-app.ts`:

```ts
app.post('/api/review-action', async (c) => {
  const request = await parseBody(c, reviewActionRequestSchema);
  const response = await requireService(c).submitAction(request);   // 2 DB calls
  if (response.outcome !== 'applied') return c.json(response);
  const mark = markGame(c);
  await recordDay(c);                                                // many DB calls
  const game = await gameAfter(c, mark);                             // more DB calls
  return c.json(game === undefined ? response : { ...response, game });
});
```

`recordDay` calls `StudyGoalsService.progress()`:

```ts
const { records } = await repository.listLiveRecords();       // all live cards, paged
const counts = await repository.studyDayCounts(today);        // RPC
const newDone = await this.addedOn(today, counts.newWords);   // listEntries(): all cards again
const day = evaluateDay({ ... });
if (chosen !== null) {
  metToday = await repository.recordStudyDay({ ... });        // RPC
}
metDays = await repository.listMetStudyDays();                // scan study_days
const covered = await this.options.coveredDays({ metDays, metToday, addedToday: newDone });
// coveredDays -> GameService.sync(facts) -> store.snapshot + store.pendingAnswers
//              + possibly game_commit
```

Then `gameAfter` calls `GameService.answerSince()`, which may call `sync()` again if the goals' sync did not increment the counter.

### 8.2 Round-trip count

Assume a user with 2,500 live cards. `readAll` pages 1,000 rows at a time, so each full read is 3 HTTP requests.

| Step | Round trips |
|---|---:|
| `submitAction` → `getRecord` | 1 |
| `submitAction` → `record_fsrs_review` RPC | 1 |
| `listLiveRecords` (2,500 cards) | 3 |
| `studyDayCounts` | 1 |
| `addedOn` → `listEntries` (2,500 cards) | 3 |
| `recordStudyDay` | 1 |
| `listMetStudyDays` | 1 |
| `game.sync` → `store.snapshot` | 1 |
| `game.sync` → `store.pendingAnswers` | 1 |
| `game.sync` → `store.metrics` / `economyContext` (conditional) | 1–3 |
| `game.sync` → `game_commit` (if answers pending) | 1 |
| `answerSince` → second sync (conditional) | 0–10 |
| **Total** | **17–26+** |

At 20 ms per local round trip (best case, co-located), that is 340–520 ms of pure network time. At 200 ms per trans-Pacific round trip (today), it is 3.4–5.2 seconds. The measured API TTFB of 1–3 seconds is consistent with this.

### 8.3 Fix 1 — replace `addedOn()`'s full list read with a count

`StudyGoalsService.progress()` calls `addedOn(today, counts.newWords)`, which calls `catalog.listEntries()` and filters in JavaScript. For 2,500 cards that is three PostgREST pages just to count the words added today.

Add a repository method that asks Postgres for the count:

```ts
// supabase-database.ts — inside createSupabaseDatabase, next to readAll
const countCardsAddedOn = async (day: IsoDate): Promise<number> => {
  const { count, error } = await client
    .from('vocabulary_cards')
    .select('id', { count: 'exact', head: true })
    .eq('date_added', day)
    .is('deleted_at', null);
  if (error) throw toDatabaseError(error);
  return count ?? 0;
};
```

Expose it on the returned database object, then wire it through `VocabularyRepository` and use it in `addedOn` in place of `listEntries()`. `head: true` makes PostgREST return only the `Content-Range` header, not the rows: one round trip, no payload.

`GameService.facts()` already accepts `metDays` and `addedToday`, and `progress()` passes all three to `coveredDays`, so the game sync should not re-read the catalog. Add a temporary log or timing mark in `facts()` to confirm neither fallback branch runs. If one does, the caller is not passing the facts.

This is the cheapest fix in the document: no schema change, no new RPC, removes one full vocabulary read from every answer.

### 8.4 Fix 2 — one RPC for the day's facts

Replace the `listLiveRecords` + `studyDayCounts` + `addedOn` + `listMetStudyDays` block with `study_goal_facts` (Section 5.4c). Then `progress()` becomes:

```ts
const facts = await repository.studyGoalFacts(today, timeZone); // 1 RPC
const day = evaluateDay({
  goals,
  newDone: facts.added_today,
  reviewsDone: facts.reviews,
  dueLeft: facts.due_total,
  practiceDone: facts.practice,
  newWaiting: facts.new_waiting,
});
const metToday = chosen === null ? day.met : await repository.recordStudyDay({ ... }); // 1 RPC
const covered = await this.options.coveredDays({
  metDays: facts.met_days,
  metToday,
  addedToday: facts.added_today,
});
```

Round trips for the goal path: 2 (facts + record) instead of 9. Because the game sync already accepts `metDays`/`addedToday`, it also stops reading the catalog.

### 8.5 Fix 3 — stop awaiting background settlement

`recordDay` is explicitly best-effort:

```ts
await goals.progress().catch((error) => { console.error(...); });
```

The comment says "What was saved stands whatever happens here, so a failure is logged, not reported." That is a strong signal it does not need to block the response. Move it off the critical path:

```ts
import { waitUntil } from '@vercel/functions';

app.post('/api/review-action', async (c) => {
  const request = await parseBody(c, reviewActionRequestSchema);
  const response = await requireService(c).submitAction(request);
  if (response.outcome !== 'applied') return c.json(response);
  const mark = markGame(c);

  // Settle goals and game after the response; the answer is already durable.
  waitUntil(recordDay(c).then(() => gameAfter(c, mark)));

  return c.json(response);
});
```

`@vercel/functions` is not in `package.json` yet; add it before using this. On self-host, `waitUntil` is not available from that package in the same way; use `void recordDay(c)` because the process is long-lived.

Trade-offs:

- The response no longer includes the `game` summary. If the UI needs XP/level immediately, either return a cheap optimistic value from the answer RPC or fetch `/api/game` on the next screen. Measure how much the UI depends on `response.game`.
- `waitUntil` keeps the function alive until the promise settles, so the work still consumes duration and DB connections. It improves perceived latency, not cost.
- On self-host (`@hono/node-server`), use `c.executionCtx.waitUntil` if available, or simply `void` the promise; the process is long-lived.
- If goal recording fails, the user has already seen success. That is acceptable for a streak counter but not for XP that unlocks a purchase. Keep purchases and claims synchronous.

A safer intermediate: keep `recordDay` awaited for now, but run `gameAfter` only if the client asks for it. Then add `waitUntil` after measuring how often `response.game` is actually used.

### 8.6 Fix 4 — batch the game sync

`GameService.sync()` loops `store.snapshot` + `store.pendingAnswers` per round. At minimum, combine them into one RPC:

```sql
create or replace function public.game_sync(p_today date, p_week_start date)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'snapshot', (select to_jsonb(s) from public.game_snapshot(p_today, p_week_start) s),
    'pending', coalesce((select jsonb_agg(to_jsonb(a)) from public.game_pending_answers(50) a), '[]'::jsonb)
  );
$$;
```

This is illustrative; the existing `game_snapshot` may not be a function. The point is to return both pieces in one round trip. If the store already exposes `snapshot` and `pendingAnswers` as separate RPCs, add a wrapper rather than rewriting the game logic.

### 8.7 Fix 5 — make the answer RPC return what the UI needs

`record_fsrs_review` already returns the new card state. Extend it to return the day's counts and XP delta in the same response:

```sql
-- Sketch: append to the existing return payload.
select jsonb_build_object(
  'card', public.card_fsrs_json(v_card),
  'day', (select to_jsonb(d) from public.study_day_counts(p_event->>'reviewed_on') d),
  'xp', ...
);
```

Do not move FSRS or game rules into SQL. Just return the facts the Node layer would otherwise fetch. This is the "one round trip per answer" end state.

### 8.8 Target sequence after fixes

```
POST /api/review-action
  → getRecord                        1
  → record_fsrs_review               1   (returns card + day counts + xp delta)
  → [response sent]
  → study_goal_facts                 1   (background)
  → record_study_day                 1   (background)
  → game_sync                        1   (background)
```

**5 round trips total, 2 on the critical path.** That is a 4–6× reduction from today, before counting the region move.

### 8.9 Idempotency and consistency

- `record_fsrs_review` is guarded by `(user_id, request_id)` and `revision_after`. A retried request returns the first result. Keep that.
- Goal and game settlement are idempotent because they read persisted answers and use `on conflict` / signed commits. Re-running them is safe.
- Do not wrap the answer, goal, and game writes in one transaction. The answer must commit even if the game fails; that is the current design and it is correct.
- If you move settlement to `waitUntil`, make sure the function's `maxDuration` (300 s) is not exceeded by a stuck sync. Add a timeout around the background work.

---

## 9. Prioritized roadmap

The ordering is deliberate. Do not start with SQL indexes if the function is still in Washington and the database is in Sydney; you will spend a week optimizing microseconds on a path that spends milliseconds crossing an ocean.

### P0 — This week: remove the topology penalty and make time visible

| # | Action | File / system | Effort | Expected gain | Risk |
|---|---|---|---|---|---|
| P0.1 | Confirm Supabase project region | Supabase Dashboard → Project Settings → Infrastructure | 5 min | Certainty for P0.2 | None |
| P0.2 | Move the Vercel function to `syd1` (or the DB's region) | `vercel.json` | 15 min + deploy | 200–500 ms per DB round trip; 1–3 s per answer | Low; revert one line |
| P0.3 | Add `Server-Timing` to API responses | `server/create-app.ts` | 30 min | Visibility into auth/db/app time | None |
| P0.4 | Add explicit `Cache-Control` for `/assets/*`, `/sw.js`, `/index.html` | `vercel.json` | 15 min | Correct browser caching, no stale worker | Low |
| P0.5 | Cache `/api/config` and `/api/health` at the edge | `server/create-app.ts` | 30 min | Removes a cold API call per boot | Low; public data only |
| P0.6 | Replace `addedOn()`'s `listEntries()` with a head/count query; verify `coveredDays` receives `metDays`/`addedToday` | `server/study-goals-service.ts`, `server/supabase/supabase-database.ts` | 1–2 h | Removes one full vocabulary read per answer | Low |
| P0.7 | Measure before/after with the playbook in Section 10 | — | 1 h | Baseline for P1 | None |

**P0 acceptance criteria:**

- `X-Vercel-Id` on `/api/health` shows `syd1` (or the confirmed DB region).
- `Server-Timing` is present on every `/api/*` response.
- A review answer's p50 TTFB drops by at least 40% from the baseline.
- No increase in 5xx rate; `recordDay` failures are still logged, not surfaced.

**P0 rollback:** revert `vercel.json` regions and redeploy. The cache headers and timing middleware are additive; keep them.

### P1 — Next two weeks: cut database work and ship the first shared cache

| # | Action | File / system | Effort | Expected gain | Risk |
|---|---|---|---|---|---|
| P1.0 | Migrate to asymmetric JWT signing keys if the project uses HS256 | Supabase Dashboard → Authentication | 1 day + testing | Removes one auth round trip per request (if HS256) | Medium; session refresh |
| P1.1 | Add hot-path indexes (Section 5.3) | New migration, schema 22 | 2–4 h + index build | 2–10× on analytics/queue queries | Medium; lock time on large tables |
| P1.2 | Add `study_goal_facts` RPC and rewrite `progress()` | Migration + `study-goals-service.ts` | 1–2 days | 9 round trips → 2 | Medium; date/time-zone correctness |
| P1.3 | Add `review_queue` RPC with `limit` | Migration + `review-service.ts` | 1 day | Stops loading every card per queue | Medium; ordering semantics |
| P1.4 | Bound `weak_word_days` to 365 days | Migration + `analytics-service.ts` | 2–4 h | Removes an unbounded history scan | Low; product decision on window |
| P1.5 | Add Redis cache-aside + per-user epoch | New `server/cache.ts`, routes | 2–3 days | 70%+ hit rate on read endpoints | Medium; correctness/invalidation |
| P1.6 | Route-level `React.lazy()` for 19 pages | `src/App.tsx` | 1 day | Initial JS 270 KB → 120–160 KB gzip | Low; chunk-load errors |
| P1.7 | Add bundle visualizer and a CI size budget | `vite.config.ts`, CI | 2–4 h | Prevents regression | None |

**P1 execution order:** P1.0 → P1.1 → P1.2 → P1.4 → P1.3 → P1.5 → P1.6 → P1.7. Confirm the JWT algorithm first; if it is already asymmetric, skip P1.0. Indexes next because the RPCs depend on them. Cache last because it hides problems you have not fixed; if you cache a slow query, you still pay it on every miss.

**P1 acceptance criteria:**

- Review answer: ≤ 6 DB round trips on the critical path.
- `/api/study-goals` p50 < 100 ms on a cache hit; < 300 ms on a miss.
- `/api/vocabulary` no longer loads all cards for a count.
- Initial JS gzip < 180 KB; Lighthouse performance ≥ 85 on a mid-range mobile profile.
- Redis hit rate > 60% after one week.

### P2 — Next month: consistency, polish, and scale

| # | Action | Effort | Expected gain |
|---|---|---|---|
| P2.1 | Extend `record_fsrs_review` to return day counts + XP delta | 2–3 days | 1 round trip per answer |
| P2.2 | Batch `GameService.sync` snapshot + pending answers into one RPC | 2 days | Removes 1–3 round trips per answer |
| P2.3 | Move goal/game settlement to `waitUntil` | 1 day | Perceived latency; response returns before settlement |
| P2.4 | Variable fonts, drop unused weights | 1 day | 50–70% fewer font bytes |
| P2.5 | `preconnect` to Supabase after config load; static `dns-prefetch` | 2 h | 50–150 ms on first auth call |
| P2.6 | Read replica for analytics/export | 1 week | Offloads reporting; not for read-after-write |
| P2.7 | HTTP/3 verification and `Alt-Svc` (self-host) | 1 day | Better mobile tail latency |
| P2.8 | RUM (`web-vitals` → Vercel Speed Insights or custom beacon) | 2 days | Real p75 LCP/INP/CLS |
| P2.9 | Evaluate Supabase region migration to Singapore + `sin1` | 2–4 weeks | Best topology for Vietnam; high risk |

**P2 acceptance criteria:**

- p75 LCP < 2.5 s on mobile; INP < 200 ms; CLS < 0.1.
- Review answer critical path ≤ 2 DB round trips.
- Postgres CPU < 60% at 2× current peak concurrency.
- No cache-related incident; epoch invalidation verified by an integration test.

### What not to do

- **Do not add a PHP/OPcache tier.** It adds a hop and solves nothing.
- **Do not cache authenticated API responses at the CDN.** Vercel will not; a misconfigured proxy might leak data.
- **Do not add read replicas before fixing query count.** Replicas multiply the same inefficient queries.
- **Do not rewrite the app into Next.js/SSR for TTFB.** The shell is already edge-cached; the bottleneck is the API topology and fan-out.
- **Do not add a GraphQL layer.** It would add a hop and make the N+1 problem harder to see.
- **Do not manually chunk every page.** Let Rollup infer shared chunks; over-splitting causes waterfalls.
- **Do not run `CREATE INDEX CONCURRENTLY` inside a transaction-wrapped migration.** It will fail.

### Suggested timeline

```
Week 1   P0.1–P0.7   region move, headers, timing, count query, baseline
Week 2   P1.0–P1.2   JWT algorithm, indexes, study_goal_facts
Week 3   P1.3–P1.5   queue RPC, weak-word bound, Redis
Week 4   P1.6–P1.7   route splitting, visualizer, CI budget
Week 5–8 P2.1–P2.5   answer RPC, game batch, waitUntil, fonts, preconnect
Week 9+  P2.6–P2.9   replicas, HTTP/3, RUM, region evaluation
```

### Migration and rollout safety

- **Schema changes are additive first.** Add columns/functions/indexes; deploy the app that uses them; remove old paths in a later migration. The repo already follows this pattern (`app_schema_version`, `create or replace`).
- **Bump `LATEST_SCHEMA_VERSION`** in `server/supabase/supabase-database.ts` when the migration ships (currently 21; the proposed migration is 22). The app should degrade gracefully when the database is behind.
- **Dual-read compatibility:** keep the old service path behind a capability check until the new RPC is deployed everywhere. `repository.capabilities.fsrsOnly` is the existing pattern; add `capabilities.goalFacts` or similar.
- **Backfill not required** for the indexes; Postgres builds them from existing rows. For the RPCs, no data migration is needed.
- **Test with a production-like user:** at least 2,000 cards and 10,000 review logs. A 10-card test account will not show the pagination or index problems.

---

## 10. Verification playbook

Every optimization in this document needs a before/after number. Use the same vantage point, the same account, and the same time of day. Network variance to Hong Kong was large in the baseline; five samples is the minimum, twenty is better.

### 10.1 HTTP timing harness

Save as `scripts/bench-http.sh` (Git Bash/WSL) or adapt to PowerShell. It measures TTFB and total time and prints percentiles.

```bash
#!/usr/bin/env bash
set -euo pipefail

HOST="${HOST:-https://your-production-host}"
TOKEN="${TOKEN:-}"
SAMPLES="${SAMPLES:-20}"

measure() {
  local name="$1" url="$2" auth="${3:-}"
  local out
  out=$(mktemp)
  for _ in $(seq 1 "$SAMPLES"); do
    if [ -n "$auth" ]; then
      curl -sS -o /dev/null -H "Authorization: Bearer $auth" \
        -w '%{time_starttransfer} %{time_total} %{http_code}\n' "$url" >> "$out"
    else
      curl -sS -o /dev/null \
        -w '%{time_starttransfer} %{time_total} %{http_code}\n' "$url" >> "$out"
    fi
  done
  sort -n "$out" | awk -v n="$name" '
    { ttfb[NR]=$1; total[NR]=$2; code[NR]=$3 }
    END {
      printf "%-14s n=%d  ttfb p50=%.3f p95=%.3f  total p50=%.3f  last_code=%s\n",
             n, NR, ttfb[int((NR-1)*0.50)+1], ttfb[int((NR-1)*0.95)+1],
             total[int((NR-1)*0.50)+1], code[NR]
    }'
  rm -f "$out"
}

measure "html"        "$HOST/"
measure "health"      "$HOST/api/health"
measure "config"      "$HOST/api/config"
measure "vocabulary"  "$HOST/api/vocabulary" "$TOKEN"
measure "review-queue" "$HOST/api/review-queue" "$TOKEN"
measure "study-goals" "$HOST/api/study-goals" "$TOKEN"
```

Run it before and after each P0/P1 change. Record the output in a table:

| Date | Change | HTML p50 | Health p50 | Vocab p50 | Queue p50 | Goals p50 |
|---|---|---:|---:|---:|---:|---:|
| 2026-11-05 | Baseline | 0.504 | 0.881 | — | — | — |
| 2026-11-12 | `syd1` | | | | | |
| 2026-11-19 | Indexes + goals RPC | | | | | |

### 10.2 Lighthouse and Core Web Vitals

Lighthouse from the CLI gives a repeatable lab score:

```bash
npx lighthouse https://your-production-host/ \
  --preset=desktop \
  --output=json \
  --output-path=./lighthouse-desktop.json \
  --chrome-flags="--headless=new"
```

For mobile, use `--preset=mobile` or the default emulation. Run three times and take the median; a single run is noisy.

Key audits to watch:

| Audit | Why |
|---|---|
| `largest-contentful-paint` | Does the hero/dashboard render before JS finishes? |
| `total-blocking-time` / `interaction-to-next-paint` | Is the main thread busy parsing 270 KB of JS? |
| `render-blocking-resources` | CSS/font CSS |
| `unused-javascript` | How much of the 965 KB is unused on the first route? |
| `uses-responsive-images` | Future image work |
| `font-display` | Invisible text during font load |

Lighthouse CI config for regression checks:

```json
{
  "ci": {
    "collect": {
      "url": ["https://your-production-host/"],
      "numberOfRuns": 3,
      "settings": { "preset": "desktop" }
    },
    "assert": {
      "assertions": {
        "categories:performance": ["warn", { "minScore": 0.85 }],
        "largest-contentful-paint": ["warn", { "maxNumericValue": 2500 }],
        "total-blocking-time": ["warn", { "maxNumericValue": 200 }],
        "cumulative-layout-shift": ["warn", { "maxNumericValue": 0.1 }]
      }
    }
  }
}
```

### 10.3 Load testing the API

#### k6 (recommended: realistic VUs, thresholds)

```js
// scripts/k6-api.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const HOST = __ENV.HOST;
const TOKEN = __ENV.TOKEN;

export const options = {
  scenarios: {
    reads: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '30s', target: 10 },
        { duration: '60s', target: 30 },
        { duration: '30s', target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:study-goals}': ['p(95)<500'],
    'http_req_duration{name:vocabulary}': ['p(95)<800'],
    'http_req_duration{name:review-queue}': ['p(95)<600'],
  },
};

const headers = { Authorization: `Bearer ${TOKEN}` };

export default function () {
  const responses = http.batch([
    ['GET', `${HOST}/api/study-goals`, null, { headers, tags: { name: 'study-goals' } }],
    ['GET', `${HOST}/api/vocabulary`, null, { headers, tags: { name: 'vocabulary' } }],
    ['GET', `${HOST}/api/review-queue`, null, { headers, tags: { name: 'review-queue' } }],
  ]);
  for (const res of responses) {
    check(res, { 'status is 200': (r) => r.status === 200 });
  }
  sleep(1);
}
```

Run:

```bash
HOST=https://your-production-host TOKEN='<access-token>' \
  k6 run scripts/k6-api.js
```

**Important:** a single token means all VUs share one user's cache keys and rate limits. For a realistic test, generate tokens for 20–50 test users and pick one per VU. Do not load-test production with a real user's data; use a staging project or a dedicated test account.

#### autocannon (quick local/self-host check)

```bash
npx autocannon -c 20 -d 30 \
  -H "Authorization: Bearer $TOKEN" \
  https://your-production-host/api/study-goals
```

Autocannon reports latency percentiles and throughput. It is less realistic than k6 for browser-like traffic but faster to run.

#### Write-path test

Review answers are writes; do not blast them at production. Use a staging database and a test user with a known card set:

```js
// scripts/k6-review.js — staging only
import http from 'k6/http';
import { check } from 'k6';
import { randomUUID } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js';

export const options = { vus: 5, duration: '60s' };

export default function () {
  const body = JSON.stringify({
    id: __ENV.CARD_ID,
    action: 'remember',
    requestId: randomUUID(),
    answeredAt: new Date().toISOString(),
    countsTowardSchedule: true,
    countsTowardMastery: true,
  });
  const res = http.post(`${__ENV.HOST}/api/review-action`, body, {
    headers: {
      Authorization: `Bearer ${__ENV.TOKEN}`,
      'Content-Type': 'application/json',
      'X-Time-Zone': 'Asia/Ho_Chi_Minh',
    },
  });
  check(res, { 'status is 200': (r) => r.status === 200 });
}
```

Writes mutate state. Reset the staging user between runs (re-import the fixture) or expect `409 conflict` after the first answer per card.

### 10.4 Database benchmarks

`pgbench` measures raw Postgres throughput, not the PostgREST/RLS path. Use it to validate connection pooling and index build impact, not to predict API latency. Initialize a scratch staging database first with `pgbench -i`; never run it against production data.

```bash
# Read-only, 8 clients, 30 seconds, against a scratch staging database.
pgbench -S -c 8 -j 4 -T 30 "$DATABASE_URL"
```

For the real query path, use `EXPLAIN (ANALYZE, BUFFERS)` before/after and compare:

```sql
-- Save both plans, then diff the key numbers.
explain (analyze, buffers, format json)
select * from public.study_day_counts(current_date);
```

Compare `Execution Time`, `Planning Time`, `Buffers: shared hit/read`, and the scan type. An index that changes `Seq Scan` to `Index Scan` but increases total time is not a win.

Index usage after a week:

```sql
select indexrelname, idx_scan, idx_tup_read, idx_tup_fetch
from pg_stat_user_indexes
where relname in ('review_logs', 'vocabulary', 'card_states', 'study_days')
order by idx_scan desc;
```

Unused new indexes show `idx_scan = 0`. Before dropping, check whether the query planner uses them only for specific users/date ranges; a weekly report may not exercise them.

### 10.5 Cache verification

Redis hit rate (Upstash dashboard or `INFO stats`):

```bash
redis-cli INFO stats | grep -E 'keyspace_hits|keyspace_misses'
```

Epoch invalidation test:

1. `GET /api/study-goals` twice; second should be a cache hit with identical `updatedAt`/values.
2. `POST /api/review-action` for a due card.
3. `GET /api/study-goals`; the `reviews`/`due` values must reflect the answer immediately, not after the TTL.
4. Inspect `epoch:{userId}` in Redis; it must have incremented.

If step 3 fails, the write path is not bumping the epoch, or the key does not include it. Fix before shipping.

### 10.6 Region verification

```bash
# Edge and function region
curl -sI https://your-production-host/api/health | grep -i x-vercel-id

# DNS and TLS breakdown from the user's network
curl -s -o /dev/null -w \
  'dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' \
  https://your-production-host/api/health

# Supabase REST reachability from the function region (run from a syd1 shell)
curl -s -o /dev/null -w 'ttfb=%{time_starttransfer}\n' \
  https://<project-ref>.supabase.co/rest/v1/
```

Expected after P0: `x-vercel-id` second segment is `syd1`; function→Supabase TTFB is ~20–50 ms; user→edge TTFB is dominated by the Vietnam→Hong Kong leg (~100–200 ms on a good mobile network).

### 10.7 Build and bundle verification

```bash
npm run build
ls -lh dist/assets
```

Check:

- Entry JS gzip < 180 KB after route splitting.
- No chunk larger than 250 KB raw except a deliberate vendor chunk.
- CSS < 15 KB gzip.
- Font files: count and total bytes; compare before/after variable fonts.

Use the visualizer:

```bash
npx vite build
start dist/stats.html   # Windows
# or: xdg-open dist/stats.html
```

Look for:

- Duplicated dependencies across chunks (React in two chunks is a bug).
- A single page pulling in a large library used nowhere else.
- The `supabase-auth` chunk still lazy, not merged into the entry.

### 10.8 Regression checklist before each deploy

- [ ] `npm run typecheck` passes.
- [ ] `npm test` passes.
- [ ] `npm run build` succeeds; entry size within budget.
- [ ] `/api/health` returns 200 and `Server-Timing`.
- [ ] `/api/config` has the expected `Cache-Control`.
- [ ] A review answer succeeds; goals and game update.
- [ ] Undo succeeds; analytics reflect it.
- [ ] `/api/vocabulary` and `/api/review-queue` return the same data as before the change.
- [ ] Lighthouse mobile score did not regress by more than 3 points.
- [ ] No new `5xx` in Vercel logs during a 10-minute canary.

---

## 11. Appendices

### Appendix A — File map

| File | Role in performance |
|---|---|
| `api/index.ts` | Vercel entry point; imports `server/bootstrap.ts`; function region applies here |
| `server/bootstrap.ts` | Builds the app; statically imports every service, `web-push`, `@supabase/supabase-js`; cold-start hot spot |
| `server/create-app.ts` | Hono routes, global `no-store`, auth guard, review/practice write fan-out, `recordDay`, `gameAfter` |
| `server/supabase/supabase-accounts.ts` | Auth verifier and per-request service construction; `getClaims` per request |
| `server/supabase/supabase-database.ts` | PostgREST access; sequential `readAll` pagination; RPC calls |
| `server/supabase/supabase-repository.ts` | `listLiveRecords`, `listEntries`, `studyDayCounts`, `listMetStudyDays` |
| `server/study-goals-service.ts` | `progress()` loads all live records + all entries; runs after every answer |
| `server/review-service.ts` | `submitAction`, `getFsrsQueue` loads every live card |
| `server/game-service.ts` | `sync()`, `answerSince()`, `facts()`, `coveredDays()` add DB round trips |
| `server/analytics-service.ts` | Analytics and weak-word reads |
| `supabase/migrations/` | Schema 21; indexes, views, RPCs |
| `src/App.tsx` | All 23 pages statically imported |
| `src/main.tsx` | 10 font CSS imports |
| `src/lib/api-client.ts` | API calls; time-zone header |
| `src/lib/vocabulary-store.ts` | 60 s in-memory freshness; IndexedDB offline cache |
| `public/sw.js` | Service worker: network-first shell, cache-first hashed assets, never `/api/*` |
| `vercel.json` | Rewrites, function `maxDuration`; no `regions` or `headers` |

### Appendix B — Observed response headers

**HTML `/`**

```
cache-control: public, max-age=0, must-revalidate
x-vercel-cache: HIT
age: 536
x-vercel-id: hkg1::iad1::...
```

**`/api/health`**

```
cache-control: no-store
x-vercel-cache: MISS
x-vercel-id: hkg1::iad1::...
```

**`/api/config`**

```
cache-control: no-store
x-vercel-cache: MISS
```

**Hashed asset**

```
x-vercel-cache: HIT
age: 485
content-length: 965128
```

**Supabase REST**

```
HTTP/1.1 401
server: cloudflare
cf-ray: ...-HKG
```

### Appendix C — Assumptions and caveats

1. **Supabase region is inferred.** The database hostname resolves to an AWS Sydney address, but the dashboard is the source of truth. Confirm before changing Vercel regions.
2. **Timings are from one vantage point.** A single Vietnam-based network path is not a global median. Network variance produced a 13-second outlier; medians are more trustworthy than maxima.
3. **No Lighthouse, RUM, or CPU profile.** The in-app browser was unavailable during the audit. Frontend claims are based on bundle sizes and code structure, not measured paint timings.
4. **No production database access.** `pg_stat_statements`, table sizes, and query plans are unmeasured. The index list is based on schema and query shapes, not on observed plans.
5. **Production bundle differs from local.** The deployed `index-DIXE9ZGL.js` does not match the local `index-DYnGMOYp.js`; rebuild the deployed commit before quoting exact sizes.
6. **Plan limits matter.** Vercel Hobby allows one function region; Pro allows five. Supabase plan determines available regions, replicas, and `pg_stat_statements`.
7. **No changes were made.** All SQL, JSON, Nginx, Apache, TypeScript, and React snippets are proposals. They have not been applied to the repository or production.
8. **`Vercel-CDN-Cache-Control` behavior** is documented by Vercel for the CDN; verify the header in a preview deployment before relying on it.
9. **HTTP/3 is unverified.** Windows `curl.exe` lacks `--http2`; use a Unix host or Chrome DevTools to confirm protocol negotiation.
10. **The game and FSRS logic stay in TypeScript.** The roadmap reduces round trips; it does not move business rules into Postgres.

### Appendix D — Glossary

| Term | Meaning |
|---|---|
| **TTFB** | Time to first byte: from request start to the first response byte, including DNS, TCP, TLS, edge, function, and origin |
| **p50 / p95 / p99** | Median / 95th percentile / 99th percentile latency |
| **RLS** | Row Level Security: Postgres policies that restrict rows per user |
| **PostgREST** | The HTTP layer that turns Supabase table/view/RPC access into REST endpoints |
| **RPC** | A Postgres function exposed by PostgREST and called over HTTP |
| **Supavisor** | Supabase's connection pooler; transaction mode on port 6543, session mode on 5432 |
| **OPcache** | PHP's bytecode cache; not used by this Node app |
| **V8 compile cache** | Node's on-disk cache of compiled bytecode (`NODE_COMPILE_CACHE`) |
| **LCP** | Largest Contentful Paint: when the main content is visible |
| **INP** | Interaction to Next Paint: responsiveness to user input |
| **CLS** | Cumulative Layout Shift: visual stability |
| **Cache-aside** | The app checks the cache, loads from the database on a miss, then writes the result to the cache |
| **Stampede** | Many concurrent requests for the same missing key, all hitting the database at once |
| **Epoch invalidation** | A per-user counter in the cache key; incrementing it invalidates all of that user's entries without deleting them |
| **Edge PoP** | A nearby CDN location that terminates TLS and routes requests |
| **Function region** | The cloud region where the serverless function executes |

### Appendix E — References

- Vercel Functions regions: <https://vercel.com/docs/functions/configuring-functions/region>
- Vercel CDN cache headers: <https://vercel.com/docs/headers/cache-control-headers>
- Vercel `Vercel-CDN-Cache-Control`: <https://vercel.com/docs/headers/cache-control-headers#vercel-cdn-cache-control>
- Supabase connection pooling: <https://supabase.com/docs/guides/database/connecting-to-postgres#connection-pooler>
- Supabase read replicas: <https://supabase.com/docs/guides/database/read-replicas>
- Supabase `pg_stat_statements`: <https://supabase.com/docs/guides/database/extensions/pg_stat_statements>
- PostgreSQL `CREATE INDEX CONCURRENTLY`: <https://www.postgresql.org/docs/current/sql-createindex.html#SQL-CREATEINDEX-CONCURRENTLY>
- PostgreSQL `EXPLAIN`: <https://www.postgresql.org/docs/current/sql-explain.html>
- React `lazy`: <https://react.dev/reference/react/lazy>
- Vite code splitting: <https://vite.dev/guide/features#dynamic-import>
- web.dev Core Web Vitals: <https://web.dev/articles/vitals>
- MDN `Cache-Control`: <https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cache-Control>
- MDN `Server-Timing`: <https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Server-Timing>
- nginx HTTP/3: <https://nginx.org/en/docs/http/ngx_http_v3_module.html>
- Apache HTTP/2: <https://httpd.apache.org/docs/2.4/howto/http2.html>

---

**End of report.** The next action is P0.1: confirm the Supabase region, then change `regions` in `vercel.json`. Everything else in this document is downstream of that fact.








