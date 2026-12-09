# PvP thời gian thực — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trong trận đấu, thấy máu đối thủ thay đổi gần như ngay lập tức (< 300 ms sau khi họ trả lời) và bấm đáp án thấy phản hồi ngay, thay cho độ trễ 1–3 giây hiện tại.

**Architecture:** Ba nguyên nhân chậm, ba cách sửa: (1) mỗi request đi Hồng Kông → Washington → Sydney: chuyển function về cạnh database; (2) `answer()` chờ ghi "practice" (chuỗi 17–26 truy vấn) trước khi trả lời: đẩy việc này ra sau khi trả lời; (3) trang hỏi máy chủ mỗi giây: thay bằng Supabase Realtime (Postgres Changes trên `pvp_matches`, đã có RLS cho người chơi), heartbeat còn 3 giây cho trận với người, giữ 1 giây cho trận với rival (rival chỉ ra đòn khi có heartbeat).

**Tech Stack:** Supabase Realtime (`@supabase/supabase-js` đã có), `@vercel/functions` (`waitUntil`), React 19, Vitest.

**Spec:** Không có bản thiết kế riêng; các quyết định nằm ở mục "Quyết định" dưới đây (chủ dự án giao quyền chọn cách làm, 2026-12-09). Nền: `docs/performance-optimization-roadmap.md` §1, §3.

## Quyết định (của Claude, chủ dự án sửa được)

1. **Không** chuyển phần chấm điểm vào SQL hay vào trình duyệt: đáp án được niêm phong bằng khóa máy chủ, viết lại luật bằng plpgsql là quá lớn. Máy chủ vẫn là trọng tài.
2. Realtime dùng **Postgres Changes** (không dùng Broadcast): máy chủ không cần biết gì thêm, dữ liệu đẩy xuống đã qua RLS `pvp_matches_select`.
3. Bấm đáp án: tô đáp án đã chọn **ngay lúc nhấn xuống** (`pointerdown`), khóa các đáp án khác; đúng/sai hiện khi máy chủ trả về. Không đoán trước đúng/sai.
4. Chế độ mock (`npm run dev:mock`) không có Supabase: tự quay về hỏi mỗi giây như cũ.

## Global Constraints

- Schema version: **24**, file `supabase/migrations/20261210090000_pvp_realtime.sql` (giả định v23 của plan Thông báo đã có; nếu làm trước thì đổi thành 23 và báo lại).
- Heartbeat: `HUMAN_HEARTBEAT_MS = 3000` khi Realtime đã kết nối, `1000` khi chưa kết nối hoặc trận với rival. `PVP.goneMs = 15000` giữ nguyên.
- Không đổi luật trận (`shared/pvp.ts` `PVP`), không đổi API công khai `/api/pvp/*`.
- Không chạy `npm run dev` (dữ liệu thật). Không tự đổi region trên Vercel/Supabase thật: chủ dự án xác nhận trước.
- Commit kết thúc bằng `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Realtime rớt giữa trận** (mạng điện thoại chuyển 4G/Wi-Fi) → heartbeat tự về 1 giây, trận vẫn chạy đúng. Test ở Task 4.
2. **Sự kiện Realtime đến sau phản hồi `answer()`** (bản cũ hơn) → không ghi đè trạng thái mới: chỉ nhận `version` lớn hơn. Test ở Task 3.
3. **Ghi practice lỗi sau khi đã trả lời** → trận không bị ảnh hưởng, log lỗi. Test ở Task 2.
4. **Nhấn hai đáp án rất nhanh** → chỉ gửi một. Test ở Task 4.
5. **Rời trang khi đang đăng ký Realtime** → hủy kênh, không rò kết nối. Test ở Task 4.

---

## Bảng model dự kiến (chờ chủ dự án duyệt)

| Task | Nội dung | Model | Lý do |
|---|---|---|---|
| 1 | Region function cạnh database | haiku | 1 file cấu hình, có lệnh kiểm tra |
| 2 | Ghi practice sau khi trả lời | sonnet | Server, có test |
| 3 | Migration Realtime + gộp trạng thái trực tiếp | sonnet | SQL + hàm thuần |
| 4 | Trang PvP dùng Realtime, bấm tức thì | sonnet | React, bấm thật |
| Cuối | Review toàn nhánh | opus | Concurrency |

---

### Task 1: Đưa function về cạnh database

**Files:**
- Modify: `vercel.json` (thêm `"regions": ["syd1"]` ở gốc)
- Modify: `docs/performance-optimization-roadmap.md` (ghi ngày làm và số đo trước/sau ở §2)

- [ ] **Step 1: Chủ dự án xác nhận region Supabase.** Dashboard → Project Settings → General → Region. Nếu **không phải** `ap-southeast-2` (Sydney), dừng và chọn region Vercel tương ứng (Singapore `ap-southeast-1` → `sin1`, Tokyo → `hnd1`...).
- [ ] **Step 2: Đo trước.** `for i in 1 2 3 4 5; do curl -s -o /dev/null -w "%{time_starttransfer}\n" -H "Authorization: Bearer <token>" https://<app>/api/pvp; done` — ghi trung vị. (Chủ dự án chạy với token của mình.)
- [ ] **Step 3: Sửa `vercel.json`.**
- [ ] **Step 4: Sau khi deploy, đo lại** cùng lệnh; header `x-vercel-id` phải chứa `::syd1` (hoặc region đã chọn). Kỳ vọng trung vị giảm ≥ 40%.
- [ ] **Step 5: Commit** — `git commit -am "Run the API function next to the database"`

