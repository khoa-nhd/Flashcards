# Giao diện theo phong cách Quizlet — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Khi làm phần nhìn (Task 3–5), dùng thêm skill `frontend-design`.

**Goal:** Đổi giao diện sang ngôn ngữ thiết kế của Quizlet (bản tối): nền xanh đêm sâu, thẻ nổi `#2e3856`, nút xanh `#4255ff`, chữ rõ, bo góc và khoảng cách theo token. Mọi thành phần có đủ trạng thái và đạt WCAG 2.2 AA.

**Architecture:** App đã chỉ có giao diện tối và đã đi qua token: màu nằm ở `:root` trong `src/index.css`, được Tailwind map thành `bg-surface`, `text-ink`...; class dùng chung nằm ở `src/components/ui.ts`. Vì vậy phần lớn thay đổi là **đổi giá trị token và class dùng chung**, rồi chỉnh các màn hình chính (khung app, trang chủ, thẻ ôn tập, kho từ). Không viết lại từng trang.

**Tech Stack:** Tailwind CSS 4 (`@theme inline`), React 19, `@fontsource/be-vietnam-pro` (mới), Vitest.

**Spec:** Không có bản thiết kế riêng: bộ token Quizlet chủ dự án dán ngày 2026-12-09 là nguồn; quyết định ở mục dưới. Task 1 viết lại bộ token đó thành tài liệu thiết kế của dự án theo đúng cấu trúc chủ dự án yêu cầu.

## Quyết định (của Claude, chủ dự án sửa được)

1. **Font:** Hurme No2 là font trả phí của Quizlet, không dùng được. Thay bằng **Be Vietnam Pro** (miễn phí, dáng hình học gần Hurme, thiết kế cho tiếng Việt). Bỏ Source Serif 4 trừ chỗ đang dùng cho từ vựng lớn trên thẻ (giữ để từ nổi bật; kiểm tra lại ở Task 4).
2. **Nền trang:** token gốc ghi `surface.base = #000000`, nhưng Quizlet thật dùng nền `#0a092d`; đen tuyệt đối làm thẻ `#2e3856` trông nổi gắt. Dùng `#0a092d` cho `--paper`, `#202040` (`surface.muted`) cho `--surface-back`, `#2e3856` (`surface.raised`) cho `--surface`, `#586380` (`surface.strong`) cho viền đậm.
3. **Màu nhấn:** `--accent: #4255ff` (nút chính, chữ trắng trên nền này đạt ≥ 4.5:1), `#7583ff` (`text.inverse` trong token) cho liên kết và chữ nhấn trên nền tối. Theme mua trong shop (`data-accent`) vẫn chỉ đổi màu nhấn như cũ.
4. **Khoảng cách:** không đổi thang spacing của Tailwind (bội số 4 px; token Quizlet 6/10 px chỉ dùng trong nút/ô nhập qua class dùng chung). Viết lại spacing toàn app là rủi ro lớn mà mắt khó thấy khác.
5. **Bo góc:** `radius.sm = 8px` cho nút, ô nhập; `16px` cho thẻ (Quizlet dùng 8–16); `radius.xl = 200px` cho viên thuốc (huy hiệu, thanh tiến độ). `radius.md = 24px` cho sheet/dialog.
6. **Chuyển động:** `--duration-instant: 100ms`, `--duration-fast: 120ms`, `--duration-normal: 300ms` — plan Animation dùng lại.

## Global Constraints

