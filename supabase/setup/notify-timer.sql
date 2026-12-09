-- Bộ hẹn giờ nhắc học (chạy trong Supabase, không nằm trong supabase/migrations/).
--
-- Thay cho lịch GitHub Actions: cứ 5 phút, pg_cron gọi POST /api/cron/notify của app,
-- và mỗi đêm dọn dẹp bảng phản hồi của pg_net và lịch sử pg_cron cũ.
--
-- Các bước (làm một lần, trên Supabase Dashboard):
--   1. Chạy migration supabase/migrations/20261209090000_dense_notifications.sql trong SQL Editor trước.
--   2. Database → Extensions: bật pg_cron và pg_net.
--   3. Thêm 3 secret trong Vault, đúng tên sau:
--        notify_app_url       địa chỉ Production của app, ví dụ https://<app>.vercel.app (không có dấu / ở cuối)
--        notify_cron_token    cùng giá trị với CRON_TOKEN trên Vercel
--        notify_vercel_bypass cùng giá trị với VERCEL_AUTOMATION_BYPASS_SECRET (bypass bảo vệ deployment của Vercel)
--   4. Chạy toàn bộ file này một lần trong SQL Editor. File chạy lại được an toàn: nó gỡ lịch cũ trước khi đặt lịch mới.
--   5. Kiểm tra lịch sử chạy:
--        select * from cron.job_run_details order by start_time desc limit 5;
--
-- File này không chứa giá trị bí mật nào. Mọi bí mật đều được đọc từ Vault lúc chạy.

-- Gỡ lịch cũ (nếu có) để chạy lại không bị trùng.
select cron.unschedule(jobid) from cron.job where jobname in ('notify-every-5-min', 'notify-cleanup');

-- Mỗi 5 phút: gọi API nhắc học.
select cron.schedule('notify-every-5-min', '*/5 * * * *', $$ select net.http_post(url := (select decrypted_secret from vault.decrypted_secrets where name = 'notify_app_url') || '/api/cron/notify', headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'notify_cron_token'), 'x-vercel-protection-bypass', (select decrypted_secret from vault.decrypted_secrets where name = 'notify_vercel_bypass'), 'Accept', 'application/json'), timeout_milliseconds := 60000); $$);

-- Mỗi đêm lúc 03:17: dọn dẹp.
select cron.schedule('notify-cleanup', '17 3 * * *', $$ delete from net._http_response where created < now() - interval '1 day'; delete from cron.job_run_details where end_time < now() - interval '7 days'; $$);
