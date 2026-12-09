import { describe, expect, it } from 'vitest';
import { goldenHour } from '../../shared/gamification/economy.js';
import {
  DAILY_LIMIT_DENSE,
  DAILY_LIMIT_NORMAL,
  decide,
  goalPercent,
  isQuiet,
  type Candidate,
  type GoalProgress,
  type LeagueMember,
} from '../../shared/notifications.js';

// A Thursday, 13:00 UTC: 20:00 in Ho Chi Minh City.
const NOW = new Date('2026-10-29T13:00:00Z');
const WEEK = '2026-10-26';

const person = (overrides: Partial<Candidate> = {}): Candidate => ({
  user: 'u1',
  timeZone: 'Asia/Ho_Chi_Minh',
  language: 'vi',
  day: '2026-10-29',
  time: '20:00',
  kinds: { streak: true, league: true, reminder: true, social: true },
  reminderAt: '19:00',
  quietFrom: '23:00',
  quietUntil: '07:00',
  metToday: false,
  streakAlive: true,
  due: 12,
  sent: [],
  state: {},
  leagueResult: null,
  goldenHourOn: false,
  dense: false,
  goalProgress: { newWords: 0, reviews: 0, practice: 0, newGoal: 10, reviewGoal: 30, practiceGoal: 20 },
  lastSentAt: null,
  ...overrides,
});

const at = (time: string, overrides: Partial<Candidate> = {}) => person({ time, ...overrides });
const progress = (overrides: Partial<GoalProgress>): GoalProgress => ({
  newWords: 0,
  reviews: 0,
  practice: 0,
  newGoal: 10,
  reviewGoal: 30,
  practiceGoal: 20,
  ...overrides,
});
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const keys = (candidate: Candidate, league: LeagueMember[] = [], now = NOW) =>
  decide([candidate], league, [], now).sends.map((send) => send.key);

describe('quiet hours', () => {
  it('run over midnight', () => {
    expect(isQuiet('23:30', '23:00', '07:00')).toBe(true);
    expect(isQuiet('06:59', '23:00', '07:00')).toBe(true);
    expect(isQuiet('07:00', '23:00', '07:00')).toBe(false);
    expect(isQuiet('13:00', '12:00', '14:00')).toBe(true);
    expect(isQuiet('13:00', '00:00', '00:00')).toBe(false);
  });

  it('hold back every reminder', () => {
    expect(keys(person({ time: '23:10' }))).toEqual([]);
  });
});

describe('the streak', () => {
  it('reminds from 18:00, at 20:00 and again at 22:30 when today’s goals are not met', () => {
    expect(keys(person({ dense: true, time: '17:59', kinds: { streak: true, league: false, reminder: false, social: false } }))).toEqual([]);
    expect(keys(person({ dense: true, kinds: { streak: true, league: false, reminder: false, social: false } }))).toEqual(['streak_2000']);
    expect(
      keys(person({ dense: true, time: '22:31', sent: ['streak_2000'], kinds: { streak: true, league: false, reminder: false, social: false } })),
    ).toEqual(['streak_2230']);
  });

  it('says nothing once the goals are met, with no streak to lose, or when switched off', () => {
    expect(keys(person({ metToday: true }))).toEqual([]);
    expect(keys(person({ streakAlive: false, kinds: { streak: true, league: false, reminder: false, social: false } }))).toEqual([]);
    expect(keys(person({ kinds: { streak: false, league: false, reminder: false, social: false } }))).toEqual([]);
  });

  it('never sends the same reminder twice a day', () => {
    expect(keys(person({ dense: true, sent: ['streak_2000'], kinds: { streak: true, league: false, reminder: false, social: false } }))).toEqual([]);
  });
});

describe('the daily reminder', () => {
  const only = { streak: false, league: false, reminder: true, social: false };
  it('goes at the chosen time, with the words waiting, for two hours after', () => {
    const [send] = decide([person({ time: '19:05', kinds: only })], [], [], NOW).sends;
    expect(send).toMatchObject({ key: 'reminder', body: '12 từ đang chờ bạn ôn.', url: '/review' });
    expect(keys(person({ time: '21:01', kinds: only }))).toEqual([]);
    expect(keys(person({ time: '18:59', kinds: only }))).toEqual([]);
    expect(keys(person({ time: '19:05', due: 0, kinds: only }))).toEqual([]);
  });

  it('speaks the account’s language', () => {
    expect(decide([person({ time: '19:05', kinds: only, language: 'en' })], [], [], NOW).sends[0]?.body).toBe('12 words are waiting.');
  });
});