- Màu trong component **phải** đi qua token (`bg-surface`, `text-ink`, `bg-accent`...), không có hex trong `.tsx`. Kiểm tra: `grep -rnE "#[0-9a-fA-F]{3,8}\b" src --include=*.tsx` không có kết quả mới.
- Tương phản: chữ thường ≥ 4.5:1, chữ lớn và viền điều khiển ≥ 3:1 (Task 2 có test tự động).
- Mọi phần tử bấm được có `:focus-visible` rõ (viền 2 px `--accent-focus`, offset 2 px). Không `outline: none` mà không thay thế.
- Vùng chạm ≥ 44×44 px trên mobile cho nút điều hướng và nút trả lời.
- Không chạy `npm run dev`; dùng `npm run dev:mock`. Kiểm tra bằng **bấm thật** và chụp ảnh trước/sau từng màn hình.
- Commit kết thúc bằng `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Nếu plan Hiệu năng Task 7 (preload font) đã xong: cập nhật tên file preload sang Be Vietnam Pro và tính lại `size-adjust` của font dự phòng.

## Review Focus

1. **Theme mua trong shop** (`theme_dawn`, `theme_aurora`, `theme_ember`, `theme_lilac`) trên nền mới → chữ trên nút chính vẫn đạt 4.5:1. Test ở Task 2.
2. **Từ/nghĩa rất dài** (60+ ký tự, không dấu cách, tiếng Việt có dấu chồng) trên thẻ ôn tập và thẻ kho từ → xuống dòng, không tràn, không cắt dấu. Test ở Task 4 và Task 5.
3. **Chỉ dùng bàn phím** đi qua khung app → thứ tự Tab hợp lý, thấy rõ ô đang focus ở mọi nút. Test ở Task 3.
4. **Màn hình hẹp 320 px** → thanh dưới không vỡ chữ, không cuộn ngang. Test ở Task 3.
5. **Nút ở trạng thái đang tải/lỗi** → giữ nguyên kích thước (không nhảy bố cục), có `aria-busy`/`aria-invalid`. Test ở Task 2.

---

## Bảng model dự kiến (chờ chủ dự án duyệt)

| Task | Nội dung | Model | Lý do |
|---|---|---|---|
| 1 | Tài liệu thiết kế (DESIGN.md) | sonnet | Viết dài, cần hiểu code |
| 2 | Token màu/chữ/bo góc + font + test tương phản | sonnet | Ảnh hưởng toàn app |
| 3 | Khung app + điều hướng | sonnet | Bấm thật nhiều cỡ màn hình |
| 4 | Trang chủ + thẻ ôn tập | sonnet | Hai màn hình chính |
| 5 | Kho từ, cài đặt, các trang còn lại: rà soát | sonnet | Nhiều trang |
| Cuối | Review toàn nhánh + rà a11y | opus | Review cuối |

---

### Task 1: Tài liệu thiết kế của dự án

**Files:**
- Create: `docs/design-system.md`

- [ ] **Step 1: Viết tài liệu** theo đúng cấu trúc chủ dự án yêu cầu: (1) Bối cảnh và mục tiêu — một câu ý đồ thiết kế; (2) Token và nền tảng — bảng token ngữ nghĩa → giá trị (từ mục Quyết định) → class Tailwind; (3) Quy tắc từng thành phần: Button (primary/secondary/ghost/danger), Input, Checkbox/Switch, Card, Navigation item, Badge/Pill, Progress bar, Dialog/Sheet, Toast, Skeleton — mỗi cái có giải phẫu, biến thể, trạng thái **default / hover / focus-visible / active / disabled / loading / error**, hành vi bàn phím / chuột / chạm, xử lý nội dung dài, tràn, rỗng; (4) Tiêu chí truy cập kiểm được (đạt/không đạt); (5) Giọng văn với ví dụ vi/en ("Ôn 12 từ" thay vì "Bắt đầu"); (6) Điều cấm; (7) Danh sách QA. Quy tắc bắt buộc viết "phải", khuyến nghị viết "nên".
- [ ] **Step 2: Kiểm tra** — `grep -c "focus-visible" docs/design-system.md` ≥ 10; mỗi thành phần ở mục 3 có đủ 7 trạng thái (`grep -c "loading" …` ≥ 10).
- [ ] **Step 3: Commit** — `git add docs/design-system.md && git commit -m "Write the design system: tokens, components, states, checks"`

---

### Task 2: Token, font và test tương phản

**Files:**
- Modify: `src/index.css:11-45` (`:root`), `:107-133` (`@theme inline`: thêm `--radius-*`, `--font-sans`), dòng 85–95 (các theme shop nếu cần chỉnh độ sáng)
- Modify: `src/main.tsx:6-10` (thay `@fontsource/public-sans` bằng `@fontsource/be-vietnam-pro` 400/500/600/700, latin + vietnamese)
- Modify: `package.json`
- Modify: `src/components/ui.ts` (class dùng chung)
- Create: `tests/shared/contrast.test.ts`

**Interfaces:**
- Produces: biến CSS `--paper #0a092d`, `--surface #2e3856`, `--surface-back #202040`, `--ink #f6f7fb`, `--muted #d9dde8`, `--faint` (chọn sao cho ≥ 4.5:1 trên `--surface`), `--line rgb(88 99 128 / 0.5)`, `--line-strong #586380`, `--accent #4255ff`, `--accent-hover #5b6bff`, `--accent-text #7583ff`, `--accent-focus #7583ff`, `--on-accent #ffffff`; `good/bad/warn` giữ hue, chỉnh độ sáng nếu test tương phản hỏng. Tailwind: `rounded-control` (8px), `rounded-card` (16px), `rounded-sheet` (24px), `rounded-pill` (200px); `text-xs` 13.33px, `text-sm` 14px, `text-base` 16px/26px, `text-lg` 20px.
- `ui.ts` thêm: `BUTTON_LOADING` (giữ kích thước, `aria-busy`), `INPUT_ERROR` (viền `--bad`, `aria-invalid`), `FOCUS_RING` dùng chung.

