# Thông báo: bộ hẹn giờ pg_cron + chế độ "Nhắc học dày đặc" — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thông báo đến đúng giờ (bộ hẹn giờ 5 phút trong Supabase) và có chế độ dày đặc tùy chọn: tắt ≤ 2/ngày, bật ≤ 15/ngày cách nhau ≥ 45 phút.

**Architecture:** Schema v23 thêm `notification_settings.dense`, cho `notify_candidates` trả thêm tiến độ mục tiêu và giờ gửi gần nhất, và cho `notify_claim` tự chặn khoảng cách 45 phút. Quy tắc chọn thông báo nằm trong hàm thuần `decide()` ở `shared/notifications.ts`. Bộ hẹn giờ là một file SQL chạy tay riêng (`supabase/setup/notify-timer.sql`), không nằm trong `migrations/` vì pglite của bộ test không có pg_cron.

**Tech Stack:** TypeScript, Vitest, PGlite (test DB), Supabase Postgres (pg_cron, pg_net, Vault), Hono, React 19.

**Spec:** `docs/superpowers/specs/2026-12-09-notifications-design.md`

## Global Constraints

- Schema version mới: **23**. Migration: `supabase/migrations/20261209090000_dense_notifications.sql`, bắt đầu bằng `create or replace function public.app_schema_version() ... select 23`, chạy lại được nhiều lần (mọi câu lệnh idempotent), kết thúc bằng `notify pgrst, 'reload schema';`.
- `DAILY_LIMIT_NORMAL = 2`, `DAILY_LIMIT_DENSE = 15`, `MIN_GAP_MINUTES = 45`, bộ hẹn giờ `*/5 * * * *`, `timeout_milliseconds := 60000`.
- Mốc chuỗi dày đặc: `['18:00', '20:00', '21:30', '22:30', '23:30']`. Mục tiêu mặc định khi chưa đặt: 10 / 30 / 20 (`SUGGESTED_STUDY_GOALS`).
- Mọi chuỗi hiển thị có cả tiếng Việt và tiếng Anh qua `pick(lang, en, vi)`.
- Không bao giờ chạy `npm run dev` để kiểm tra (ghi vào dữ liệu thật). Dùng `npm run dev:mock`.
- Không commit lên `main` rồi push khi chưa được hỏi; không chạy SQL trên Supabase thật (chủ dự án tự chạy).
- Mỗi commit kết thúc bằng dòng `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Bộ hẹn giờ trễ nhiều giờ** (ví dụ lần chạy lúc 23:10 sau khi lỡ từ 17:00) → chỉ 1 thông báo, là mốc chuỗi muộn nhất; không dồn. Test ở Task 2.
2. **Người chưa mở app hôm nay** (không có hàng `study_days`) → `goal_progress` vẫn có mục tiêu thật, phần trăm là 0, không chia cho 0. Test ở Task 1 và Task 2.
3. **Mọi mục tiêu đặt bằng 0** → `goalPercent` trả 100 và `left = 0`, không gửi `goal_*`. Test ở Task 2.
4. **Hai lần chạy chồng nhau** (chạy tay + hẹn giờ) → `notify_claim` chỉ giữ chỗ cho một. Test ở Task 1.
5. **Database v22 (chưa chạy migration)** → app vẫn chạy, công tắc dày đặc ẩn, lưu cài đặt không ghi cột `dense`. Test ở Task 3.

---

## Bảng model dự kiến (chờ chủ dự án duyệt)

| Task | Nội dung | Model | Lý do |
|---|---|---|---|
| 1 | Migration v23 + test DB | sonnet | SQL nhiều hàm, cần đọc migration cũ |
| 2 | `decide()` dày đặc + unit test | sonnet | Logic cốt lõi, nhiều trường hợp |
| 3 | Server: đọc dữ liệu mới, cờ v23 | sonnet | Sửa nhiều file |
| 4 | Giao diện công tắc | sonnet | React + bấm thật |
| 5 | File bộ hẹn giờ + bỏ lịch GitHub + README | haiku | Máy móc, nội dung có sẵn trong plan |
| Cuối | Review toàn nhánh | opus | Review cuối |

---

### Task 1: Migration v23

**Files:**
- Create: `supabase/migrations/20261209090000_dense_notifications.sql`
- Modify: `server/supabase/database.types.ts` (thêm `dense` vào `notification_settings` Row/Insert/Update; cập nhật kiểu trả về `notify_candidates`)
- Test: `tests/database/notifications.test.ts`

**Interfaces:**
- Produces: `notification_settings.dense boolean not null default false`; `notify_candidates(p_token, p_now)` trả thêm 3 cột cuối theo thứ tự `dense boolean, goal_progress jsonb, last_sent_at timestamptz`; `goal_progress` có khóa `new_words, reviews, practice, new_goal, review_goal, practice_goal` (số nguyên, không null); `notify_claim` bỏ qua (không chèn, không trả) mọi send của người có `notifications_sent.sent_at > now() - interval '45 minutes'`, và trong một lần gọi chỉ giữ chỗ tối đa 1 send/người.

- [ ] **Step 1: Viết test hỏng** — thêm vào `tests/database/notifications.test.ts`:
  - `it('reads dense, today’s goal progress and the last send')`: alice có `notification_settings.dense = true`, hàng `study_days` hôm nay `reviews=12, review_goal=30, new_words=0, new_goal=10, practice=0, practice_goal=20`, một `notifications_sent` 10 phút trước → hàng của alice có `dense === true`, `goal_progress` bằng `{ new_words: 0, reviews: 12, practice: 0, new_goal: 10, review_goal: 30, practice_goal: 20 }`, `last_sent_at` khác null. Bob: `dense === false`, `last_sent_at === null`.
  - `it('falls back to the chosen goals, then the suggested ones, when today has no row')`: bob có `user_settings.study_goal_reviews = 50`, các goal khác null, không có `study_days` → `goal_progress` = `{ new_words: 0, reviews: 0, practice: 0, new_goal: 10, review_goal: 50, practice_goal: 20 }`.
  - `it('claims nothing within 45 minutes of the last send, and one send per person per call')`: alice gửi 30 phút trước → `notify_claim` với 1 send cho alice trả 0 hàng; không có lần gửi trước, 2 send khác key → trả đúng 1 key (key đầu tiên trong `p_sends`).
  - Cập nhật `candidateRowSchema` mong đợi để có 3 cột mới (Task 3 sửa schema; ở task này test đọc thẳng bằng `db.admin`/rpc thô).
- [ ] **Step 2: Chạy và thấy hỏng** — `npx vitest run tests/database/notifications.test.ts` → FAIL (cột `dense` không tồn tại).
- [ ] **Step 3: Viết migration.**
  - `alter table public.notification_settings add column if not exists dense boolean not null default false;`
  - `drop function if exists public.notify_candidates(text, timestamptz);` rồi tạo lại y nguyên bản v20 cộng 3 cột. `goal_progress`: `left join public.study_days d on d.user_id = c.user_id and d.day = c.today`; mục tiêu = `coalesce(d.new_goal, us.study_goal_new_words, 10)` (tương tự 30, 20); phần đã làm = `coalesce(d.new_words, 0)`... `last_sent_at` = `(select max(n.sent_at) from public.notifications_sent n where n.user_id = c.user_id)`. Giữ `revoke/grant` như cũ.
  - `notify_claim`: trước `insert`, với mỗi người trong `p_sends` gọi `pg_advisory_xact_lock(hashtext('notify:' || user))`; chỉ chèn hàng đầu tiên (theo thứ tự trong mảng, dùng `with ordinality`) của mỗi người, và chỉ khi `not exists (select 1 from notifications_sent where user_id = … and sent_at > now() - interval '45 minutes')`.
- [ ] **Step 4: Chạy lại** — `npx vitest run tests/database` → PASS toàn bộ (kể cả `schema.test.ts` nếu nó kiểm tra phiên bản: cập nhật số mong đợi lên 23).
- [ ] **Step 5: Commit** — `git add supabase/migrations/20261209090000_dense_notifications.sql server/supabase/database.types.ts tests/database && git commit -m "Add schema v23: dense reminders, goal progress, 45-minute gap"`

---

### Task 2: Quy tắc `decide()`

**Files:**
- Modify: `shared/notifications.ts`
- Test: `tests/shared/notifications.test.ts`

**Interfaces:**
- Produces (trong `shared/notifications.ts`):
  - `export interface GoalProgress { newWords: number; reviews: number; practice: number; newGoal: number; reviewGoal: number; practiceGoal: number }`
  - `Candidate` thêm `dense: boolean; goalProgress: GoalProgress; lastSentAt: string | null` (ISO).
  - `export const DAILY_LIMIT_NORMAL = 2; export const DAILY_LIMIT_DENSE = 15; export const MIN_GAP_MINUTES = 45; export const DENSE_STREAK_TIMES = ['18:00','20:00','21:30','22:30','23:30'] as const; export const DUE_JUMP = 10; export const DUE_JUMPS_PER_DAY = 2;` — xóa `DAILY_LIMIT`.
  - `export function goalPercent(progress: GoalProgress): { percent: number; left: number }` — trung bình tỉ lệ các mục tiêu có goal > 0, mỗi tỉ lệ chặn ở 1, làm tròn xuống thành số nguyên 0–100; không có mục tiêu nào > 0 → `{ percent: 100, left: 0 }`; `left` = tổng `max(0, goal − done)`.
  - `export const PRIORITY: readonly string[]` — tiền tố khóa theo thứ tự: `'streak_', 'goal_almost', 'reminder', 'challenge:', 'league_', 'golden', 'goal_half', 'dense_due:', 'dense_noon', 'dense_morning', 'friend:'`.
  - `decide()` giữ chữ ký cũ.

- [ ] **Step 1: Sửa fixture và viết test hỏng.** `person()` thêm `dense: false, goalProgress: { newWords: 0, reviews: 0, practice: 0, newGoal: 10, reviewGoal: 30, practiceGoal: 20 }, lastSentAt: null`. Thêm helper `at(time)` để đổi `time`. Các test (giờ là HCM, `NOW` = 20:00):
  - `normal mode › sends only the daily reminder and the 22:30 streak warning`: `dense:false`, `time:'22:40'`, `sent:[]`, có thách đấu và league result → `keys` chỉ chứa `['streak_2230']`. `time:'19:05'` → `['reminder']`.
  - `normal mode › never more than two a day`: `sent:['reminder','streak_2230']` → `[]`.
  - `one per run › picks the highest priority`: `dense:true`, `time:'20:05'`, `goalProgress` 85% → `keys` là `['streak_2000']` (streak trước goal_almost).
  - `gap › waits 45 minutes after the last send`: `dense:true`, `lastSentAt` = NOW − 44 phút → `[]`; NOW − 45 phút → 1 key.
  - `dense limit › stops at fifteen`: `sent` có 15 khóa → `[]`.
  - `late timer › sends only the latest streak milestone and remembers the rest`: `dense:true`, `time:'21:40'`, `sent:[]` → sends `['streak_2130']`; `decision.state` có `{ key: 'streak_passed', value: '2026-10-29:2130' }`. Lần sau với `state.streak_passed = '2026-10-29:2130'`, `time:'21:50'`, `lastSentAt` cũ → không gửi lại `streak_1800`/`streak_2000`.
  - `goals › goal_almost from 80%, goal_half under 50% after 15:00, nothing once met`: tiến độ 24/30 reviews, 10/10, 20/20 → percent 93 → `goal_almost` có body chứa `'6'`; tiến độ 0 lúc 15:10 → `goal_half`, lúc 14:50 → không; `metToday:true` → không có `streak_*`, `goal_*`, `dense_noon`.
  - `goalPercent › all goals zero`: `{ percent: 100, left: 0 }`; `{ reviews: 15, reviewGoal: 30, others 0 }` → `{ percent: 50, left: 15 }`.
  - `dense_due › first run of the day only sets the baseline; +10 sends; at most two a day; drops follow the count down`: `state` rỗng, `due:40` → không gửi, state `due = '2026-10-29:40'`; `state.due='2026-10-29:40'`, `due:50` → gửi `dense_due:1`, state cập nhật `…:50`; `sent` có `dense_due:1`,`dense_due:2` → không gửi `dense_due:3`; `due:30` với mốc 40 → state hạ xuống `…:30`, không gửi.
  - `dense_morning › first allowed run after quiet hours, when words are due`: `time:'07:05'`, `due:5` → `dense_morning`; `due:0` → không.
  - `switches still gate`: `dense:true`, `kinds.streak:false` → không có `streak_*`; `kinds.reminder:false` → không có `goal_*`, `dense_*`.
  - `golden › dropped, not delayed, when the gap blocks it`: golden đang trong 20 phút trước, `lastSentAt` NOW − 10 phút → không gửi và không ghi state cho golden.
  - Sửa test `sends at most six a day` thành hai test giới hạn ở trên.
- [ ] **Step 2: Chạy** — `npx vitest run tests/shared/notifications.test.ts` → FAIL.
- [ ] **Step 3: Cài đặt.** Cấu trúc: thu thập `wanted` như hiện tại (thêm các luật dày đặc theo bảng trong spec, câu chữ tự chọn), lọc theo chế độ (normal chỉ giữ `reminder` và `streak_2230`), lọc giờ yên lặng, khoảng cách `MIN_GAP_MINUTES` (so `now` với `lastSentAt`), trần/ngày theo chế độ, sắp theo `PRIORITY` rồi lấy **1**. Mốc chuỗi: chỉ đưa vào `wanted` mốc muộn nhất đã tới mà chưa gửi và lớn hơn `streak_passed` của hôm nay; khi gửi một mốc, ghi `streak_passed = <day>:<HHMM>`. Bỏ cơ chế `once` cho golden (không ghi state khi không gửi). `dense_due:{n}` với `n` = số lần đã gửi hôm nay + 1.
- [ ] **Step 4: Chạy** — `npx vitest run tests/shared` → PASS; `npm run typecheck` → chỉ còn lỗi ở `server/` (Task 3 sửa).
- [ ] **Step 5: Commit** — `git commit -am "Pick one reminder per run: dense mode, 45-minute gap, daily caps"`

---

### Task 3: Server đọc dữ liệu mới, cờ v23

**Files:**
- Modify: `server/notification-service.ts` (`candidateRowSchema`, `candidateFrom`, `NotificationServiceOptions`, `view`, `save`)
- Modify: `server/supabase/supabase-repository.ts:114` (thêm `denseNotifications: schemaVersion >= 23`)
- Modify: `server/supabase/supabase-database.ts` (`notificationSettingsRowSchema`, `notificationSettingsFromRow`, `notificationSettingsToRow`, `LATEST_SCHEMA_VERSION`/`RECOMMENDED_SCHEMA_VERSION` = 23; select cột `dense` chỉ khi v23)
- Modify: `server/supabase/supabase-accounts.ts:311`, `server/bootstrap.ts:200`
- Modify: `shared/api.ts:1339` (`notificationSettingsSchema` thêm `dense: z.boolean()`; `notificationsResponseSchema` thêm `dense: z.boolean()` = có hỗ trợ không)
- Test: `tests/server/notifications-api.test.ts`, `tests/database/notifications.test.ts`

**Interfaces:**
- Consumes: Task 1 (cột SQL), Task 2 (`Candidate`, `GoalProgress`).
- Produces: `NotificationServiceOptions.denseAvailable: boolean`; `NotificationsResponse` có `dense: boolean` (server hỗ trợ chế độ dày đặc) và `settings.dense: boolean`; `notificationSettingsToRow(settings, { dense: boolean })` chỉ thêm khóa `dense` khi tham số thứ hai là `true`.

- [ ] **Step 1: Test hỏng.**
  - `notifications-api.test.ts`: `it('saves dense mode and reports it')` — PATCH `{ dense: true }` → GET trả `settings.dense === true`, `dense === true`. `it('hides dense mode on a v22 database')` — service với `denseAvailable:false`: GET trả `dense === false`, `settings.dense === false`; PATCH `{ dense: true }` → không lỗi, store không nhận khóa `dense`.
  - `notifications.test.ts`: test `runReminders` hiện có chạy được với hàng có 3 cột mới (`candidateRowSchema.parse` thành công, `candidateFrom` ra `goalProgress` camelCase, `lastSentAt` là chuỗi ISO hoặc null).
- [ ] **Step 2: Chạy** — `npx vitest run tests/server/notifications-api.test.ts tests/database/notifications.test.ts` → FAIL.
- [ ] **Step 3: Cài đặt** theo Interfaces. Mặc định `DEFAULTS.dense = false`. Xóa các `console.log` debug thêm ở commit d46690b trong `runReminders` và thay bằng một dòng tóm tắt `[Reminders] people=… sent=… gone=… failed=…`.
- [ ] **Step 4: Chạy** — `npm run typecheck && npx vitest run` → PASS toàn bộ.
- [ ] **Step 5: Commit** — `git commit -am "Serve dense reminder settings from schema v23"`

---

### Task 4: Công tắc trong Cài đặt

**Files:**
- Modify: `src/components/Reminders.tsx` (khối `<fieldset>` quanh dòng 217)
- Test: `tests/client/game-ui.test.tsx` (hoặc file test client đang phủ `Reminders`; tìm bằng `grep -l "Reminders" tests/client`)

**Interfaces:**
- Consumes: Task 3 (`NotificationsResponse.dense`, `settings.dense`).

- [ ] **Step 1: Test hỏng.** `it('turns dense reminders on and dims the league and friends switches when off')`: render với `dense:true` (hỗ trợ), `settings.dense:false` → có checkbox tên "Nhắc học dày đặc" chưa chọn; checkbox "Hạng đấu"/"Bạn bè" có `aria-describedby` trỏ tới dòng "Chỉ dùng khi bật Nhắc học dày đặc". Bấm → gọi save với `{ dense: true }`, checkbox chuyển sang chọn ngay (trước khi request xong). Request lỗi → trở về chưa chọn và có toast. `dense:false` (không hỗ trợ) → không có công tắc.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.** Công tắc nằm đầu `<fieldset>`, giữ đúng kiểu checkbox hiện có (`size-4 accent-[var(--color-accent)]`). Chữ:
  - vi: "Nhắc học dày đặc" / "Tối đa 15 thông báo/ngày, cách nhau ít nhất 45 phút: mục tiêu, chuỗi, từ cần ôn, hạng đấu, bạn bè. Tắt: tối đa 2 thông báo/ngày."
  - en: "Frequent reminders" / "Up to 15 a day, at least 45 minutes apart: goals, streak, words due, league, friends. Off: at most 2 a day."
  - Lưu lạc quan: cập nhật state trước, gọi save, lỗi thì trả lại và `toasts` báo lỗi.
- [ ] **Step 4: Chạy test** → PASS. Rồi kiểm tra thật: `npm run dev:mock`, mở `/settings` trong trình duyệt của app, **bấm thật** công tắc, tải lại trang, thấy trạng thái giữ nguyên; chụp màn hình.
- [ ] **Step 5: Commit** — `git commit -am "Add the frequent reminders switch to settings"`

---

### Task 5: Bộ hẹn giờ pg_cron, bỏ lịch GitHub

**Files:**
- Create: `supabase/setup/notify-timer.sql`
- Modify: `.github/workflows/reminders.yml` (xóa khối `schedule:`, sửa comment đầu file: "Chạy tay. Bộ hẹn giờ thật nằm trong Supabase: supabase/setup/notify-timer.sql")
- Modify: `README.md:251` (dòng `CRON_TOKEN`: nhắc tới Vault và file setup)

- [ ] **Step 1: Viết `notify-timer.sql`.** Đầu file là comment hướng dẫn: bật `pg_cron`, `pg_net` (Database → Extensions); thêm 3 secret trong Vault tên `notify_app_url`, `notify_cron_token`, `notify_vercel_bypass`; chạy file một lần; kiểm tra bằng `select * from cron.job_run_details order by start_time desc limit 5;`. Thân file, chạy lại được:
  - `select cron.unschedule(jobid) from cron.job where jobname in ('notify-every-5-min', 'notify-cleanup');`
  - `select cron.schedule('notify-every-5-min', '*/5 * * * *', $$ select net.http_post(url := (select decrypted_secret from vault.decrypted_secrets where name = 'notify_app_url') || '/api/cron/notify', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'notify_cron_token'), 'x-vercel-protection-bypass', (select decrypted_secret from vault.decrypted_secrets where name = 'notify_vercel_bypass'), 'Accept', 'application/json'), timeout_milliseconds := 60000); $$);`
  - `select cron.schedule('notify-cleanup', '17 3 * * *', $$ delete from net._http_response where created < now() - interval '1 day'; delete from cron.job_run_details where end_time < now() - interval '7 days'; $$);`
  - Không chứa bất kỳ giá trị bí mật nào.
- [ ] **Step 2: Kiểm tra** — `grep -c "schedule:" .github/workflows/reminders.yml` → `0`; `grep -n "workflow_dispatch" .github/workflows/reminders.yml` → có.
- [ ] **Step 3: Commit** — `git add supabase/setup/notify-timer.sql .github/workflows/reminders.yml README.md && git commit -m "Move the reminder timer into Supabase pg_cron"`

---

## Việc chủ dự án làm sau khi merge

1. Chạy `supabase/migrations/20261209090000_dense_notifications.sql` trong SQL Editor.
2. Bật `pg_cron`, `pg_net`; thêm 3 secret Vault; chạy `supabase/setup/notify-timer.sql`.
3. Bật "Nhắc học dày đặc" trong Cài đặt trên điện thoại và theo dõi một ngày.
