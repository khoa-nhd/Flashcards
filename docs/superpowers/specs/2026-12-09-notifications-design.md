# Thông báo: sửa bộ hẹn giờ và thêm chế độ "Nhắc học dày đặc"

Ngày: 2026-12-09 · Dự án 1/5 (thứ tự: Thông báo → PvP → Hiệu năng → Giao diện → Animation)

## Vì sao

Chủ dự án dùng Android, đã thêm web vào màn hình chính, nhưng nhận rất ít thông báo. Mục tiêu của thông báo là **nhắc học**: người muốn bị nhắc liên tục phải được nhắc dày đặc (mục tiêu, hằng ngày, sắp mất chuỗi, có từ cần ôn...), người không muốn thì chỉ 1–2 thông báo/ngày.

## Nguyên nhân đã tìm ra

Thông báo gửi được (đường web push → service worker → Android chạy đúng). Cái hỏng là **bộ hẹn giờ**: `.github/workflows/reminders.yml` đặt `*/15 * * * *` nhưng lịch sử chạy 2 tuần (26/11–08/12) cho thấy GitHub chỉ chạy nó **2–3 lần/ngày, cách nhau 8–12 giờ**. Mọi thông báo trong `decide()` (`shared/notifications.ts`) đều có khung giờ hẹp (chuỗi ≥ 20:00, nhắc ôn trong 120 phút sau giờ chọn, giờ vàng 20 phút trước), nên phần lớn bị lỡ.

## Mục tiêu

1. Bộ hẹn giờ chạy đều **mỗi 5 phút**.
2. Cài đặt có công tắc **"Nhắc học dày đặc"**, mặc định **tắt**.
   - **Tắt:** tối đa **2** thông báo/ngày.
   - **Bật:** tối đa **15** thông báo/ngày, cách nhau **ít nhất 45 phút**, nhắc mọi thứ có thể.
3. Giờ yên lặng luôn được tôn trọng ở cả hai chế độ.

## Không làm

- Không đổi đường gửi web push, VAPID, service worker (trừ điểm nhỏ ở "Để người làm quyết định").
- Không thêm kênh khác (email, Zalo...).
- Không làm thông báo trong app (toast) ở dự án này.

## Điều không được xảy ra (dù kỹ thuật chạy đúng)

- Gửi trùng một thông báo trong một ngày, hoặc hai thông báo cách nhau < 45 phút.
- Gửi trong giờ yên lặng.
- Vẫn nhắc "giữ chuỗi / chưa đạt mục tiêu" sau khi người dùng đã đạt mục tiêu hôm nay.
- Chế độ tắt gửi quá 2 thông báo/ngày.
- Một lần trễ của bộ hẹn giờ làm dồn nhiều thông báo cùng lúc.

## Cách làm đã chọn

### Bộ hẹn giờ — đã xét

| Cách | Được | Mất |
|---|---|---|
| **A. pg_cron + pg_net trong Supabase** (đã chọn) | Đúng giờ, miễn phí, bí mật nằm trong Supabase Vault, không thêm bên thứ ba | Chủ dự án phải bật 2 extension và chạy 1 file SQL; xem log trong `cron.job_run_details` |
| B. cron-job.org | Không cần SQL, cài 5 phút | Gửi `CRON_TOKEN` và khóa bypass Vercel cho bên thứ ba |
| Cron của Vercel | — | Gói free chỉ 1 lần/ngày: loại |
| Giữ GitHub Actions | — | Chính là nguyên nhân: loại |

Chủ dự án giao quyền chọn; Claude chọn A vì không đưa bí mật ra ngoài và đúng giờ nhất.

### A chi tiết

- Migration mới (schema **v23**) `supabase/migrations/20261209090000_notify_timer.sql`:
  - `create extension if not exists pg_cron; create extension if not exists pg_net;`
  - Đọc `app_url`, `cron_token`, `vercel_bypass` từ `vault.decrypted_secrets` (chủ dự án tự thêm 3 secret qua dashboard; file SQL ghi hướng dẫn trong comment, **không** chứa giá trị).
  - `cron.schedule('notify-every-5-min', '*/5 * * * *', ...)` gọi `net.http_post` tới `<app_url>/api/cron/notify` với header `Authorization: Bearer <cron_token>` và `x-vercel-protection-bypass`.
  - Một job dọn `net._http_response` cũ hơn 1 ngày và `cron.job_run_details` cũ hơn 7 ngày (chạy mỗi ngày).
- `.github/workflows/reminders.yml`: **bỏ** `schedule`, giữ `workflow_dispatch` để chạy tay. Cập nhật comment và README (mục `CRON_TOKEN`).
- `notify_claim` đã chống gửi trùng khi hai lần chạy chồng nhau, nên chạy tay song song không gây trùng.

### Chế độ dày đặc — dữ liệu

Cùng migration v23:

