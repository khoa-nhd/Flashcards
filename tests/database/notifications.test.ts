/**
 * Reminders (schema version 20): each account keeps its own devices and
 * choices; the timer's functions answer only its secret, claim each reminder
 * once, give no learning data, and forget gone devices. Then one whole run,
 * against a stand-in push service.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  candidateFrom,
  candidateRowSchema,
  claimRowSchema,
  leagueRowSchema,
  runReminders,
  socialRowSchema,
  type NotifyDatabase,
  type PushSender,
} from '../../server/notification-service.js';
import { createTestDatabase, readMigrations, type TestDatabase } from '../helpers/test-database.js';

const SECRET = 's'.repeat(40);

let db: TestDatabase;
let alice: string;
let bob: string;

beforeAll(async () => {
  db = await createTestDatabase();
}, 60_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.admin('delete from auth.users');
  await db.admin('delete from public.notify_secret');
  await db.admin('insert into public.notify_secret (hash) values ($1)', [createHash('sha256').update(SECRET).digest('hex')]);
  alice = await db.createUser('alice@example.com');
  bob = await db.createUser('bob@example.com');
});

const code = async (work: Promise<unknown>) => {
  try {
    await work;
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
};

const device = (user: string, name: string) =>
  db.as(user, (s) => s.query(`select public.push_take_device($1, 'key-${name}', 'auth-${name}')`, [`https://push.example/${name}`]));

/** The reminder functions as the timer calls them: the anonymous role. */
function notifyDatabase(token = SECRET): NotifyDatabase {
  const rows = async (sql: string, params: unknown[]) =>
    db
      .asAnon((s) => s.query<{ row: unknown }>(`select to_jsonb(t) as row from ${sql} t`, params))
      .then((result) => result.map((each) => each.row));
  return {
    candidates: async (now) =>
      (await rows('public.notify_candidates($1, $2::timestamptz)', [token, now.toISOString()])).map((row) => candidateRowSchema.parse(row)),
    league: async (week) => (await rows('public.notify_league($1, $2::date)', [token, week])).map((row) => leagueRowSchema.parse(row)),
    social: async (week) => (await rows('public.notify_social($1, $2::date)', [token, week])).map((row) => socialRowSchema.parse(row)),
    claim: async (sends, state) =>
      (await rows('public.notify_claim($1, $2::jsonb, $3::jsonb)', [token, JSON.stringify(sends), JSON.stringify(state)])).map((row) =>
        claimRowSchema.parse(row),
      ),
    gone: async (endpoints) => {
      await db.asAnon((s) => s.query('select public.notify_gone($1, $2::text[])', [token, endpoints]));
    },
  };
}