describe('the golden hour', () => {
  it('is announced in the twenty minutes before it starts, when switched on', () => {
    const start = goldenHour('u1', '2026-10-29');
    const before = `${String(start - 1).padStart(2, '0')}:50`;
    const only = { streak: false, league: false, reminder: false, social: true };
    expect(keys(person({ dense: true, time: before, kinds: only, goldenHourOn: true }))).toEqual(['golden']);
    expect(keys(person({ time: before, kinds: only, goldenHourOn: false }))).toEqual([]);
    expect(keys(person({ dense: true, time: `${start}:00`, kinds: only, goldenHourOn: true }))).toEqual([]);
  });
});

describe('the league', () => {
  const group = (xp: number): LeagueMember[] => [
    { group: 'g1', tier: 3, createdAt: '2026-10-26T00:00:00Z', user: 'u1', xp, joinedAt: '2026-10-26T01:00:00Z' },
  ];
  const only = { streak: false, league: true, reminder: false, social: false };

  it('tells someone pushed out of the promotion zone, once, and remembers where they stand', () => {
    const decision = decide([person({ dense: true, kinds: only, state: { zone: `${WEEK}:up` } })], group(0), [], NOW);
    expect(decision.sends.map((send) => send.key)).toEqual(['league_overtaken']);
    expect(decision.state).toEqual([{ user: 'u1', key: 'zone', value: `${WEEK}:down` }]);
    // Up top with a huge week: nothing to say, but the zone is remembered for next time.
    const top = decide([person({ dense: true, kinds: only })], group(1_000_000), [], NOW);
    expect(top.sends).toEqual([]);
    expect(top.state).toEqual([{ user: 'u1', key: 'zone', value: `${WEEK}:up` }]);
  });

  it('warns of the demotion zone on Sunday evening, Vietnam time', () => {
    const sunday = new Date('2026-11-01T12:00:00Z'); // 19:00 in Vietnam
    expect(decide([person({ dense: true, kinds: only, day: '2026-11-01', time: '19:00' })], group(0), [], sunday).sends.map((send) => send.key)).toEqual(
      ['league_down'],
    );
    expect(keys(person({ dense: true, kinds: only }), group(0))).toEqual([]);
  });

  it('tells the week’s result once; in quiet hours it waits for the morning', () => {
    const result = { id: 'r1', tier: 4, rank: 2, outcome: 'up' };
    const quiet = decide([person({ dense: true, kinds: only, time: '23:30', leagueResult: result })], [], [], NOW);
    expect(quiet.sends).toEqual([]);
    expect(quiet.state).toEqual([]);
    const morning = decide([person({ dense: true, kinds: only, time: '08:00', leagueResult: result })], [], [], NOW);
    expect(morning.sends).toEqual([expect.objectContaining({ key: 'league_result', title: 'Bạn đã lên hạng' })]);
    expect(morning.state).toEqual([{ user: 'u1', key: 'result', value: 'r1' }]);
    expect(keys(person({ dense: true, kinds: only, time: '08:00', leagueResult: result, state: { result: 'r1' } }))).toEqual([]);
  });
});

describe('friends', () => {
  const only = { streak: false, league: false, reminder: false, social: true };

  it('tells when a friend passes this week, once the friend was behind', () => {
    const passed = decide(
      [person({ dense: true, kinds: only, state: { 'ahead:u2': `${WEEK}:me` } })],
      [],
      [{ kind: 'friend', user: 'u1', other: 'u2', nickname: 'Bob Fox', myXp: 100, otherXp: 140 }],
      NOW,
    );
    expect(passed.sends).toEqual([expect.objectContaining({ key: 'friend:u2', title: 'Bob Fox vừa vượt bạn' })]);
    expect(passed.state).toEqual([{ user: 'u1', key: 'ahead:u2', value: `${WEEK}:them` }]);
    // First seen already ahead: nothing to say.
    expect(
      decide([person({ dense: true, kinds: only })], [], [{ kind: 'friend', user: 'u1', other: 'u2', nickname: 'Bob', myXp: 1, otherXp: 9 }], NOW).sends,
    ).toEqual([]);
  });

  it('tells of a new challenge once', () => {
    const challenge = { kind: 'challenge' as const, user: 'u1', other: 'u2', nickname: 'Bob', id: 'c1' };
    const first = decide([person({ dense: true, kinds: only })], [], [challenge], NOW);
    expect(first.sends.map((send) => send.key)).toEqual(['challenge:c1']);
    expect(decide([person({ dense: true, kinds: only, state: { 'challenge:c1': 'seen' } })], [], [challenge], NOW).sends).toEqual([]);
  });
});