- `notification_settings` thêm cột `dense boolean not null default false`.
- `notify_candidates` trả thêm:
  - `dense boolean`
  - `goal_progress jsonb` — `{ new_words, reviews, practice, new_goal, review_goal, practice_goal }`. Lấy từ hàng `study_days` hôm nay nếu có. Nếu chưa có hàng (hôm nay chưa mở app), phần đã làm là 0 và mục tiêu lấy từ `user_settings.study_goal_new_words / study_goal_reviews / study_goal_practice`, còn `null` thì dùng gợi ý `SUGGESTED_STUDY_GOALS` (10 / 30 / 20). Vậy `goal_progress` không bao giờ `null`. *(Quyết định của Claude.)*
  - `last_sent_at timestamptz` — `max(sent_at)` trong `notifications_sent` của người đó (mọi ngày).
- Phải `drop function` rồi tạo lại vì đổi kiểu trả về; giữ nguyên `revoke/grant`.
- `server/notification-service.ts`: `candidateRowSchema` và `candidateFrom()` đọc ba trường mới; `Candidate` trong `shared/notifications.ts` thêm `dense`, `goalProgress`, `lastSentAt`.
- API: `notificationSettingsSchema` (`shared/api.ts`) thêm `dense: boolean` (mặc định `false`). Database dưới v23 thì công tắc ẩn đi và server không ghi cột này. Nâng `LATEST_SCHEMA_VERSION` và `RECOMMENDED_SCHEMA_VERSION` lên 23. Lưu ý: `NotificationServiceOptions.available` hiện chỉ là boolean cho v20 và `save()` ghi cả object, nên phải đưa phiên bản schema vào service để bỏ `dense` khi database < 23.
- `notify_claim` tự kiểm tra khoảng cách 45 phút: dưới khóa theo người dùng (`pg_advisory_xact_lock`), nó từ chối giữ chỗ nếu người đó có `sent_at` trong 45 phút qua. Hai lần chạy chồng nhau (hẹn giờ + chạy tay) vì vậy không thể gửi hai thông báo sát nhau. `decide()` vẫn kiểm tra trước để khỏi chọn thừa. *(Quyết định của Claude.)*
- `pg_net` mặc định chờ 5 giây: gọi `net.http_post` với `timeout_milliseconds := 60000`. Một lần chạy phải xong trong thời gian đó (hiện tại chỉ có một người dùng, gửi mỗi người tối đa 1 thông báo/lần nên dư sức).

### Chế độ dày đặc — quy tắc trong `decide()`

Mọi giờ là giờ địa phương của tài khoản. "Chưa học" = `!metToday`.

**Giới hạn chung (cả hai chế độ):**
- Không gửi trong giờ yên lặng.
- Không gửi nếu `now - lastSentAt < 45 phút`.
- **Mỗi lần chạy gửi tối đa 1 thông báo/người** — cái ưu tiên cao nhất (bảng dưới). Thông báo chưa gửi được thì lần chạy sau xét lại nếu còn trong khung giờ.
- Trần/ngày: `DAILY_LIMIT_NORMAL = 2`, `DAILY_LIMIT_DENSE = 15` (thay cho `DAILY_LIMIT = 6`).

**Chế độ tắt** (chỉ hai loại này, giữ nguyên điều kiện hiện có):
1. `reminder` — nhắc ôn tại giờ đã chọn (còn từ đến hạn, chưa học).
2. `streak_2230` — sắp mất chuỗi.

Các loại hiện có khác (`streak_2000`, giờ vàng, `league_overtaken`, `league_down`, `league_result`, bạn bè, thách đấu) **chỉ gửi khi bật dày đặc**. Đây là thay đổi hành vi với người dùng hiện tại: họ sẽ nhận ít hơn trước nếu không bật. *(Quyết định của Claude, theo đúng yêu cầu "tắt thì 1–2/ngày".)*

**Chế độ bật** — tất cả những cái trên, cộng:

| Khóa | Khi nào | Nội dung (vi) |
|---|---|---|
| `dense_morning` | Lần chạy đầu tiên sau khi hết giờ yên lặng, `due > 0` | "Hôm nay có {due} từ cần ôn" |
| `dense_noon` | ≥ 12:00, chưa học gì (tiến độ = 0) | "Chưa ôn từ nào hôm nay" |
| `goal_half` | ≥ 15:00, tổng tiến độ < 50%, chưa đạt | "Mới được {p}% mục tiêu hôm nay" |
| `goal_almost` | tiến độ ≥ 80%, chưa đạt | "Chỉ còn {n} nữa là đạt mục tiêu" |
| `streak_1800`, `streak_2000`, `streak_2130`, `streak_2230`, `streak_2330` | Từ giờ đó trở đi, chuỗi còn sống, chưa đạt | Câu khác nhau theo mức gấp |
| `dense_due:{n}` | Số từ đến hạn tăng ≥ 10 so với lần nhớ trước (`notify_state.due`), tối đa 2 lần/ngày | "Thêm {k} từ vừa đến hạn ôn" |
| Giờ vàng, hạng đấu, bạn bè, thách đấu | Như hiện tại | Như hiện tại |