describe('devices and choices', () => {
  it('belong to their own account only', async () => {
    await device(alice, 'a');
    expect(await db.as(bob, (s) => s.query('select * from public.push_subscriptions'))).toEqual([]);
    expect(
      await code(
        db.as(bob, (s) =>
          s.query(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, 'https://x', 'k', 'a')`, [alice]),
        ),
      ),
    ).toBe('42501');
    await db.as(bob, (s) => s.query(`delete from public.push_subscriptions`));
    expect(await db.admin('select count(*)::int as n from public.push_subscriptions')).toEqual([{ n: 1 }]);
  });

  it('move a browser to whoever subscribed on it last', async () => {
    await device(alice, 'shared');
    await device(bob, 'shared');
    expect(await db.admin('select user_id = $1 as bob from public.push_subscriptions', [bob])).toEqual([{ bob: true }]);
  });
});

describe('the timer’s functions', () => {
  it('answer only the timer’s secret', async () => {
    expect(await code(notifyDatabase('wrong').candidates(new Date()))).toBe('42501');
    expect(await code(notifyDatabase('wrong').claim([], []))).toBe('42501');
    await db.admin('delete from public.notify_secret');
    expect(await code(notifyDatabase().candidates(new Date()))).toBe('55000');
  });

  it('list accounts with a device, with no learning data in them', async () => {
    await device(alice, 'a');
    const rows = await notifyDatabase().candidates(new Date());
    expect(rows.map((row) => row.user_id)).toEqual([alice]);
    expect(rows[0]).toMatchObject({ streak: true, reminder_at: '19:00:00', met_today: false, due: 0, sent: [] });
    expect(Object.keys(rows[0]!)).not.toContain('word');
  });

  it('claim a reminder once, giving its devices, however often it is claimed', async () => {
    await device(alice, 'a');
    await device(alice, 'b');
    const send = [{ user: alice, day: '2026-10-29', key: 'streak_2000' }];
    expect(await notifyDatabase().claim(send, [{ user: alice, key: 'zone', value: 'x' }])).toHaveLength(2);
    expect(await notifyDatabase().claim(send, [])).toEqual([]);
    const [row] = await notifyDatabase().candidates(new Date());
    expect(row!.state).toEqual({ zone: 'x' });
  });

  it('forget devices the push service says are gone', async () => {
    await device(alice, 'a');
    await notifyDatabase().gone(['https://push.example/a']);
    expect(await db.admin('select * from public.push_subscriptions')).toEqual([]);
  });

  it('cannot be read or written as tables', async () => {
    for (const table of ['notify_secret', 'notifications_sent', 'notify_state']) {
      expect(await code(db.as(alice, (s) => s.query(`select * from public.${table}`)))).toBe('42501');
    }
  });
});

describe('dense reminders (schema version 23)', () => {
  const rawCandidates = () =>
    db.asAnon((s) =>
      s.query<{ row: Record<string, unknown> }>(`select to_jsonb(t) as row from public.notify_candidates($1, now()) t`, [SECRET]),
    );
  const rawClaim = (sends: unknown[]) =>
    db.asAnon((s) => s.query<{ key: string }>(`select * from public.notify_claim($1, $2::jsonb, '[]'::jsonb)`, [SECRET, JSON.stringify(sends)]));

  it('reads dense, today’s goal progress and the last send', async () => {
    await device(alice, 'a');
    await device(bob, 'b');
    await db.admin(`insert into public.notification_settings (user_id, dense) values ($1, true)`, [alice]);
    await db.admin(
      `insert into public.study_days (user_id, day, new_words, reviews, practice, new_goal, review_goal, practice_goal)
       values ($1, (now() at time zone 'UTC')::date, 0, 12, 0, 10, 30, 20)`,
      [alice],
    );
    await db.admin(
      `insert into public.notifications_sent (user_id, day, key, sent_at) values ($1, (now() at time zone 'UTC')::date, 'k', now() - interval '10 minutes')`,
      [alice],
    );
    const rows = (await rawCandidates()).map((each) => each.row);
    const a = rows.find((row) => row.user_id === alice)!;
    const b = rows.find((row) => row.user_id === bob)!;
    expect(a.dense).toBe(true);
    expect(a.goal_progress).toEqual({ new_words: 0, reviews: 12, practice: 0, new_goal: 10, review_goal: 30, practice_goal: 20 });
    expect(a.last_sent_at).not.toBeNull();
    expect(b.dense).toBe(false);
    expect(b.last_sent_at).toBeNull();
  });

  it('arrives in the candidate as camelCase progress and an ISO last send', async () => {
    await device(alice, 'a');
    await db.admin(`insert into public.notification_settings (user_id, dense) values ($1, true)`, [alice]);
    await db.admin(
      `insert into public.notifications_sent (user_id, day, key, sent_at) values ($1, (now() at time zone 'UTC')::date, 'k', now() - interval '10 minutes')`,
      [alice],
    );
    const [row] = await notifyDatabase().candidates(new Date());
    const candidate = candidateFrom(row!);
    expect(candidate.dense).toBe(true);
    expect(candidate.goalProgress).toEqual({ newWords: 0, reviews: 0, practice: 0, newGoal: 10, reviewGoal: 30, practiceGoal: 20 });
    expect(candidate.lastSentAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(candidateFrom({ ...row!, last_sent_at: null }).lastSentAt).toBeNull();
  });

  it('reads a row from a database below version 23, with the defaults', async () => {
    await device(alice, 'a');
    const [row] = await rawCandidates();
    const old = Object.fromEntries(Object.entries(row!.row).filter(([key]) => !['dense', 'goal_progress', 'last_sent_at'].includes(key)));
    const candidate = candidateFrom(candidateRowSchema.parse(old));
    expect(candidate.dense).toBe(false);
    expect(candidate.goalProgress).toEqual({ newWords: 0, reviews: 0, practice: 0, newGoal: 10, reviewGoal: 30, practiceGoal: 20 });
    expect(candidate.lastSentAt).toBeNull();
  });

  it('falls back to the chosen goals, then the suggested ones, when today has no row', async () => {
    await device(bob, 'b');
    await db.admin(`insert into public.user_settings (user_id, study_goal_reviews) values ($1, 50) on conflict (user_id) do update set study_goal_reviews = 50`, [bob]);
    const [row] = (await rawCandidates()).map((each) => each.row);
    expect(row!.goal_progress).toEqual({ new_words: 0, reviews: 0, practice: 0, new_goal: 10, review_goal: 50, practice_goal: 20 });
  });

  it('claims nothing within 45 minutes of the last send, and one send per person per call', async () => {
    await device(alice, 'a');
    await db.admin(
      `insert into public.notifications_sent (user_id, day, key, sent_at) values ($1, '2026-10-29', 'old', now() - interval '30 minutes')`,
      [alice],
    );
    expect(await rawClaim([{ user: alice, day: '2026-10-30', key: 'one' }])).toEqual([]);
    await db.admin('delete from public.notifications_sent');
    const claimed = await rawClaim([
      { user: alice, day: '2026-10-30', key: 'first' },
      { user: alice, day: '2026-10-30', key: 'second' },
    ]);
    expect(claimed.map((row) => row.key)).toEqual(['first']);
  });
});

describe('a timer run', () => {
  it('sends what is due once, and forgets a device that is gone', async () => {
    await device(alice, 'a');
    await device(alice, 'gone');
    const sent: string[] = [];
    const sender: PushSender = {
      async send(target, payload) {
        if (target.endpoint.endsWith('/gone')) return 'gone';
        sent.push(`${target.endpoint} ${JSON.parse(payload).title}`);
        return 'ok';
      },
    };
    // Dense mode: this run sends one reminder per person under the dense rules.
    await db.admin(`insert into public.notification_settings (user_id, dense) values ($1, true)`, [alice]);
    // Alice studied yesterday, so her streak is alive; it is 20:05 in her zone (UTC).
    await db.admin(
      `insert into public.study_days (user_id, day, new_goal, review_goal, practice_goal, met) values ($1, current_date - 1, 0, 0, 0, true)`,
      [alice],
    );
    const at = new Date();
    at.setUTCHours(20, 5, 0, 0);
    const first = await runReminders(notifyDatabase(), sender, at);
    expect(first).toMatchObject({ people: 1, sent: 1, gone: 1 });
    expect(sent).toEqual(['https://push.example/a Chuỗi ngày đang chờ bạn']);
    // A second run in the same quarter hour sends nothing again.
    expect(await runReminders(notifyDatabase(), sender, at)).toMatchObject({ sent: 0 });
    expect(await db.admin('select endpoint from public.push_subscriptions')).toEqual([{ endpoint: 'https://push.example/a' }]);
  });
});

describe('upgrading to version 20', () => {
  it('runs on a database at version 19, and can be run again', async () => {
    const migrations = readMigrations();
    const at = migrations.findIndex((migration) => migration.name.endsWith('_notifications.sql'));
    const old = await createTestDatabase({ migrations: at });
    try {
      await old.db.exec(migrations[at]!.sql);
      await old.db.exec(migrations[at]!.sql);
      expect(await old.admin('select public.app_schema_version() as v')).toEqual([{ v: 20 }]);
    } finally {
      await old.close();
    }
  }, 120_000);
});