const fifteen = Array.from({ length: DAILY_LIMIT_DENSE }, (_, index) => `k${index}`);

describe('normal mode', () => {
  it('sends only the daily reminder and the 22:30 streak warning', () => {
    const result = { id: 'r1', tier: 4, rank: 2, outcome: 'up' };
    const challenge = { kind: 'challenge' as const, user: 'u1', other: 'u2', nickname: 'Bob', id: 'c1' };
    const busy = at('22:40', { sent: [], leagueResult: result });
    expect(decide([busy], [], [challenge], NOW).sends.map((send) => send.key)).toEqual(['streak_2230']);
    expect(keys(at('19:05'))).toEqual(['reminder']);
    expect(keys(at('21:10'))).toEqual([]);
  });

  it('never sends more than two a day', () => {
    expect(DAILY_LIMIT_NORMAL).toBe(2);
    expect(keys(at('22:40', { sent: ['reminder', 'streak_2230'] }))).toEqual([]);
    expect(keys(at('22:40', { sent: ['reminder'] }))).toEqual(['streak_2230']);
  });
});

describe('one per run', () => {
  it('picks the highest priority', () => {
    const near = progress({ reviews: 24, newWords: 10, practice: 20 });
    expect(keys(at('20:05', { dense: true, goalProgress: near }))).toEqual(['streak_2000']);
    expect(keys(at('17:00', { dense: true, goalProgress: near }))).toEqual(['goal_almost']);
  });
});

describe('gap', () => {
  it('waits 45 minutes after the last send', () => {
    expect(keys(at('20:05', { dense: true, lastSentAt: minutesAgo(44) }))).toEqual([]);
    expect(keys(at('20:05', { dense: true, lastSentAt: minutesAgo(45) }))).toHaveLength(1);
  });
});

describe('dense limit', () => {
  it('stops at fifteen', () => {
    expect(keys(at('20:05', { dense: true, sent: fifteen.slice(1) }))).toHaveLength(1);
    expect(keys(at('20:05', { dense: true, sent: fifteen }))).toEqual([]);
  });
});

describe('late timer', () => {
  it('sends only the latest streak milestone and remembers the rest', () => {
    const decision = decide([at('21:40', { dense: true })], [], [], NOW);
    expect(decision.sends.map((send) => send.key)).toEqual(['streak_2130']);
    expect(decision.state).toContainEqual({ user: 'u1', key: 'streak_passed', value: '2026-10-29:2130' });
    const later = at('21:50', { dense: true, state: { streak_passed: '2026-10-29:2130' }, lastSentAt: minutesAgo(60) });
    expect(keys(later)).not.toContain('streak_1800');
    expect(keys(later)).not.toContain('streak_2000');
    expect(keys(later)).not.toContain('streak_2130');
  });

  it('ignores a milestone remembered on an earlier day', () => {
    expect(keys(at('21:40', { dense: true, state: { streak_passed: '2026-10-28:2330' } }))).toEqual(['streak_2130']);
  });
});

describe('goals', () => {
  const only = { streak: false, league: false, reminder: true, social: false };

  it('goal_almost from 80%, goal_half under 50% after 15:00, nothing once met', () => {
    const near = progress({ reviews: 24, newWords: 10, practice: 20 });
    const [almost] = decide([at('16:00', { dense: true, kinds: only, goalProgress: near })], [], [], NOW).sends;
    expect(almost?.key).toBe('goal_almost');
    expect(almost?.body).toContain('6');
    expect(keys(at('15:10', { dense: true, kinds: only }))).toEqual(['goal_half']);
    expect(keys(at('14:50', { dense: true, kinds: only }))).not.toContain('goal_half');
    expect(keys(at('16:00', { dense: true, goalProgress: near, metToday: true }))).toEqual([]);
    expect(keys(at('13:00', { dense: true, metToday: true }))).toEqual([]);
  });

  it('dense_noon asks someone who has done nothing since noon', () => {
    expect(keys(at('12:05', { dense: true, kinds: only }))).toEqual(['dense_noon']);
    expect(keys(at('11:55', { dense: true, kinds: only }))).toEqual([]);
    expect(keys(at('12:05', { dense: true, kinds: only, goalProgress: progress({ reviews: 1 }) }))).toEqual([]);
  });
});