---

### Task 2: Ghi practice sau khi trả lời

**Files:**
- Modify: `package.json` (thêm `@vercel/functions`)
- Modify: `server/pvp-service.ts` (`PvpServiceOptions`, `answer()` dòng ~489–506)
- Modify: `server/supabase/supabase-accounts.ts`, `server/bootstrap.ts` (truyền `defer`)
- Test: `tests/server/` file đang phủ PvP (`grep -l "pvpAnswer\|PvpService" tests/server`)

**Interfaces:**
- Produces: `PvpServiceOptions.defer?: (work: Promise<unknown>) => void` — mặc định `(work) => void work`; trên Vercel truyền `waitUntil` từ `@vercel/functions`.

- [ ] **Step 1: Test hỏng.** `it('answers before the practice record is saved')`: `recordPractice` trả một promise không bao giờ xong; `answer()` vẫn resolve với `last.correct` đúng; `defer` được gọi đúng 1 lần. `it('keeps the duel going when saving practice fails')`: `recordPractice` reject → `answer()` resolve bình thường, `console.error` được gọi với chuỗi chứa `'Saving a duel answer as practice failed'`.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.** Bọc khối `recordPractice` trong một async IIFE có `try/catch` như cũ, giao cho `this.options.defer(...)`, không `await`.
- [ ] **Step 4: Chạy** `npx vitest run tests/server && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** — `git commit -am "Save duel answers as practice after replying"`

---

### Task 3: Realtime cho `pvp_matches` + gộp trạng thái

**Files:**
- Create: `supabase/migrations/20261210090000_pvp_realtime.sql`
- Modify: `server/supabase/supabase-database.ts` (`LATEST_SCHEMA_VERSION`/`RECOMMENDED_SCHEMA_VERSION` = 24), `server/supabase/supabase-repository.ts` (`pvpRealtime: schemaVersion >= 24`), `shared/api.ts` (`pvpMatchSchema` thêm `live: z.boolean()` — máy chủ báo database có Realtime)
- Create: `shared/pvp-live.ts`
- Test: `tests/shared/pvp-live.test.ts`, `tests/database/schema.test.ts` (phiên bản 24)

**Interfaces:**
- Produces:
  - SQL: `app_schema_version()` = 24; `alter table public.pvp_matches replica identity full;` và thêm bảng vào publication `supabase_realtime` **trong khối `do $$` kiểm tra publication tồn tại** (pglite không có).
  - `export interface LiveRow { version: number; state: unknown; finished_at: string | null }`
  - `export function mergeLive(view: PvpMatch, version: number, row: LiveRow, side: 'a' | 'b'): { view: PvpMatch; version: number } | null` — trả `null` nếu `row.version <= version` hoặc `state` không đọc được; ngược lại cập nhật `them.hp`, `them`'s tiến độ, `me.hp`, `finished`, `endsAt` từ `state` (side của mình là `side`, đối thủ là bên kia). Không đụng `question`, `last`, `reward`, `words` (những thứ chỉ máy chủ render).
  - `PvpMatch` cần thêm `side: 'a' | 'b'` và `version: number` để client gộp được: thêm vào `pvpMatchSchema` và `render()`.

- [ ] **Step 1: Test hỏng** (`tests/shared/pvp-live.test.ts`):
  - `it('takes the opponent’s health from a newer row')`: view `them.hp=100`, version 3; row version 4, state `b.hp=85`, side `'a'` → `view.them.hp === 85`, `version === 4`.
  - `it('ignores an older or equal row')`: row version 3 → `null`.
  - `it('ignores a row it cannot read')`: `state: { nonsense: true }` → `null`.
  - `it('marks the match finished, leaving the result to the server')`: state `finished:true` → `view.finished === true`, `view.result` giữ nguyên.
  - Database: `it('is at version 24')` trong `schema.test.ts`.
- [ ] **Step 2: Chạy** `npx vitest run tests/shared/pvp-live.test.ts tests/database/schema.test.ts` → FAIL.
- [ ] **Step 3: Cài đặt** migration, `mergeLive` (đọc `state` bằng một zod schema tối thiểu của `MatchState`: `a/b.{hp, at}`, `finished`, `endsAt`), thêm `side`/`version`/`live` vào `render()`.
- [ ] **Step 4: Chạy** `npx vitest run && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** — `git commit -am "Stream duel changes over Supabase Realtime (schema v24)"`

