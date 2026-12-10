# Project overview: Vocabulary Flashcards
_Last updated: 2026-12-10_

## What it is
A multi-user vocabulary web app for a Vietnamese learner of English, open to other users. Words, review history and game state live per account in Supabase Postgres under Row Level Security, so every device sees the same data. UI is bilingual (Vietnamese default); word meanings stay Vietnamese. Deployed on Vercel from `main` at https://flashcards-gold-psi.vercel.app/ (a push to `main` deploys). Runs on Supabase since 2026-10-10 (Notion removed). Schema version 23 in code.

## Main features
- Review: flip card, answer Remember / Not remember, undo, session summary, daily goals; works offline via an outbox.
- Scheduling: FSRS (ts-fsrs) is the only schedule from schema v15.
- Practice modes (recognition, typing, cloze, listening); never move a schedule.
- Bank, add/edit/trash, import/export, collections, calendar, insights, weak words.
- AI Chat (General and Vocabulary Expert) with saved conversations; off unless AI env is set.
- Game: XP, quests, badges, leagues, friends, shop, loot chests, companions, boss.
- PvP word duels (ranked Elo, friend invites, rival bots).
- Web-push reminders, with a dense mode (v23).

## Stack and commands
- `npm install` (Node 24.x).
- `npm run dev:mock` (http://localhost:5174, in-memory sample words, safe) or `npm run dev:mock-fsrs` (port 5175, FSRS-only mock). Never use `npm run dev` for checks (see Rules).
- `npm test` (vitest run), `npm run test:watch`, `npm run typecheck` (tsc --noEmit), `npm run lint` (eslint .).
- `npm run build` (typecheck + vite build + esbuild server to `dist-server/`), `npm start` (self-host, port 8787).
- Stack: React 19, Vite 8, Tailwind 4; Hono 4 on Node (Vercel function `api/index.ts`); Supabase (Auth, PostgREST, RLS, RPC); Zod 4; ts-fsrs; web-push; Vitest 5 + PGlite; TypeScript 6.
- Entry points: `src/main.tsx`, `api/index.ts`, `server/index.ts`.

## Project layout
- `src/` React UI: `App.tsx`, `app-context.tsx`, `pages/` (24), `components/`, `hooks/`, `lib/` (API client, router, session machine, `lib/offline/`).
- `server/` Hono app (`create-app.ts` routes), one `*-service.ts` per domain, `supabase/` gateway and repository, `mock/` in-memory data.
- `shared/` pure logic used by browser and server (review rules, FSRS, gamification, pvp, notifications, Zod schemas in `api.ts`).
- `config/review.config.ts` the review rules and new-word defaults.
- `supabase/migrations/` schema v1 to v23; `supabase/setup/notify-timer.sql` pg_cron timer (run by hand).
- `tests/` client, server, shared, database, helpers. `docs/` design notes, plans (`docs/superpowers/`).
- `public/sw.js`, `scripts/`, `.github/workflows/reminders.yml` (manual only), `.claude/launch.json`.

## How it works
- The browser holds only the public Supabase URL and key, signs in with Supabase Auth, and sends the access token as a Bearer header to `/api/*`. The server verifies the token, then queries Supabase as that user, so RLS enforces isolation. No service-role key exists anywhere.
- The browser never sends a result: only the word, answer and state it saw; `ReviewService` computes the new state and a database function writes state and history in one transaction (idempotent by request id).
- Writes go to an IndexedDB outbox first (`sync-engine.ts`) and are sent in the background; the UI shows confirmed state plus pending operations.
- Game, league, PvP and chest writes are HMAC-signed by the server (`GAME_SIGNING_KEY`); the database accepts only signed operations, so XP cannot be forged with the public key.
- Features are gated by `app_schema_version()`; older databases run with newer features off.
- Reminders: pg_cron (every 5 min) calls `POST /api/cron/notify`; `runReminders` sends at most one reminder per person.

## Rules
- Never run `npm run dev` for checks: it uses `.env` with the owner's real Supabase data and live writes ON. Use `npm run dev:mock` (5174) or `dev:mock-fsrs`.
- The owner runs schema SQL themselves (no DB credentials here). Features are gated by schema version (`LATEST_SCHEMA_VERSION` / `RECOMMENDED_SCHEMA_VERSION` in `server/supabase/supabase-database.ts`). Migrations are additive, idempotent, bump `app_schema_version()`; never edit an applied migration.
- Push `main` only when asked: a push deploys to production and may apply migrations.
- Check UI changes with real clicks in a browser, not only jsdom.
- Review and mastery rules must not be guessed: `config/review.config.ts`, `shared/review-logic.ts` and write paths follow the owner's stated rules; ask when unknown.
- Other models' work needs full verification (tests, tsc, eslint, build; look for test-only paths and unparsed HTTP shapes).
- Subagents: haiku only for single-file mechanical work, sonnet default, opus for architecture, security, concurrency, final branch review. Plans of 5+ tasks: show a model table first and wait for approval.
- Commits end with a `Co-Authored-By:` trailer (as given by the session's attribution reminder).
- Never use a service-role key; never write secret values; never commit `.env` or `backups/`; no "notion" in code (a test enforces it).

## Active work
- [study-revamp] plan 1/5 (dense reminders) pushed (a262501); owner still to set up pg_cron + run v23 — next: plan 2 PvP (Task 1 needs Supabase region), then plans 3–5 (`docs/superpowers/plans/2026-12-09-*`) — 2026-12-10
- [pvp-realtime] branch `feat/pvp-realtime`: uncommitted edits in `server/pvp-service.ts`, `bootstrap.ts`, `package.json` (plan 2 Task 2?) — owner to confirm owner — 2026-12-10
- [perceived-speed] plan 3 done on local branch `feat/perceived-speed` (8 commits, not pushed, not merged); 7 minors deferred; real-click check done in dev:mock — 2026-12-10

## Progress
- Done: Supabase move (v1, 2026-10-10); undo, FSRS, analytics, goals, practice, collections; AI chat; FSRS-only (v15/16); game phases 1 to 5 (v17 to v21); loot chests (v22); dense reminders and pg_cron timer (v23); smaller first load.
- Planned, not built (`docs/superpowers/plans/2026-12-09-*`): PvP realtime (v24), perceived speed, Quizlet-style UI, animations; latency roadmap in `docs/performance-optimization-roadmap.md`.

<!-- DETAILS: below this line is read on demand -->


## Features in depth
**Review** (`src/pages/ReviewPage.tsx`, `src/lib/session-machine.ts`, `session-controller.ts`, `server/review-service.ts`)
- Answer is accepted only after the card is flipped. Keys: Space flip, Left/Right answer, U undo, ? help (`hooks/useReviewShortcuts.ts`); swipe via `hooks/useSwipe.ts`, `lib/gesture.ts`. Optional extra key pairs and a "how sure are you" confidence prompt (`components/ConfidencePrompt.tsx`).
- Three scopes (`lib/review-scope.ts`): everything due, weakest words (`?focus=weak`, may include not-due words), select words (POST `/api/review-queue {ids}`). Early/random review via `ReviewService.focusIds('early'|'random')`, `RANDOM_REVIEW_SIZE = 30`.
- A per-account switch "count towards mastery" (v13, `user_settings.count_reviews_toward_mastery`). Off = answer recorded (`practiceOnly` path in `ReviewService.applyDecision`), after-state equals before-state, accuracy/streak/goals still count.
- Undo (`ReviewService.undo`, POST `/api/review-undo`): only the latest answer for that word; adds an undo row, deletes nothing; 409 if the word moved on. XP of an undone answer is reversed in the game ledger (plan default, `docs/gamification-plan.md`; (unconfirmed) in code).
- The session machine is a pure reducer returning the same object for invalid events. Answers go to the outbox; `pending` and `refused` lists show unconfirmed or refused answers beside the card. A sitting and the queue persist in local storage for resuming after reload.
- Session end shows `GET /api/sessions/:id/summary` (`sessionSummary`).

**Scheduling** (`shared/scheduler/*`, `config/review.config.ts`, `shared/review-logic.ts`)
- Original mastery rules (owner-specified, pinned by tests): Remember = mastery+1 (max 10), next date = review day + OLD mastery days; Not remember = mastery unchanged, date = next day. Due = mastery < 10 and date empty or <= today in the account's time zone. Definition and example hidden above mastery 5. New word defaults: mastery 1, no review date.
- FSRS (`shared/scheduler/fsrs.ts`, ts-fsrs, default parameters, `requestRetention` default 0.9, no same-day steps, no fuzz): Remember = Good, Not remember = Again (`config/review.config.ts fsrsRatingMap`; `rating-map.ts`). Every answer writes both schedules; `user_settings.scheduler` (`mastery_v1` | `fsrs`) chose which was in charge (v8). From v15 (FSRS-only, `docs/fsrs-only-redesign.md`) FSRS alone decides; mastery and review_date are frozen; `due_on` is the fallback due day for unseen words; `revision` guards stale writes; `suspended_at` archives a word.
- `shared/scheduler/strength.ts`: display-only "memory strength" level 1 to 10 from FSRS stability, bands New/Learning/Familiar/Strong/Master; never affects due dates.
- `comparison.ts`, `simulation.ts`: side-by-side schedules and the what-if replay (`GET /api/simulation?retention=`). Both stored nothing.
- Daily goals (v15): new words (counted by Date added), reviews, practice (v16); streak counts only when goals are met (`study_days.met`, `record_study_day`); optional `max_reviews_per_day`; maintenance mode (`shared/study-goals.ts`, `server/study-goals-service.ts`, `GET/PUT /api/study-goals`). Suggested goals 10 new / 30 reviews / 20 practice (`SUGGESTED_STUDY_GOALS`).

**Practice** (`shared/study-modes.ts`, `ReviewService.submitPractice`, `src/pages/PracticePage.tsx`): recognition, typing, cloze, listening (browser speech synthesis, `lib/speech.ts`). Judged on the server, stored as `review_logs.kind='practice'`. Practice mastery per word and mode is counted from history, capped at `PRACTICE_MASTERY_MAX` (3), never stored. `shared/true-mastery.ts` (400 lines) estimates "True Mastery" (shown as Practice score) from practice history (`hooks/useTrueMastery.ts`, `GET /api/practice-history`). `shared/weak-recovery.ts` gives weak-word recovery from `weak_word_days()` (v14).

**Vocabulary** (`server/vocabulary-service.ts`, `shared/vocabulary.ts`, `lib/vocabulary-store.ts`): list, create (duplicate check returns 409 with existing entries), `importBatch` (max 50 rows per request, rows idempotent by row id, new words spread at `wordsPerDay`), partial `update`, `trash`/`restore`, `setArchived` (POST `/api/vocabulary/archive`). Import parsing in `shared/import.ts` and `lib/spreadsheet.ts` (read-excel-file). Export: `shared/export-format.ts`, `server/export-service.ts`, `GET /api/export`. Library (`server/library-service.ts`, `shared/library.ts`): collections, examples, relations.

**AI Chat** (`server/ai-service.ts`, `ai-service-impl.ts`, `src/pages/ChatPage.tsx`, `lib/chat-stream.ts`): modes `general` and `vocabulary_expert`; providers `openai` (any OpenAI-compatible, via `AI_BASE_URL`) and `anthropic`. Replies stream; reply deadline `AI_REPLY_DEADLINE_MS` (default 280000, max 290000, under Vercel's 300 s); one retry pair on 503. Rate limits `AI_RATE_LIMIT_*` stored in `ai_rate_limits`. Vocabulary Expert stores a structured analysis (`vocabulary_analysis`, v11), and `POST .../vocabulary-save` adds the word; the assistant message links to it (v12). Failed replies are never saved. `lib/thinking-engine.ts`, `thinking-content.ts` supply the waiting-indicator text (`npm run thinking:variety`).

**Game** (`shared/gamification/*`, `server/game-service.ts`, `src/lib/game-state.ts`)
- XP (`xp.ts`): due 10, new 17, early 5, extra 5, practice 5, goal day +50, all quests +50. Anti-abuse `RATE_LIMIT` (min gap 600 ms, 90 per minute earn XP) and `DAILY_XP_CAP` 500 review and 500 practice. Combo, comeback bonus (after 3 days, +100), bonuses add up then multiply once.
- `engine.ts` `sync(snapshot, context)` is a pure function producing a `GameChange` (XP ledger, quests, badges, streak freezes, rewards, stardust); `GameService.sync()` runs it after answers and `claim()` hands out rewards. Levels, quests, badges, catalog in sibling files. Admin-switchable events (`game_events`).
- Economy (v19): stardust ledger, shop (`/api/shop`), companions/pets and themes (`/api/collection`), weekly boss (`/api/boss`).
- Competition (v18, `server/competition-service.ts`): nicknames (`nickname.ts`, `blocklist.ts`), 8 league tiers of 20 with bots (`league.ts`, week in `Asia/Ho_Chi_Minh`), friends and invites, profiles, challenges (`CHALLENGE_XP` won 100, draw 50), reports, admin (`/api/admin*`, needs `ADMIN_EMAILS` and a row in `app_admins`).
- Chests (v22, `docs/loot-chests.md`): `shared/gacha.ts`, `server/gacha-service.ts`; 3 keys a day (cap 99), 10 shards buy a key, up to 10 chests per open, pity, idempotent by request id; rolled on the server, committed by `apply_gacha_open()`.

**PvP** (`shared/pvp.ts`, `server/pvp-service.ts`, `src/pages/PvpPage.tsx`, `docs/gamification-plan.md` phase 5): 100 HP, hit 10, crit 15 within 3 s, wrong answer locks 3 s, match 120 s, 40 questions, a silent player is gone after 15 s, a rival bot joins after 10 s of waiting, Elo K 32 start 1000, seasonal carry-over. The server builds questions and seals each right answer with a key derived from `GAME_SIGNING_KEY`, so players cannot read it. Clients heartbeat `POST /api/pvp/match/:id` about once a second (`PvpService.tick/view`); mock-mode uses `server/mock/mock-pvp.ts`. Realtime version is only planned.

**Reminders** (`shared/notifications.ts`, `server/notification-service.ts`, `src/lib/push.ts`, `src/components/Reminders.tsx`)
- Per account: `push_subscriptions` (devices) and `notification_settings` (streak, league, reminder time, social, quiet hours, `dense`).
- `decide(candidates, league, social, now)` is a pure function picking one reminder per person per run by `PRIORITY`. Limits: 2 a day normal, 15 dense, at least 45 minutes apart (enforced in `notify_claim`), dense streak times 18:00 20:00 21:30 22:30 23:30, reminder window 120 min, golden-hour lead 20 min.
- `runReminders(db, sender, now)` returns `{people, sent, gone, failed}`; gone push endpoints are cleaned. The server holds no key that reads all accounts: `NotifyDatabase` calls SQL functions (`notify_candidates`, `notify_claim`) that only answer the `CRON_TOKEN` (SHA-256 in `notify_secret`).

**Offline / PWA** (`docs/offline-mode-design.md`): see Architecture. Display preferences are per browser (`lib/settings.ts`).

## Architecture
- Layers: browser SPA -> Hono API (`server/create-app.ts`) -> services -> repository/gateway (`server/supabase/*`) -> Supabase PostgREST/RPC -> Postgres with RLS. Pure rules in `shared/` run in both browser and server; Zod schemas in `shared/api.ts` (1643 lines) are the HTTP contract, parsed on both sides.
- Entry points: dev = `vite.config.ts` plugin `apiDevServer` serves `/api/*` through `server/bootstrap.ts` in the Vite process (mode `mock`/`mock-fsrs` forces `DATA_MODE=mock`; otherwise `process.loadEnvFile()` reads `.env`). Vercel = `api/index.ts` (rewrite `/api/(.*)` to `/api`; other paths to `/index.html`; `maxDuration` 300). Self-host = `server/index.ts` (esbuild bundle `dist-server/index.js`, serves `dist/`, port `PORT` default 8787).
- `buildApp()` in `server/bootstrap.ts`: `loadConfig` (`server/env.ts`) decides mode: supabase (when `NODE_ENV=production`, `SUPABASE_URL` or `DATA_MODE=supabase`) or mock. Supabase mode builds `createSupabaseAccounts(...)`, a gateway that verifies each token (`createSupabaseVerifier`, `accountFromClaims`) and assembles an `AccountSession` (`server/accounts.ts`) with all services bound to that user's client (`createUserClient`). Missing or bad config gives 503 with reasons (never a secret). Mock mode wires in-memory repositories (`server/mock/mock-repository.ts`, 1182 lines) and one shared sample account.
- `create-app.ts` middleware: gzip `compress()`, `Cache-Control: no-store` on `/api/*`, origin check on non-GET (cross-site writes 403), body limit 96 KB, `app.onError` mapping `HttpError`, `AiError`, `DatabaseError`. `require*` helpers return 503 when a service is off. Public routes: `/api/health`, `/api/config` (5 minute public cache in production). `/api/cron/notify` is authenticated by `CRON_TOKEN` bearer.
- Security rules: `isPrivilegedSupabaseKey` rejects a service-role/secret key at start-up; `tests/frontend-secrets.test.ts` forbids browser code reading env or naming secrets and forbids any server setting containing "SECRET" (hence `CRON_TOKEN`). `REVIEW_WRITES_ENABLED=false` freezes all writes.
- Game writes: server signs payload (`signGameChange`, HMAC) valid about a minute; database functions `game_commit`, `game_apply`, `pvp_apply` verify against `game_signing_key`. v18 also adds triggers refusing direct PostgREST table writes to `review_logs`, `card_states`, `study_days` (path check; that `request.path` is set by hosted PostgREST was assumed, not checked live).
- Client state: `src/app-context.tsx` (`createAppServices`, `AppProvider`, hooks `useApp`, `useVocabulary`, `useSync`, `useLibrary`, `useSettings`, `useUiLanguage`, `useCounting`). `App.tsx` boots with `Boot` (fetches `/api/config` and imports `lib/supabase-auth.ts` in parallel), then `AccountApp` (sign-in) and `Workspace`. Router is a minimal History API router (`lib/router.ts`, `ROUTES` of 24 paths, `?word=` opens the word panel). Dashboard and Review are in the entry chunk; the other 22 pages are `lazy()`.
- Data fetch: `hooks/useRemote.ts`; API wrapped by `withCachedReads` (`lib/offline/cached-api.ts`) which stores each successful read in IndexedDB and serves it only when the server is unreachable (day-scoped reads only if same day; others up to 7 days; `READ_CACHE_VERSION = 2`).
- Offline outbox: `lib/offline/storage.ts` (IndexedDB per account, memory fallback), `ops.ts` (pure fold of pending ops over server state), `sync-engine.ts` (serial send, per-entity order, exponential backoff with jitter, 401 pauses a minute, 4xx refusals move to `failed` until Retry or Dismiss), `send.ts`, `service-worker.ts`. `public/sw.js`: network-first pages, cache-first hashed assets, never touches `/api/`; `vite.config.ts` plugin `serviceWorkerPrecache` fills `PRECACHE` and the cache version at build; registered only when page says `app-mode: production`.
- Build plugins in `vite.config.ts`: `loadHints` (preload fonts, modulepreload auth chunk), `supabasePreconnect`. Vercel caching headers in `vercel.json`: assets immutable, `sw.js`, `/`, `/index.html` no-cache.
- Why FSRS and mastery both kept: v3 to v14 wrote both so switching converts nothing; v15 moved to FSRS-only.

## Data model and storage
Tables by migration (all RLS, `user_id = auth.uid()` unless public by design). Composite FKs (id, user_id) stop cross-user links.
- v1: `vocabulary` (word, meaning, definition, example, date added, trash column name (unconfirmed)), `card_states` (mastery, review_date, later FSRS columns), `review_logs` (append-only history), `user_settings` (time zone etc.). Function `apply_review` (later `record_review`, `undo_review`).
- v2 `study_sessions`, `app_schema_version()`; v3 FSRS columns; v4 analytics functions; v5 daily goals and confidence; v6 practice rows (`kind='practice'`, `answer_correct`, `submitted_answer`, `grading`); v7 `collections`, `collection_items`, `vocabulary_examples`, `vocabulary_relations`; v8 scheduler switch; v9 `practice_history`; v10 `ai_conversations`, `ai_messages`, `ai_rate_limits`; v11 `vocabulary_analysis`; v12 message `saved` metadata; v13 count-toward-mastery; v14 `weak_word_days()`.
- v15 FSRS-only (`due_on`, `revision`, `suspended_at`, two goals, maintenance mode, `max_reviews_per_day`, `ui_language`, `record_*` functions that save and undo under FSRS alone); v16 (`20261029090100_fix_study_days.sql`) practice goal, rebuilt `study_day_counts`, `record_study_day`; it exists because v15 was first applied without it. Never edit an applied migration (this caused a production outage in the past).
- v17 game: `game_state`, `game_quests`, `game_badges`, `game_freezes`, `game_rewards`, `xp_ledger`, `game_signing_key`; v18 competition: `public_profiles`, `league_tiers`, `league_groups`, `league_members`, `follows`, `invites`, `challenges`, `reports`, `blocks`, `app_admins`; v19 economy: `stardust_ledger`, `inventory`, `game_events`; v20 reminders: `push_subscriptions`, `notification_settings`, `notifications_sent`, `notify_state`, `notify_secret`; v21 PvP: `pvp_ratings`, `pvp_queue`, `pvp_matches`, `pvp_questions`, `pvp_answers`; v22 `gacha_state`, `gacha_inventory`, `gacha_opens`; v23 `notification_settings.dense`, `notify_candidates` returns dense, goal progress and last send time, 45-minute gap in `notify_claim`.
- Schema gating: `LATEST_SCHEMA_VERSION = 23` and `RECOMMENDED_SCHEMA_VERSION = 23` in `server/supabase/supabase-database.ts`; the gateway selects columns per `schemaVersion` (for example `schemaVersion >= 23` for `dense`); `capabilitiesAt` in `server/supabase/supabase-repository.ts`. Settings -> Connection shows the version found. Planned v24 (`20261210090000_pvp_realtime.sql`) is in a plan only, not in the repo.
- Production DB version: owner runs SQL; last confirmed in notes was v21 pending (2026-10-31). Whether v22 and v23 are applied is (unconfirmed). The Vercel Supabase integration may apply `supabase/migrations` on deploy (also unconfirmed).
- Review history starts 2026-10-10; earlier reviews were never logged individually.
- Client storage: IndexedDB outbox, read cache, queue and session in local storage; `localStorage` display settings (`lib/settings.ts`), counting preference (`lib/counting-preference.ts`).
- Backup file format: `shared/backup.ts`; import script `scripts/supabase-import.ts` (dry run, `-- --apply`); `backups/` is git-ignored (holds owner vocabulary).

## Key flows
1. Start-up: `main.tsx` registers the service worker, renders `App` -> `Boot` fetches `/api/config` -> `createSupabaseAuth` -> `AuthScreen` or `Workspace` with `createAppServices` (API client with bearer token, outbox, stores).
2. Review answer: Review page -> `session-controller` records op in outbox (`ops.ts`), session machine moves to the next card -> `sync-engine` POSTs `/api/review-action {pageId, action, expected, requestId, sessionId, ...}` -> `ReviewService.submitAction` re-reads the word, `checkEligibility`, computes mastery/FSRS state, calls the database function (state + log in one transaction; outcome applied, already_applied, conflict) -> `GameService.answerSince` syncs XP, quests, goals (`StudyGoalsService.progress`, `recordDay`) -> response includes game feedback; engine emits `settled`.
3. Add word: `AddPage` -> optimistic entry via `vocabulary-store` + outbox op -> `POST /api/vocabulary` (409 duplicate shows existing) -> `VocabularyService.create`.
4. Practice: `POST /api/practice` -> `submitPractice` judges per mode -> stores `practice` log -> returns verdict and practice mastery.
5. Duel: lobby (`GET /api/pvp`) -> `POST /api/pvp/queue` -> poll `/api/pvp/tick` and `/api/pvp/match/:id` -> answers `POST .../answer` (practice record saved inline, which is why it is slow) -> `settle` computes result, Elo, reward.
6. Reminder run: pg_cron `notify-every-5-min` -> `net.http_post` to `/api/cron/notify` with Bearer `CRON_TOKEN` and `x-vercel-protection-bypass` (Vault secrets `notify_app_url`, `notify_cron_token`, `notify_vercel_bypass`) -> `runReminders` -> `notify_candidates` -> `decide` -> `notify_claim` -> web-push send. Nightly job `notify-cleanup` at 03:17.
7. Chest open: `POST /api/gacha/open {chestId, count, requestId}` -> `GachaService.open` (daily key grant, affordability, rate limit) -> server rolls -> `apply_gacha_open()` -> response.

## Module map
- `server/`: `create-app.ts` (routes, ~1386 lines), `bootstrap.ts`, `env.ts` (`loadConfig`), `errors.ts` (`HttpError`), `keyed-mutex.ts`, `review-service.ts` (queue, answer, undo, practice, scheduler, simulation, summary), `vocabulary-service.ts`, `vocabulary-repository.ts`/`vocabulary-catalog.ts` (interfaces), `analytics-service.ts`, `study-goals-service.ts`, `game-service.ts` (~900), `competition-service.ts` (~820), `pvp-service.ts` (~600), `gacha-service.ts`, `notification-service.ts`, `library-service.ts`/`library-store.ts`, `goal-store.ts`, `scheduler-store.ts`, `export-service.ts`, `ai-service.ts` + `ai-service-impl.ts`. `supabase/`: `supabase-database.ts` (2016 lines; `VocabularyDatabase`, `DatabaseError`, row Zod schemas, version-gated column lists), `supabase-repository.ts`, `supabase-accounts.ts`, `supabase-library.ts`, `supabase-gacha-store.ts`, `backup-import.ts`, `database.types.ts`. `mock/`: `mock-repository.ts`, `mock-competition.ts`, `mock-pvp.ts`, `sample-rules.ts`.
- `shared/`: `api.ts` (all request/response Zod schemas), `review-logic.ts`, `vocabulary-status.ts`, `metrics.ts`, `analytics.ts`, `weak-words.ts`, `weak-recovery.ts`, `true-mastery.ts`, `study-modes.ts`, `session-planner.ts`, `study-goals.ts`, `library.ts`, `import.ts`, `export-format.ts`, `backup.ts`, `dates.ts`, `text.ts`, `notifications.ts`, `pvp.ts`, `pvp-words.ts`, `gacha.ts`, `gamification/` (`engine, xp, levels, quests, badges, catalog, economy, league, nickname, blocklist, streak`), `scheduler/` (`fsrs, rating-map, active, comparison, simulation, strength`).
- `src/pages/`: Dashboard, Review, Practice, Add, Import, Bank, Collections/Collection, Calendar, Chat, WeakWords, Insights, Settings, Achievements, League, Friends, Profile, Admin, Shop, Collection (pets), Boss, Chests, Play, Pvp, Help.
- `src/components/`: Flashcard, ReviewScreen/Controls/Progress, WordDetailPanel (footer buttons have distinct `key`s on purpose), AppShell (nav, sync status), AuthScreen, Onboarding (first-time tour), GameBar, Quests, League, Reminders, GoalSection, ScheduleSimulation, charts (`BarChart`), `ui.ts` (shared class names, `BUTTON_PRIMARY`).
- `src/lib/`: `api-client.ts` (`ApiError`, `createAppApi`, `appApi`, `fetchAppConfig`), `supabase-auth.ts`, `auth.ts`, `router.ts`, `i18n.ts` (`pick(lang, en, vi)`), `bank-query.ts`, `library-store.ts`, `export.ts`, `perf.ts`, `push.ts`, `gacha-sound.ts`, `vocabulary-analysis.ts`, `review-focus.ts`.
- `scripts/`: `supabase-import.ts`, `supabase-verify.ts`, `generate-emoji-pool.ts`, `thinking-variety.ts`, `lib/supabase-session.ts`.
- Root: `eslint.config.js`, `tsconfig.json` (strict, `noUncheckedIndexedAccess`, ES2023, `verbatimModuleSyntax`), `vite.config.ts`, `vercel.json`, `index.html`. Root also holds untracked leftovers: `dev-server.log`, `tsc-errors*.txt`, `Notion-flashcards-UI/` (empty), `.impeccable/`, `.superpowers/`.

## Setup and environment
- Prerequisites: Node 24.x (README says 24.15 or newer), npm. In PowerShell use `npm.cmd` if script policy blocks `npm`.
- Try without account: `npm install`, `npm run dev:mock`, open http://localhost:5174. Sample words are in memory and lost on restart.
- Own Supabase: create project, run `supabase/migrations/*.sql` in order in the SQL Editor (once each), set Auth Site URL and redirect `http://localhost:5173`, copy `.env.example` to `.env`.
- Env var names (values never recorded): `SUPABASE_URL`, `SUPABASE_ANON_KEY` (alias `SUPABASE_PUBLISHABLE_KEY`), `DATA_MODE`, `REVIEW_TIMEZONE`, `REVIEW_WRITES_ENABLED`, `GAME_SIGNING_KEY` (32+ chars; same value in `public.game_signing_key`), `ADMIN_EMAILS`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `CRON_TOKEN`, `AI_PROVIDER`, `AI_MODEL`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `AI_API_KEY`, `AI_BASE_URL`, `AI_REASONING_EFFORT`, `AI_MAX_TOKENS`, `AI_TEMPERATURE`, `AI_MAX_INPUT_CHARS`, `AI_REPLY_DEADLINE_MS`, `AI_REQUEST_TIMEOUT_MS`, `AI_RATE_LIMIT_{GENERAL,VOCABULARY_EXPERT}_PER_{MINUTE,DAY}`, `PORT`, `NODE_ENV`, `MOCK_FSRS_ONLY` (set by vite mock-fsrs mode), script vars `MIGRATION_EMAIL`, `MIGRATION_PASSWORD`, `VERIFY_A_*`, `VERIFY_B_*`. GitHub repo secrets for the manual workflow: `APP_URL`, `CRON_TOKEN`, `VERCEL_AUTOMATION_BYPASS_SECRET`. Supabase Vault secrets: `notify_app_url`, `notify_cron_token`, `notify_vercel_bypass`.
- External services: Supabase (Auth, Postgres, extensions pg_cron and pg_net for the timer), Vercel, an AI provider (optional), push services via VAPID. Local `.env` points at the owner's real project with writes ON.
- Launch configs in `.claude/launch.json`: `flashcards` (npm run dev, 5173, avoid), `flashcards-mock` (5174), `flashcards-mock-fsrs` (5175).
- Reminder timer setup (owner, once): enable pg_cron and pg_net, add the three Vault secrets, run `supabase/setup/notify-timer.sql`; check with `cron.job_run_details` and `net._http_response` (expect 200 and JSON with people/sent/gone/failed). The SQL comments are in Vietnamese. Deploying new code without this timer means no reminders (the GitHub workflow no longer runs on a schedule).

## Testing
- Runner: Vitest 5 (`vitest.config` is inside `vite.config.ts`): include `tests/**/*.test.{ts,tsx}`, setup `tests/setup.ts` (jest-dom, cleanup, `asyncUtilTimeout` 4 s), `testTimeout` 30 s, `maxWorkers` 50%. Component tests opt in to jsdom per file.
- One test: `npx vitest run tests/server/pvp.test.ts` (any path or `-t "name"`).
- Layers: `tests/shared/` pure logic (FSRS, review-logic, gamification, pvp, notifications, simulation); `tests/server/` HTTP API through real routes (`api.test.ts`, `supabase-api.test.ts`, `ai-chat-api.test.ts`, `pvp-api.test.ts`, `notifications-api.test.ts`, `gateway-versions.test.ts`, `reminder-payload.test.ts`, ...); `tests/database/` schema and RLS on PGlite (`schema.test.ts`, `schema-v16-upgrade.test.ts`, `competition`, `economy`, `gacha`, `game`, `notifications`); `tests/client/` pages and libs in jsdom (review, practice, chat, sync-engine, chests, reminders, ...); root `tests/frontend-secrets.test.ts` and `tests/no-notion.test.ts` guard rules.
- Helpers: `tests/helpers/test-database.ts` (PGlite plus stubbed `auth.users`, `auth.uid()`, roles; applies all migrations), `pg-vocabulary-database.ts` (SQL mirror of `VocabularyDatabase` standing in for `supabase-database.ts`), `supabase-app.ts`, `fake-api.ts`, `fake-auth.ts`, `fake-catalog.ts`, `fixtures.ts`, `xlsx-file.ts`; `tests/fixtures/fsrs_only_as_first_applied.sql`.
- Gotcha: the API tests use the SQL mirror, so mistakes in the real gateway are only caught by `tests/server/gateway-versions.test.ts` (a recording stand-in checks that no version is asked for a table, column or function it lacks). Run it after touching `supabase-database.ts`. Add upgrade tests from the old form of a database for every migration.
- Hand-only checks: real browser clicks (use `dev:mock` or `dev:mock-fsrs`), web push on a real device (the in-app browser has notifications denied), live Supabase behaviour (`npm run supabase:verify`, owner runs in their terminal with throwaway accounts), Realtime, listening voices across devices.
- Verification set before declaring done: `npx vitest run`, `npm run typecheck`, `npm run lint`, `npm run build`. Status of the suite on this branch not run for this draft.

## Release and deploy
- Vercel project linked to the GitHub repo (`khoa-nhd/Flashcards`, public: never commit vocabulary or `.env`); every push to `main` deploys to production. Branches in use: `main`, `feat/pvp-realtime` (current), `fix/notification-debug-logging`, `newfeature`.
- Vercel build runs `vite build` (not `npm run build`; no typecheck there) with output `dist`, plus the `api/index.ts` function. Env changes need a redeploy.
- Order for a schema change: write additive migration + tests, bump `LATEST/RECOMMENDED_SCHEMA_VERSION`, tell the owner which file to run, then deploy (either order is safe because features are gated).
- After deploy check `/api/health` (`ok: true`, `mode: supabase`) and the version in Settings -> Connection.
- Production protection: deployment is protected, so the timer sends `x-vercel-protection-bypass`.
- Self-host: `npm run build`, `NODE_ENV=production npm start`, behind HTTPS.
- Package version stays 0.1.0; there is no changelog or version tag process (unconfirmed).

## Known issues and tech debt
- Sync is refresh-based, not real-time; the bank loads all words and searches in the browser (comfortable to low thousands).
- Latency (`docs/performance-optimization-roadmap.md`, audit of 2026-11-05 at v21): request path Vietnam -> Vercel edge (hkg1) -> function (iad1) -> Supabase (likely Sydney, region unconfirmed); a review answer does 17 to 26 sequential PostgREST calls; many read routes fetch every card (`listLiveRecords`, `listEntries`). That document says all pages are statically imported, which is outdated: pages are now lazy (commit 7b998e9). Fix steps: set function region near the DB in `vercel.json` (not yet done), aggregate in SQL, shared cache. `docs/performance-roadmap.md` is an older October document.
- PvP is polled once a second and `answer()` waits for the practice record; plan to fix is `docs/superpowers/plans/2026-12-09-2-pvp-realtime.md` (schema v24, `@vercel/functions` `waitUntil`, Realtime Postgres Changes, `mergeLive`).
- Docs lag the code: README's database-update table stops at v14 and says "mastery schedule in charge"; the README API table omits game, pvp, notifications, ai routes; `docs/review-logic.md` describes mastery era rules. Prefer the code and this file.
- Signed-in users can write their own rows via the Supabase API bypassing review rules (v18 triggers narrow this for history tables); leaderboard comparison relies on the signed-operation design.
- v18 lockdown relies on PostgREST `request.path` (not verified live).
- Duplicate detection can be beaten by two simultaneous submissions from two devices.
- FSRS uses default parameters, not fitted; two answer buttons only; recall estimate is a model output, not measured.
- Listening mode depends on browser speech synthesis and has not been judged across devices.
- Excel import: `.xlsx` only, first sheet only.
- Only the latest answer can be undone.
- Root clutter: `tsc-errors*.txt`, `dev-server.log`, an empty `Notion-flashcards-UI/` folder (untracked or ignored; `*.log` is ignored).
- `docs/production-compatibility-audit.md` (2026-10-14) describes production at schema 9; it is stale.
- Planned UI work (Quizlet-style tokens, Be Vietnam Pro font swap, animations) would touch `src/index.css` tokens and `components/ui.ts`.

## Glossary
- Mastery: legacy 0 to 10 level driving the old schedule; display mirror after v15. Memory strength: display-only 1 to 10 level from FSRS stability (`shared/scheduler/strength.ts`).
- Due: a word whose schedule date (FSRS due, or `due_on` fallback) is today or earlier in the account's time zone.
- Schema version / `app_schema_version()`: integer set by the latest applied migration; gates features.
- Outbox / op: a pending change in IndexedDB with a client request id.
- Count towards mastery: per-account switch; off keeps word state unchanged but records the answer.
- Practice mastery: 0 to 3 count of correct practice answers per mode. True Mastery / Practice score: estimate computed from practice history.
- Weak words: words needing attention with reasons; under FSRS ordered by estimated recall.
- Stardust: soft currency; shards/keys: chest economy; pity: guarantee counter for rare drops; companions/pets: equippable collectibles.
- League tier / group: weekly competition of up to 20 (bots fill empty seats); promotion/demotion by `outcomeOf`.
- Rival: PvP bot opponent (`rivalFor`, `playRival`). Sealed answer: PvP answer encrypted with a server-derived key (`seal`/`unseal`).
- Dense reminders: schema v23 mode, up to 15 reminders a day.
- Mock / mock-fsrs mode: in-memory sample data servers, never touching a database.
- Moonrise/Moonset: names of the existing celebration scenes (reduced-motion aware).

## Decisions
2026-12-09 — Reminder timer moved from GitHub Actions to Supabase pg_cron every 5 min (`supabase/setup/notify-timer.sql`, outside migrations) — GitHub ran the 15-min cron only 2–3 times a day, so most reminders were missed; pg_cron keeps secrets in Vault.
2026-12-09 — Dense reminders: off = max 2/day (`reminder`, `streak_2230`), on = max 15/day, ≥45 min apart, one per person per run; league/friends/golden only in dense mode — owner asked for "1–2 a day" off and "as many as possible" on, capped so Android does not mute the site.
2026-12-09 — Work split into 5 plans (notifications → PvP → perceived speed → Quizlet-style UI → Duolingo-style animation), run subagent-driven with the model table in each plan — owner asked for separate plans and chose subagent-per-task.
2026-12-09 — UI plan: font Be Vietnam Pro instead of Quizlet's paid Hurme; page ground #0a092d instead of #000; no animation library; no Duolingo mascot/art; images techniques skipped (no `<img>` in the app) — owner handed these calls to Claude.

## Open questions
- Supabase region (Project Settings → General) — needed for PvP plan Task 1 (`vercel.json` `regions`).
- Is the uncommitted work on `feat/pvp-realtime` from another session, and should it continue?
- Production schema version: v22/v23 applied yet? (unconfirmed)
- `dense_due` counts words due by end of today, so it rarely fires; change to "due now"? (changes the daily reminder count too)

## Log
2026-12-10 — Dense reminders + pg_cron timer merged into `main` and pushed (f85674d..a262501); performance roadmap doc committed.
2026-12-09 — Notifications design + 5 implementation plans written (`docs/superpowers/specs`, `docs/superpowers/plans`).
