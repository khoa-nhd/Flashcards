# Cảm giác nhanh — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Web luôn có nội dung trên màn hình và phản hồi ngay khi chạm: khung xương thay spinner, mở trang bằng dữ liệu lần trước rồi làm mới ngầm, cập nhật lạc quan, tải trước khi chạm, hành động khi nhấn xuống, danh sách dài chỉ vẽ phần đang thấy, font không nhảy chữ.

**Architecture:** Mọi trang đọc dữ liệu qua `useRemote` (`src/hooks/useRemote.ts`, 22 chỗ dùng) và API được bọc bởi `withCachedReads` (`src/lib/offline/cached-api.ts`), lớp này đã lưu bản sao mỗi lần đọc nhưng chỉ dùng khi mất mạng. Plan thêm một lối "xem bản sao" (`peek`) để `useRemote` hiện bản sao ngay rồi thay bằng bản mới. Các phần còn lại là thành phần nhỏ dùng chung: `Skeleton`, `pressProps`, `prefetchRoute`, và React 19 `useOptimistic`.

**Tech Stack:** React 19 (`useOptimistic`, `useDeferredValue`), `@tanstack/react-virtual` (mới), Vite, `@fontsource`, Vitest + Testing Library.

**Spec:** Không có bản thiết kế riêng: danh sách kỹ thuật chủ dự án dán ngày 2026-12-09 là yêu cầu; quyết định ở mục dưới. Phần máy chủ (region, gộp truy vấn) nằm ở `docs/performance-optimization-roadmap.md`; region đã có trong plan PvP Task 1.

## Quyết định (của Claude, chủ dự án sửa được)

1. **Ảnh (blur placeholder, định dạng hiện đại, đúng kích thước): bỏ qua.** App không có thẻ `<img>` nào; biểu tượng là SVG và emoji. Ghi lại để không ai đi tìm.
2. Spinner **chỉ còn** trong nút đang bận (cỡ chữ). Mọi trạng thái "đang tải trang/khối" dùng khung xương có hình gần đúng nội dung.
3. Bản sao cũ được hiện ngay nếu không quá **24 giờ**; dữ liệu theo ngày (`dayScoped` trong `cached-api.ts`) chỉ hiện nếu cùng ngày. Khi đang hiện bản sao, có một vạch mảnh chạy ở đầu khối, không chặn thao tác.
4. Hành động khi nhấn xuống (`pointerdown`) **chỉ** cho nút trả lời/chấm điểm trong ôn tập, luyện tập, PvP — những chỗ không cuộn. Nút thường vẫn dùng `click` (nhấn xuống trên vùng cuộn sẽ bấm nhầm khi người dùng định vuốt).
5. Cập nhật lạc quan cho: theo dõi/bỏ theo dõi bạn bè, trang bị pet/theme, thêm/bỏ từ khỏi bộ sưu tập, nhận thưởng. Lỗi thì trả lại và báo toast.
6. Tải trước khi rê chuột (`pointerenter`) hoặc chạm (`touchstart`) vào `Link`: tải mã trang (lazy chunk) và đọc trước dữ liệu chính của trang đó vào bộ đệm.
7. Ô tìm kiếm Kho từ lọc trên máy: dùng `useDeferredValue` (gõ không giật) thay vì debounce. Tìm người chơi (`FriendsPage`) đã debounce 250 ms: thêm hủy request cũ bằng `AbortSignal`.

## Global Constraints