- [ ] **Step 1: Test hỏng** (`tests/shared/contrast.test.ts`): đọc `src/index.css`, lấy giá trị `:root` và từng khối `data-accent`; hàm `contrast(a, b)` theo WCAG (luminance tương đối). Các cặp và ngưỡng: `ink/paper ≥ 7`, `ink/surface ≥ 4.5`, `muted/surface ≥ 4.5`, `faint/surface ≥ 4.5`, `on-accent/accent ≥ 4.5` (cả 4 theme shop), `accent-text/surface ≥ 4.5`, `line-strong/surface ≥ 3`, `good-ink/surface ≥ 4.5`, `bad-ink/surface ≥ 4.5`, `accent-focus/paper ≥ 3`. Màu có alpha được trộn với nền trước khi tính.
- [ ] **Step 2: Chạy** `npx vitest run tests/shared/contrast.test.ts` → FAIL (giá trị cũ chưa đạt vài cặp mới hoặc biến chưa có).
- [ ] **Step 3: Cài đặt** token, font, `ui.ts`. Viền focus toàn cục trong `index.css`: `:focus-visible { outline: 2px solid var(--accent-focus); outline-offset: 2px; }`.
- [ ] **Step 4: Chạy** `npx vitest run && npm run typecheck && npm run build` → PASS. Chụp ảnh Dashboard, Review, Bank, Settings trong `npm run dev:mock` (trước và sau) để chủ dự án so.
- [ ] **Step 5: Commit** — `git commit -am "Retune the palette, type and radii to the Quizlet-style tokens"`

---

### Task 3: Khung app và điều hướng

**Files:**
- Modify: `src/components/AppShell.tsx` (sidebar ~dòng 232, header mobile ~264, thanh dưới ~292, sheet "Thêm" ~129)
- Test: `tests/client/app-pages.test.tsx`

Kiểu Quizlet: sidebar trái nền `--paper`, mục đang chọn có nền `--surface-back` và vạch nhấn 4 px bên trái màu `--accent`; icon 20 px + nhãn 14px/600; thanh trên desktop có ô tìm kiếm dạng viên thuốc và nút "+ Tạo" (`BUTTON_PRIMARY`, mở trang Thêm từ). Mobile: thanh dưới 5 mục, mục đang chọn đổi màu icon sang `--accent-text` và nhãn đậm.

- [ ] **Step 1: Test hỏng.** `it('marks the current page for assistive tech')`: mục đang chọn có `aria-current="page"`, chỉ một mục. `it('keeps every nav target at least 44px tall on phones')`: các mục thanh dưới có class `min-h-11`. `it('reaches every nav item by Tab in visual order')`: `user.tab()` lần lượt qua sidebar theo đúng thứ tự mảng điều hướng. `it('opens create from the top bar')`: bấm "+ Tạo"/"+ Create" → điều hướng tới `/add`.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.**
- [ ] **Step 4: Chạy** test → PASS. Bấm thật ở 1280 px, 768 px, 375 px và 320 px (`resize_window`): không cuộn ngang, nhãn không vỡ; Tab qua hết điều hướng thấy viền focus. Chụp ảnh.
- [ ] **Step 5: Commit** — `git commit -am "Restyle the app frame and navigation"`