Tiến độ % = trung bình tỉ lệ của các mục tiêu có `goal > 0`, mỗi tỉ lệ chặn ở 1. "Còn {n}" = tổng phần còn thiếu.

**Công tắc từng loại vẫn có hiệu lực** ở cả hai chế độ: `streak_*` theo công tắc `streak`; `reminder`, `dense_morning`, `dense_noon`, `goal_*`, `dense_due` theo `reminder`; `league_*` theo `league`; giờ vàng, bạn bè, thách đấu theo `social`. Trên giao diện, khi tắt dày đặc thì công tắc `league` và `social` mờ đi kèm dòng "Chỉ dùng khi bật Nhắc học dày đặc". *(Quyết định của Claude.)*

**Khi trễ:** nếu nhiều mốc chuỗi cùng đến hạn (ví dụ lần chạy lúc 21:40 thấy cả 18:00, 20:00, 21:30), chỉ gửi mốc **muộn nhất**. Các mốc sớm hơn coi như đã qua, ghi vào `notify_state` với khóa `streak_passed`, giá trị `<ngày>:<HHMM mốc muộn nhất đã qua>` (không tính vào trần/ngày; sang ngày mới thì giá trị cũ tự vô hiệu).

**Mốc của `dense_due`:** khóa `due`, giá trị `<ngày>:<số từ đến hạn>`. Lần chạy đầu tiên trong ngày chỉ ghi mốc, không gửi (`dense_morning` đã nói số này). Sau đó mỗi lần gửi `dense_due` thì cập nhật mốc lên số hiện tại; nếu số từ giảm (do vừa ôn) thì cũng hạ mốc xuống, để lần tăng sau được tính từ đó.

**Thứ tự ưu tiên** khi có nhiều cái cùng muốn gửi:
`streak_*` > `goal_almost` > `reminder` > thách đấu > `league_*` > `golden` > `goal_half` > `dense_due` > `dense_noon` > `dense_morning` > `friend:*`.

Riêng `golden` có khung 20 phút: nếu bị chặn bởi khoảng cách 45 phút thì bỏ, không dời. *(Quyết định của Claude.)*

### Giao diện cài đặt

Trong `src/components/Reminders.tsx`, thêm một công tắc ngay dưới phần bật/tắt thông báo:

```
Nhắc học dày đặc                         [  ○]
Tối đa 15 thông báo/ngày, cách nhau ≥ 45 phút:
mục tiêu, chuỗi, từ cần ôn, hạng đấu, bạn bè.
Tắt: tối đa 2 thông báo/ngày.
```

Có bản tiếng Anh tương ứng qua `pick()`. Lưu ngay khi bấm (cập nhật giao diện trước, đồng bộ sau; lỗi thì trả lại trạng thái cũ và báo toast).

## Kiểm thử

- `tests/shared/notifications.test.ts` đang dùng `DAILY_LIMIT`: sửa theo hai hằng số mới.
- Unit test cho `decide()` (cạnh test hiện có): trần 2/15, khoảng cách 45 phút, 1 thông báo/lần chạy, thứ tự ưu tiên, mốc chuỗi khi trễ, dừng khi `metToday`, giờ yên lặng, tiến độ % khi `goalProgress` là `null`, `dense_due` tối đa 2 lần.
- `tests/database/notifications.test.ts` (pglite): `notify_candidates` trả `dense`, `goal_progress` (cả khi có và chưa có hàng `study_days`), `last_sent_at` đúng; `notify_claim` từ chối khi lần gửi trước chưa đủ 45 phút; cột `dense` mặc định `false`; RLS cho phép người dùng sửa `dense` của mình.
- pg_cron/pg_net/Vault không chạy được trong pglite: migration phải tách phần này để test database vẫn chạy (ví dụ bọc trong `do $$ ... $$` có kiểm tra extension tồn tại), hoặc test bỏ qua đúng phần đó.
- Kiểm tra giao diện bằng `npm run dev:mock` và **bấm thật** công tắc (không dùng `npm run dev`: nó ghi vào dữ liệu thật).

## Việc chủ dự án tự làm

1. Bật `pg_cron` và `pg_net` trong Supabase dashboard (Database → Extensions).
2. Thêm 3 secret vào Vault: `app_url`, `cron_token` (bằng `CRON_TOKEN` trên Vercel), `vercel_bypass`.
3. Chạy migration v23.
4. Kiểm tra: `select * from cron.job_run_details order by start_time desc limit 5;` và nhận thông báo thật trên điện thoại.

## Để người làm quyết định

- Câu chữ chính xác của từng thông báo (giữ giọng ngắn, thân thiện, có tiếng Anh).
- Cách viết hàm ưu tiên và mốc chuỗi trong `decide()`, miễn giữ hàm thuần và dễ test.
- Tag thông báo trong `sw.js`/`reminderPayload`: nếu các thông báo cùng loại nên thay thế nhau trên Android thì dùng chung tag, khác loại thì khác tag.
