-- Bộ hẹn giờ nhắc học (chạy trong Supabase, không nằm trong supabase/migrations/).
--
-- Thay cho lịch GitHub Actions: cứ 5 phút, pg_cron gọi POST /api/cron/notify của app,
-- và mỗi đêm dọn dẹp bảng phản hồi của pg_net và lịch sử pg_cron cũ.
--
-- Các bước (làm một lần, trên Supabase Dashboard):
--   Làm ngay khi code mới được deploy: workflow GitHub không còn chạy theo lịch, nên không có bộ hẹn giờ này thì không có nhắc nào được gửi.
--   1. Nên chạy migration supabase/migrations/20261209090000_dense_notifications.sql trong SQL Editor trước (khuyến nghị, không bắt buộc: bộ hẹn giờ vẫn chạy được trên v22 ở chế độ thường).
--   2. Database → Extensions: bật pg_cron và pg_net.
--   3. Thêm 3 secret trong Vault, đúng tên sau (gõ chính xác, phân biệt chữ thường):
--        notify_app_url       địa chỉ Production của app, ví dụ https://<app>.vercel.app (không có dấu / ở cuối)
--        notify_cron_token    cùng giá trị với CRON_TOKEN trên Vercel
--        notify_vercel_bypass cùng giá trị với VERCEL_AUTOMATION_BYPASS_SECRET (bypass bảo vệ deployment của Vercel).
--                             Nếu deployment không bật bảo vệ, vẫn phải tạo secret này, giá trị nào cũng được (placeholder).
--   4. Chạy toàn bộ file này một lần trong SQL Editor. File chạy lại được an toàn: nó gỡ lịch cũ trước khi đặt lịch mới.
--   5. Kiểm tra lượt chạy của pg_cron:
--        select * from cron.job_run_details order by start_time desc limit 5;
--      Lưu ý: 'succeeded' ở đây chỉ nghĩa là request đã được xếp hàng, KHÔNG có nghĩa app trả lời thành công.
--   6. Kiểm tra kết quả HTTP thật (app trả về gì):
--        select id, status_code, content, error_msg, created from net._http_response order by created desc limit 5;
--      Kỳ vọng: status_code = 200 và content là JSON có các trường people, sent, gone, failed.
--      Nếu là 401 hoặc 403: notify_cron_token hoặc notify_vercel_bypass sai hoặc thiếu, hoặc sai tên.
--      Nếu 500 hoặc error_msg có nội dung: xem log của app trên Vercel.
--      Bảng này chỉ giữ 1 ngày (job notify-cleanup xóa phần cũ hơn).
--
-- Triệu chứng khi tên secret sai hoặc thiếu:
--   - Thiếu notify_app_url: lượt chạy trong cron.job_run_details có status 'failed' (không có request nào được gửi).
--   - Thiếu notify_cron_token hoặc notify_vercel_bypass: lượt chạy vẫn 'succeeded', chỉ thấy 401/403 trong net._http_response.
--   Kiểm tra lại đúng ba tên ở bước 3 nếu gặp một trong hai triệu chứng này.
--
-- File này không chứa giá trị bí mật nào. Mọi bí mật đều được đọc từ Vault lúc chạy.

-- Gỡ lịch cũ (nếu có) để chạy lại không bị trùng.
select cron.unschedule(jobid) from cron.job where jobname in ('notify-every-5-min', 'notify-cleanup');

-- Mỗi 5 phút: gọi API nhắc học.
select cron.schedule('notify-every-5-min', '*/5 * * * *', $$ select net.http_post(url := (select decrypted_secret from vault.decrypted_secrets where name = 'notify_app_url') || '/api/cron/notify', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'notify_cron_token'), 'x-vercel-protection-bypass', (select decrypted_secret from vault.decrypted_secrets where name = 'notify_vercel_bypass'), 'Accept', 'application/json'), timeout_milliseconds := 60000); $$);

-- Mỗi đêm lúc 03:17: dọn dẹp.
select cron.schedule('notify-cleanup', '17 3 * * *', $$ delete from net._http_response where created < now() - interval '1 day'; delete from cron.job_run_details where end_time < now() - interval '7 days'; $$);