---

### Task 4: Trang chủ và thẻ ôn tập

**Files:**
- Modify: `src/pages/DashboardPage.tsx`, `src/components/Flashcard.tsx`, `src/components/ReviewScreen.tsx`, `src/components/ReviewControls.tsx`, `src/components/ReviewProgress.tsx`
- Test: `tests/client/review-ui.test.tsx`, `tests/client/study-experience.test.tsx`

Trang chủ kiểu "Your sets": khối "Tiếp tục học" lớn ở đầu (số từ cần ôn, nút chính "Ôn {n} từ"), rồi lưới thẻ bộ sưu tập (tên, số từ, tiến độ dạng viên thuốc), rồi mục tiêu/chuỗi. Thẻ ôn tập kiểu Quizlet: thẻ lớn giữa màn hình, nền `--surface`, bo `rounded-card`, chữ từ 32–40 px căn giữa, gợi ý "Nhấn để lật" mờ; thanh tiến độ mảnh trên đầu "{i} / {n}"; nút chấm điểm hàng ngang, cao 56 px, màu theo kết quả (`bad`/`warn`/`good`/`accent`).

- [ ] **Step 1: Test hỏng.**
  - `it('leads the home page with one clear next step')`: nút đầu tiên trong `main` có tên "Ôn 12 từ" (khi 12 từ đến hạn) và là `BUTTON_PRIMARY`; khi 0 từ: "Thêm từ mới".
  - `it('wraps a very long word without overflow')`: từ 80 ký tự không dấu cách → phần tử từ có class `break-words` (`overflow-wrap:anywhere`) và `hyphens-auto`.
  - `it('shows progress as text for screen readers')`: thanh tiến độ có `role="progressbar"`, `aria-valuenow`, `aria-valuemax`, `aria-valuetext="3 / 20"`.
  - Các phím tắt hiện có (`useReviewShortcuts`) vẫn chạy: test cũ trong `review-ui.test.tsx` phải xanh.
- [ ] **Step 2: Chạy** → FAIL.
- [ ] **Step 3: Cài đặt.** Không đổi logic phiên ôn tập (`session-machine`, `session-controller`); chỉ đổi phần vẽ.
- [ ] **Step 4: Chạy** `npx vitest run` → PASS. Bấm thật một phiên ôn 5 thẻ trong `npm run dev:mock` (chuột, chạm giả lập mobile, bàn phím). Chụp ảnh.
- [ ] **Step 5: Commit** — `git commit -am "Restyle home and the review card in the new look"`

---

### Task 5: Rà các trang còn lại

**Files:**
- Modify: các trang trong `src/pages/` và thành phần trong `src/components/` còn dùng giá trị lẻ (bo góc `rounded-[10px]`, `shadow-*` tự chế, khoảng cách lẻ) — liệt kê bằng `grep -rnE "rounded-\[|shadow-\[|text-\[[0-9]" src`
- Test: toàn bộ `tests/client`

- [ ] **Step 1: Liệt kê** kết quả grep vào commit message nháp; với mỗi chỗ, thay bằng token (`rounded-control/card/sheet/pill`, cỡ chữ thang mới) hoặc giữ kèm lý do một dòng.
- [ ] **Step 2: Kiểm tra nội dung dài và rỗng** trên Bank, Collections, Friends, League, Shop: thêm test `renders the empty state with one action` cho trang nào chưa có (trạng thái rỗng có một câu và đúng một nút hành động).
- [ ] **Step 3: Chạy** `npx vitest run && npm run typecheck && npm run lint` → PASS; grep ở Step 1 chỉ còn các chỗ có lý do.
- [ ] **Step 4: Bấm thật** từng trang trong thanh điều hướng ở 375 px và 1280 px; chụp ảnh gửi chủ dự án.
- [ ] **Step 5: Commit** — `git commit -am "Bring the remaining pages onto the design tokens"`