describe('goalPercent', () => {
  it('counts only goals above zero, each capped at one', () => {
    expect(goalPercent(progress({ newGoal: 0, reviewGoal: 0, practiceGoal: 0 }))).toEqual({ percent: 100, left: 0 });
    expect(goalPercent(progress({ reviews: 15, newGoal: 0, practiceGoal: 0 }))).toEqual({ percent: 50, left: 15 });
    expect(goalPercent(progress({ newWords: 99 }))).toEqual({ percent: 33, left: 50 });
  });
});

describe('dense_due', () => {
  const only = { streak: false, league: false, reminder: true, social: false };
  const run = (overrides: Partial<Candidate>) => decide([at('10:00', { dense: true, kinds: only, ...overrides })], [], [], NOW);

  it('first run of the day only sets the baseline; +10 sends; at most two a day; drops follow the count down', () => {
    const first = run({ due: 40 });
    expect(first.sends.map((send) => send.key)).not.toContain('dense_due:1');
    expect(first.state).toContainEqual({ user: 'u1', key: 'due', value: '2026-10-29:40' });

    const jump = run({ due: 50, state: { due: '2026-10-29:40' } });
    expect(jump.sends.map((send) => send.key)).toEqual(['dense_due:1']);
    expect(jump.state).toContainEqual({ user: 'u1', key: 'due', value: '2026-10-29:50' });

    expect(run({ due: 50, state: { due: '2026-10-29:40' }, sent: ['dense_due:1'] }).sends.map((send) => send.key)).toEqual(['dense_due:2']);
    expect(
      run({ due: 60, state: { due: '2026-10-29:40' }, sent: ['dense_due:1', 'dense_due:2'] }).sends.map((send) => send.key),
    ).not.toContain('dense_due:3');

    const drop = run({ due: 30, state: { due: '2026-10-29:40' } });
    expect(drop.sends.map((send) => send.key)).toEqual([]);
    expect(drop.state).toContainEqual({ user: 'u1', key: 'due', value: '2026-10-29:30' });
  });

  it('keeps the baseline when the gap holds the reminder back', () => {
    const held = run({ due: 50, state: { due: '2026-10-29:40' }, lastSentAt: minutesAgo(10) });
    expect(held.sends).toEqual([]);
    expect(held.state.find((entry) => entry.key === 'due')).toBeUndefined();
  });
});

describe('dense_morning', () => {
  it('is the first allowed run after quiet hours, when words are due', () => {
    const only = { streak: false, league: false, reminder: true, social: false };
    expect(keys(at('07:05', { dense: true, kinds: only, due: 5 }))).toEqual(['dense_morning']);
    expect(keys(at('07:05', { dense: true, kinds: only, due: 0 }))).toEqual([]);
    expect(keys(at('10:00', { dense: true, kinds: only, due: 5 }))).not.toContain('dense_morning');
  });

  it('starts at 07:00 when quiet hours are off, not at midnight', () => {
    const only = { streak: false, league: false, reminder: true, social: false };
    const off = { dense: true, kinds: only, due: 5, quietFrom: '00:00', quietUntil: '00:00' };
    expect(keys(at('00:30', off))).not.toContain('dense_morning');
    expect(keys(at('07:10', off))).toEqual(['dense_morning']);
  });
});

describe('switches still gate', () => {
  it('streak and reminder switches apply in dense mode', () => {
    const off = { streak: false, league: true, reminder: true, social: true };
    expect(keys(at('22:40', { dense: true, kinds: off }))).not.toContainEqual(expect.stringMatching(/^streak_/));
    const noReminder = { streak: true, league: true, reminder: false, social: true };
    const all = keys(at('15:10', { dense: true, kinds: noReminder, due: 5 }));
    expect(all.filter((key) => /^(goal_|dense_|reminder)/.test(key))).toEqual([]);
  });
});

describe('golden', () => {
  it('is dropped, not delayed, when the gap blocks it', () => {
    const start = goldenHour('u1', '2026-10-29');
    const before = `${String(start - 1).padStart(2, '0')}:50`;
    const only = { streak: false, league: false, reminder: false, social: true };
    const blocked = decide([at(before, { dense: true, kinds: only, goldenHourOn: true, lastSentAt: minutesAgo(10) })], [], [], NOW);
    expect(blocked.sends).toEqual([]);
    expect(blocked.state).toEqual([]);
  });
});
