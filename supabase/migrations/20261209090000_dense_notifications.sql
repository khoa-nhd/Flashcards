-- Schema version 23: dense reminders.
--
-- A new choice (notification_settings.dense), what the reminder timer needs to
-- use it (today's goal progress and the time of the last send, returned by
-- notify_candidates), and a gap of 45 minutes between two sends to the same
-- person, enforced when the sends are claimed. Run once, after version 22.
-- Every statement can be run again if the SQL Editor stops partway.

create or replace function public.app_schema_version() returns integer
language sql
stable
security invoker
set search_path = ''
as $$ select 23 $$;

alter table public.notification_settings
  add column if not exists dense boolean not null default false;

-- The candidates as in version 20, with three columns more: dense, today's
-- progress against today's goals (the day's own goals, else the chosen ones,
-- else the suggested 10 / 30 / 20), and when the last reminder was sent.
drop function if exists public.notify_candidates(text, timestamptz);

create or replace function public.notify_candidates(p_token text, p_now timestamptz)
returns table (
  user_id uuid,
  time_zone text,
  language text,
  local_day date,
  local_time time,
  streak boolean,
  league boolean,
  reminder boolean,
  social boolean,
  reminder_at time,
  quiet_from time,
  quiet_until time,
  met_today boolean,
  streak_alive boolean,
  due integer,
  sent text[],
  state jsonb,
  league_result jsonb,
  golden_hour boolean,
  dense boolean,
  goal_progress jsonb,
  last_sent_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.notify_check(p_token);
  return query
  with people as (
    select distinct p.user_id from public.push_subscriptions p
  ),
  clock as (
    select pe.user_id,
           coalesce(us.time_zone, 'UTC') as zone,
           coalesce(us.ui_language, 'vi') as lang,
           (p_now at time zone coalesce(us.time_zone, 'UTC'))::date as today,
           (p_now at time zone coalesce(us.time_zone, 'UTC'))::time as at,
           us.study_goal_new_words as chosen_new,
           us.study_goal_reviews as chosen_reviews,
           us.study_goal_practice as chosen_practice
      from people pe
      left join public.user_settings us on us.user_id = pe.user_id
  )
  select c.user_id, c.zone, c.lang, c.today, c.at,
         coalesce(ns.streak, true), coalesce(ns.league, true), coalesce(ns.reminder, true), coalesce(ns.social, true),
         coalesce(ns.reminder_at, '19:00'::time), coalesce(ns.quiet_from, '23:00'::time), coalesce(ns.quiet_until, '07:00'::time),
         exists (select 1 from public.study_days d where d.user_id = c.user_id and d.day = c.today and d.met),
         exists (select 1 from public.study_days d where d.user_id = c.user_id and d.day = c.today - 1 and d.met)
           or exists (select 1 from public.game_freezes f where f.user_id = c.user_id and f.used_on = c.today - 1),
         (select count(*)::integer
            from public.card_states s
            join public.vocabulary v on v.id = s.vocabulary_id and v.user_id = s.user_id
           where s.user_id = c.user_id and v.deleted_at is null and s.suspended_at is null
             and (case when s.fsrs_due is not null then s.fsrs_due < ((c.today + 1)::timestamp at time zone c.zone)
                       else s.due_on is not null and s.due_on <= c.today end)),
         coalesce((select array_agg(n.key) from public.notifications_sent n where n.user_id = c.user_id and n.day = c.today), '{}'::text[]),
         coalesce((select jsonb_object_agg(st.key, st.value) from public.notify_state st where st.user_id = c.user_id), '{}'::jsonb),
         (select r.payload || jsonb_build_object('id', r.id) from public.game_rewards r
           where r.user_id = c.user_id and r.kind = 'league' and r.created_at > p_now - interval '2 days'
           order by r.created_at desc limit 1),
         coalesce((select e.enabled from public.game_events e where e.event = 'golden_hour'), true),
         coalesce(ns.dense, false),
         jsonb_build_object(
           'new_words', coalesce(td.new_words, 0),
           'reviews', coalesce(td.reviews, 0),
           'practice', coalesce(td.practice, 0),
           'new_goal', coalesce(td.new_goal, c.chosen_new, 10),
           'review_goal', coalesce(td.review_goal, c.chosen_reviews, 30),
           'practice_goal', coalesce(td.practice_goal, c.chosen_practice, 20)
         ),
         (select max(n.sent_at) from public.notifications_sent n where n.user_id = c.user_id)
    from clock c
    left join public.notification_settings ns on ns.user_id = c.user_id
    left join public.study_days td on td.user_id = c.user_id and td.day = c.today;
end;
$$;

revoke all on function public.notify_candidates(text, timestamptz) from anon, authenticated, public;
grant execute on function public.notify_candidates(text, timestamptz) to anon, authenticated;

-- Claims reminders before they are sent, as in version 20, but a person who
-- was sent one in the last 45 minutes gets none, and each person gets at most
-- one in a call: the first of theirs in p_sends. Runs at the same moment wait
-- for each other per person, so the gap holds between them too.
create or replace function public.notify_claim(p_token text, p_sends jsonb, p_state jsonb)
returns table (user_id uuid, day date, key text, endpoint text, p256dh text, auth text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_person uuid;
begin
  perform public.notify_check(p_token);
  insert into public.notify_state as s (user_id, key, value)
  select e."user", e.key, e.value
    from jsonb_to_recordset(coalesce(p_state, '[]'::jsonb)) as e("user" uuid, key text, value text)
  on conflict on constraint notify_state_pkey do update set value = excluded.value;

  for v_person in
    select distinct e."user"
      from jsonb_to_recordset(coalesce(p_sends, '[]'::jsonb)) as e("user" uuid, day date, key text)
     order by 1
  loop
    perform pg_advisory_xact_lock(hashtext('notify:' || v_person::text));
  end loop;

  return query
  with wanted as (
    select e."user" as person, e.day as send_day, e.key as send_key, a.position,
           row_number() over (partition by e."user" order by a.position) as place
      from jsonb_array_elements(coalesce(p_sends, '[]'::jsonb)) with ordinality as a(item, position)
     cross join lateral jsonb_to_record(a.item) as e("user" uuid, day date, key text)
  ),
  first_ones as (
    select w.person, w.send_day, w.send_key
      from wanted w
     where w.place = 1
       and not exists (
         select 1 from public.notifications_sent recent
          where recent.user_id = w.person and recent.sent_at > now() - interval '45 minutes'
       )
  ),
  claimed as (
    insert into public.notifications_sent as n (user_id, day, key)
    select f.person, f.send_day, f.send_key from first_ones f
    on conflict do nothing
    returning n.user_id, n.day, n.key
  )
  select c.user_id, c.day, c.key, p.endpoint, p.p256dh, p.auth
    from claimed c
    join public.push_subscriptions p on p.user_id = c.user_id;
end;
$$;

revoke all on function public.notify_claim(text, jsonb, jsonb) from anon, authenticated, public;
grant execute on function public.notify_claim(text, jsonb, jsonb) to anon, authenticated;

-- The API reads functions from a cache; it is told to read them again.
notify pgrst, 'reload schema';