---

### Task 4: Trang PvP dùng Realtime, bấm tức thì

**Files:**
- Modify: `src/lib/supabase-auth.ts` (interface `AuthClient` thêm `subscribeMatch`; bản mock/không-Supabase trả hàm hủy rỗng và gọi `onStatus('off')`)
- Modify: `src/pages/PvpPage.tsx` (`usePoll` của trận ~dòng 159, `choose` ~dòng 177, nút đáp án)
- Test: `tests/client/game-ui.test.tsx` (hoặc file client đang phủ PvP)

**Interfaces:**
- Consumes: Task 3 (`mergeLive`, `PvpMatch.side/version/live`).
- Produces: `AuthClient.subscribeMatch(id: string, onRow: (row: LiveRow) => void, onStatus: (status: 'live' | 'off') => void): () => void` — dùng `client.channel('pvp:' + id).on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'pvp_matches', filter: 'id=eq.' + id }, …).subscribe(status => …)`; hàm trả về gọi `client.removeChannel`.

- [ ] **Step 1: Test hỏng.**
  - `it('updates the opponent’s health from a live row without waiting for the heartbeat')`: giả `subscribeMatch` lưu `onRow`; gọi `onRow` với version mới, `b.hp=70` → thanh máu đối thủ `aria-valuenow="70"` ngay.
  - `it('slows the heartbeat to 3 s while live, back to 1 s when the channel drops')`: fake timers; `onStatus('live')` → trong 2,9 s không gọi `api.pvpMatch`; `onStatus('off')` → gọi lại mỗi 1 s. Trận `mode:'rival'` → luôn 1 s.
  - `it('marks the chosen option on press and sends only one answer')`: `pointerdown` vào đáp án 2 → nút có `aria-pressed="true"` trước khi `api.pvpAnswer` resolve; `pointerdown` vào đáp án 3 ngay sau → `api.pvpAnswer` chỉ được gọi 1 lần.
  - `it('closes the channel on leaving')`: unmount → hàm hủy được gọi.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.** Giữ `version` hiện tại trong `useRef`; `adopt()` từ máy chủ luôn thắng nếu `version` ≥ bản đang giữ. Nút đáp án gọi `choose` trên `onPointerDown` (chuột trái/chạm), vẫn giữ `onClick` cho bàn phím (Enter/Space) với cờ tránh gửi đôi.
- [ ] **Step 4: Kiểm tra.** `npx vitest run && npm run typecheck && npm run lint` → PASS. Bấm thật trong `npm run dev:mock` (trận rival): nhấn đáp án thấy tô ngay; trận vẫn kết thúc bình thường. Realtime thật chỉ kiểm được sau khi chủ dự án chạy migration v24: hai trình duyệt, hai tài khoản, trận ranked — ghi lại độ trễ cảm nhận.
- [ ] **Step 5: Commit** — `git commit -am "Follow duels live and answer on press"`