- Không thêm thư viện nào ngoài `@tanstack/react-virtual`.
- Tôn trọng `prefers-reduced-motion` (hook `useReducedMotion` có sẵn): khung xương không nhấp nháy khi người dùng tắt chuyển động.
- Khung xương có `aria-busy="true"` trên vùng chứa và `aria-hidden="true"` trên các khối giả; trình đọc màn hình nghe "Đang tải".
- Không chạy `npm run dev`; dùng `npm run dev:mock`. Kiểm tra giao diện bằng **bấm thật** trong trình duyệt của app.
- Commit kết thúc bằng `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Bản sao của tài khoản khác** (đăng xuất, đăng nhập tài khoản khác trên cùng máy) → không bao giờ hiện: khóa có `accountId`. Test ở Task 2.
2. **Bản mới về trước bản sao** (IndexedDB chậm) → bản sao không được ghi đè bản mới. Test ở Task 2.
3. **Cập nhật lạc quan thất bại khi mất mạng** → giao diện quay lại đúng trạng thái trước và có toast. Test ở Task 5.
4. **Danh sách ảo khi lọc còn 0 từ** → hiện trạng thái rỗng như cũ, không còn khoảng trống cao. Test ở Task 6.
5. **Nhấn xuống rồi kéo ra ngoài nút** trên nút trả lời → vẫn tính là đã chọn (đúng ý: nhấn là chọn); bàn phím Enter/Space vẫn chọn đúng một lần. Test ở Task 4.

---

## Bảng model dự kiến (chờ chủ dự án duyệt)

| Task | Nội dung | Model | Lý do |
|---|---|---|---|
| 1 | `Skeleton` + thay spinner tải trang | sonnet | Nhiều file |
| 2 | Hiện bản sao trước, làm mới ngầm | sonnet | Thứ tự bất đồng bộ dễ sai |
| 3 | Tải trước khi rê/chạm | sonnet | Router + App |
| 4 | Hành động khi nhấn xuống | sonnet | 3 màn hình |
| 5 | Cập nhật lạc quan | sonnet | 4 chỗ |
| 6 | Danh sách ảo + tìm kiếm không giật | sonnet | Trang lớn 858 dòng |
| 7 | Font không nhảy chữ | haiku | CSS + index.html, giá trị có sẵn |
| Cuối | Review toàn nhánh | opus | Review cuối |

---

### Task 1: Khung xương thay spinner

**Files:**
- Create: `src/components/Skeleton.tsx`
- Modify: `src/App.tsx:312-320` (fallback của `Suspense`), và mọi trang có `status === 'loading'` trả `<Spinner …/>` (liệt kê bằng `grep -rn "<Spinner" src/pages src/components`; giữ Spinner nằm **trong nút**)
- Test: `tests/client/skeleton.test.tsx`

**Interfaces:**
- Produces:
  - `export function Skeleton({ className }: { className?: string }): JSX.Element` — khối `rounded bg-line/60 animate-pulse motion-reduce:animate-none`, `aria-hidden`.
  - `export function SkeletonPage({ kind, label }: { kind: 'list' | 'cards' | 'stats' | 'detail'; label: string }): JSX.Element` — vùng `role="status" aria-busy="true" aria-label={label}` với bố cục giả theo `kind` (list: tiêu đề + 8 dòng; cards: lưới 6 thẻ; stats: 4 ô số + 1 biểu đồ; detail: tiêu đề + 3 đoạn).

- [ ] **Step 1: Test hỏng.** `it('announces loading once and hides the shapes')`: render `<SkeletonPage kind="list" label="Đang tải" />` → `getByRole('status', { name: 'Đang tải' })` có `aria-busy="true"`; mọi `Skeleton` con có `aria-hidden="true"`. `it('does not pulse with reduced motion')`: lớp `motion-reduce:animate-none` có mặt.
- [ ] **Step 2: Chạy** `npx vitest run tests/client/skeleton.test.tsx` → FAIL.
- [ ] **Step 3: Cài đặt** và thay từng chỗ tải trang bằng `SkeletonPage` có `kind` gần với nội dung thật (Bank → list, Dashboard/Insights → stats, Collection/Shop/Chests → cards, WordDetail → detail). Sửa các test client đang tìm spinner (`grep -rln "Spinner\|status\b" tests/client`) cho khớp.
- [ ] **Step 4: Chạy** `npx vitest run && npm run typecheck && npm run lint` → PASS; `grep -rn "<Spinner" src/pages` chỉ còn các chỗ trong nút.
- [ ] **Step 5: Commit** — `git commit -am "Show the shape of each page while it loads"`

---

### Task 2: Hiện bản sao trước, làm mới ngầm

**Files:**
- Modify: `src/lib/offline/cached-api.ts` (thêm `peek`)
- Modify: `src/lib/api-client.ts` (interface `AppApi` thêm `peek?`)
- Modify: `src/hooks/useRemote.ts`
- Modify: các trang dùng `useRemote` cho dữ liệu chính (Dashboard, Bank, Insights, League, Friends, Achievements, Collection, Shop, Chests, Profile)
- Test: `tests/client/cached-reads.test.ts`, `tests/client/use-remote.test.tsx` (mới)

**Interfaces:**
- Produces:
  - `AppApi.peek?<T>(method: string, args?: unknown[]): Promise<T | null>` — trả bản sao của đúng tài khoản, ≤ 24 giờ (hoặc cùng ngày nếu `dayScoped`), không gọi mạng; `null` nếu không có.
  - `useRemote<T>(load, fallbackMessage, options?: { peek?: () => Promise<T | null> })` → thêm trường `refreshing: boolean` vào kết quả. Khi có bản sao: `status: 'ready'`, `data` = bản sao, `refreshing: true` cho đến khi `load()` xong.
  - Thanh mảnh: `export function RefreshBar({ active }: { active: boolean })` trong `src/components/Skeleton.tsx`.

- [ ] **Step 1: Test hỏng.**
  - `cached-reads.test.ts › peek gives this account’s copy without the network`: đọc `fetchAnalytics` một lần, rồi `peek('fetchAnalytics')` → bằng giá trị cũ, `fetchAnalytics` mock chỉ được gọi 1 lần. Tài khoản khác → `null`. Bản sao 25 giờ → `null`. Bản sao ngày hôm qua của hàm `dayScoped` → `null`.
  - `use-remote.test.tsx › shows the copy, then the fresh answer`: `peek` resolve ngay với `'old'`, `load` resolve sau 50 ms với `'new'` → lần render đầu sau peek: `data === 'old'`, `refreshing === true`; sau đó `data === 'new'`, `refreshing === false`.
  - `› a late copy never replaces a fresh answer`: `load` resolve trước, `peek` resolve sau → `data === 'new'`.
  - `› a failed refresh keeps the copy on screen`: `load` reject → `status: 'ready'`, `data === 'old'`, `refreshing === false`.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.** `peek` dùng lại `recall()` hiện có. Trong các trang: `useRemote(api.fetchX, msg, { peek: () => api.peek?.('fetchX') ?? Promise.resolve(null) })` và đặt `<RefreshBar active={remote.refreshing} />` đầu trang.
- [ ] **Step 4: Chạy** `npx vitest run && npm run typecheck` → PASS. Bấm thật trong `npm run dev:mock`: mở Dashboard, sang trang khác, quay lại → số liệu hiện ngay, không khung xương.
- [ ] **Step 5: Commit** — `git commit -am "Open pages on what was there last time, then refresh"`

---

### Task 3: Tải trước khi rê chuột hoặc chạm

**Files:**
- Create: `src/lib/prefetch.ts`
- Modify: `src/App.tsx` (đưa các `import()` của trang vào một bảng dùng chung), `src/components/Link.tsx`, `src/components/AppShell.tsx` (thanh điều hướng dùng `Link`?: kiểm tra; nếu dùng `<a>`/`<button>` riêng thì gắn cùng handler)
- Test: `tests/client/prefetch.test.ts`

**Interfaces:**
- Produces:
  - `export const PAGE_MODULES: Record<RouteKey, () => Promise<unknown>>` (trong `src/lib/prefetch.ts`, `App.tsx` dùng lại cho `lazy`).
  - `export function registerPageData(route: RouteKey, warm: () => Promise<unknown>): void` — `App` đăng ký sau khi có `api` (ví dụ `dashboard → api.fetchAnalytics`).
  - `export function prefetchRoute(href: string): void` — `matchRoute(pathname)`, gọi module và `warm` **mỗi route tối đa 1 lần mỗi 30 giây**, nuốt lỗi.
  - `Link` thêm `onPointerEnter` và `onTouchStart` gọi `prefetchRoute(to)`.

- [ ] **Step 1: Test hỏng.** `it('loads the page code and its data once on hover')`: hai lần `prefetchRoute('/bank')` trong 30 giây → module mock và `warm` mỗi cái gọi 1 lần; sau 30 giây (fake timers) → gọi lại. `it('ignores unknown paths')`: `prefetchRoute('/khong-co')` không ném lỗi, không gọi gì. `it('Link prefetches on touch start')`: `fireEvent.touchStart` trên `Link to="/bank"` → module `/bank` được gọi.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.**
- [ ] **Step 4: Chạy** `npx vitest run && npm run typecheck && npm run build` → PASS (bundle vẫn tách trang).
- [ ] **Step 5: Commit** — `git commit -am "Start loading the next page on hover or touch"`

---

### Task 4: Hành động khi nhấn xuống

**Files:**
- Create: `src/lib/press.ts`
- Modify: `src/components/ReviewControls.tsx` (nút chấm điểm), `src/components/PracticeCards.tsx` (đáp án), `src/pages/PvpPage.tsx` (đáp án — thay xử lý riêng từ plan PvP Task 4 bằng helper này)
- Test: `tests/client/press.test.tsx`

**Interfaces:**
- Produces: `export function pressProps(action: () => void): { onPointerDown(e: PointerEvent): void; onClick(e: MouseEvent): void }` — `pointerdown` với `e.button === 0` và `pointerType` bất kỳ thì chạy `action` và đánh dấu đã chạy; `click` ngay sau đó (cùng lượt nhấn) bị bỏ; `click` không có `pointerdown` trước (bàn phím Enter/Space, `detail === 0`) thì chạy `action`.

- [ ] **Step 1: Test hỏng.** `it('acts on press, not again on the click that follows')`: `pointerDown` rồi `click` → `action` gọi 1 lần, và gọi **trước** `click`. `it('still works from the keyboard')`: `click` với `detail: 0` → 1 lần. `it('ignores the right button')`: `pointerDown` `button: 2` → 0 lần. `it('two presses are two actions')`: hai cặp pointerDown/click → 2 lần.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt** và gắn vào ba màn hình. Các màn hình đó đã chặn gửi đôi (cờ `sending`/trạng thái máy) — giữ nguyên.
- [ ] **Step 4: Chạy** `npx vitest run` → PASS (sửa các test client đang `click` vào nút chấm điểm nếu cần: `user.click` vẫn phát `pointerdown` nên phần lớn không đổi). Bấm thật trong `npm run dev:mock`: ôn một thẻ, luyện tập một câu.
- [ ] **Step 5: Commit** — `git commit -am "Answer on press in review, practice and duels"`

---

### Task 5: Cập nhật lạc quan

**Files:**
- Modify: `src/pages/FriendsPage.tsx` (`friendAction` follow/unfollow), `src/pages/CollectionPage.tsx` (`equip`), nơi gọi `setMembership` (`grep -rn "setMembership" src`), `src/pages/AchievementsPage.tsx:171` (`claimGameRewards`)
- Test: các file test client đang phủ những trang này (`grep -rln "FriendsPage\|CollectionPage\|AchievementsPage\|setMembership" tests/client`)

**Interfaces:**
- Dùng React 19 `useOptimistic` + `startTransition`; không thêm helper chung trừ khi ba chỗ trở lên trùng y hệt.

- [ ] **Step 1: Test hỏng** (mỗi chỗ một test, API mock là promise treo do test điều khiển):
  - `follows at once and rolls back on failure`: bấm "Theo dõi" → nút thành "Đang theo dõi" trước khi API resolve; reject → nút trở lại "Theo dõi" và có toast.
  - `equips at once`: chọn pet → pet hiện là đang dùng ngay; reject → quay lại pet cũ.
  - `adds to a collection at once`: tick bộ sưu tập → được tick ngay; reject → bỏ tick.
  - `claims at once`: bấm nhận → phần thưởng biến khỏi danh sách và số XP tăng ngay; reject → trở lại.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.**
- [ ] **Step 4: Chạy** `npx vitest run` → PASS; bấm thật cả bốn trong `npm run dev:mock`.
- [ ] **Step 5: Commit** — `git commit -am "Show follows, equips, collections and claims before the server answers"`

---

### Task 6: Kho từ chỉ vẽ phần đang thấy, tìm kiếm không giật

**Files:**
- Modify: `package.json` (`@tanstack/react-virtual`)
- Modify: `src/pages/BankPage.tsx` (bảng desktop ~dòng 153, thẻ mobile ~dòng 286, `useMemo` lọc ~dòng 386)
- Modify: `src/pages/FriendsPage.tsx:134-150` (hủy request cũ)
- Modify: `src/lib/api-client.ts:695` (`searchPlayers(query, signal?)`)
- Test: `tests/client/vocabulary-pages.test.tsx`, test client của Friends

**Interfaces:**
- Produces: `searchPlayers(query: string, signal?: AbortSignal)`.

- [ ] **Step 1: Test hỏng.**
  - `renders only the rows in view for a long list`: 2 000 từ, khung cao 600 px (mock `getBoundingClientRect`/`ResizeObserver` theo hướng dẫn của `@tanstack/react-virtual` cho jsdom) → số dòng trong DOM < 60; cuộn xuống cuối → dòng cuối có mặt.
  - `keeps the empty state when nothing matches`: lọc còn 0 → thấy câu trạng thái rỗng hiện có, chiều cao vùng danh sách không còn kích thước của 2 000 dòng.
  - `select all still selects every filtered word`: chọn tất cả với 2 000 từ → hành động hàng loạt nhận đủ 2 000 id (không chỉ các dòng đang vẽ).
  - Friends: `cancels the older search`: gõ "an" rồi "anh" → request "an" nhận `signal.aborted === true`; kết quả "an" về muộn không hiện.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.** Bộ lọc nhận `useDeferredValue(query.search)`; ô nhập vẫn hiển thị giá trị gõ tức thì. Ước lượng chiều cao dòng: đo bằng `measureElement`.
- [ ] **Step 4: Chạy** `npx vitest run && npm run typecheck` → PASS; bấm thật trong `npm run dev:mock` (dữ liệu mẫu đủ dài? nếu không, tạm nhân dữ liệu mẫu trong trình duyệt, không commit).
- [ ] **Step 5: Commit** — `git commit -am "Draw only the visible words in the bank; cancel stale player searches"`

---

### Task 7: Font không nhảy chữ

**Files:**
- Modify: `index.html` (`<link rel="preload" as="font" type="font/woff2" crossorigin>` cho Public Sans 400 latin và vietnamese — đường dẫn lấy từ `dist/assets` sau `npm run build`, nên dùng plugin Vite nhỏ trong `vite.config.ts` để chèn đúng tên có hash)
- Modify: `src/index.css:109` (thêm `@font-face` dự phòng và đặt nó ngay sau `'Public Sans'` trong `--font-sans`)

- [ ] **Step 1: Thêm font dự phòng khớp cỡ.**

```css
@font-face {
  font-family: 'Public Sans Fallback';
  src: local('Arial');
  size-adjust: 103%;
  ascent-override: 92%;
  descent-override: 22%;
  line-gap-override: 0%;
}
```
Giá trị trên là điểm khởi đầu; tinh chỉnh bằng cách so ảnh chụp một đoạn văn với font thật và font dự phòng (chặn file woff2 trong DevTools) cho tới khi các dòng không đổi vị trí.
- [ ] **Step 2: Preload.** Plugin Vite `transformIndexHtml` tìm các asset `public-sans-latin-400-normal*.woff2` và `public-sans-vietnamese-400-normal*.woff2` trong bundle và chèn thẻ preload.
- [ ] **Step 3: Kiểm tra.** `npm run build` → `grep -c 'rel="preload" as="font"' dist/index.html` → `2`. Trong trình duyệt (`npm run dev:mock` sau build/preview), đo CLS bằng `new PerformanceObserver(...)` qua công cụ JS: `layout-shift` tổng < 0.01 khi tải lại trang Dashboard.
- [ ] **Step 4: Commit** — `git commit -am "Preload the body font and match its fallback"`
