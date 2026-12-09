/**
 * Who to remind of what (docs/gamification-plan.md, phase 4). Pure: the
 * timer's run reads what the database says, this decides, and the server
 * claims and sends. Every time here is in the account's own zone, except the
 * league's Sunday evening, which is Vietnam's like the league itself.
 */
import type { IsoDate } from './dates.js';
import { goldenHour } from './gamification/economy.js';
import { GROUP_SIZE, MOVING, TIERS, botXp, groupBots, leagueWeekOf, rankStandings } from './gamification/league.js';

/** At most this many reminders a day: two normally, more when the account asked for dense reminders. */
export const DAILY_LIMIT_NORMAL = 2;
export const DAILY_LIMIT_DENSE = 15;
/** Two reminders to one person are always at least this far apart. */
export const MIN_GAP_MINUTES = 45;
/** The streak reminders of dense mode, in the account's own time. Normal mode keeps only 22:30. */
export const DENSE_STREAK_TIMES = ['18:00', '20:00', '21:30', '22:30', '23:30'] as const;
/** Words newly due that earn a "more words are due" reminder, and how many of those a day. */
export const DUE_JUMP = 10;
export const DUE_JUMPS_PER_DAY = 2;
/** What to send first when several are wanted at once, as key prefixes. */
export const PRIORITY: readonly string[] = [
  'streak_',
  'goal_almost',
  'reminder',
  'challenge:',
  'league_',
  'golden',
  'goal_half',
  'dense_due:',
  'dense_noon',
  'dense_morning',
  'friend:',
];
/** How long after the chosen time the daily reminder may still go: a late timer still reminds. */
export const REMINDER_WINDOW_MINUTES = 120;
/** How long before the golden hour its reminder goes. */
export const GOLDEN_LEAD_MINUTES = 20;
/** The league's Sunday-evening warning, in Vietnam's time. */
export const DEMOTION_WARNING_FROM = '18:00';

/** Today's progress and goals, as the database counts them. */
export interface GoalProgress {
  newWords: number;
  reviews: number;
  practice: number;
  newGoal: number;
  reviewGoal: number;
  practiceGoal: number;
}

/** How far along today's goals are (each goal counts at most once), and how much is still missing. */
export function goalPercent(progress: GoalProgress): { percent: number; left: number } {
  const pairs: Array<[number, number]> = [
    [progress.newWords, progress.newGoal],
    [progress.reviews, progress.reviewGoal],
    [progress.practice, progress.practiceGoal],
  ];
  const set = pairs.filter(([, goal]) => goal > 0);
  if (set.length === 0) return { percent: 100, left: 0 };
  const ratio = set.reduce((sum, [done, goal]) => sum + Math.min(1, done / goal), 0) / set.length;
  return { percent: Math.floor(ratio * 100 + 1e-9), left: set.reduce((sum, [done, goal]) => sum + Math.max(0, goal - done), 0) };
}

export interface Candidate {
  user: string;
  timeZone: string;
  language: 'vi' | 'en';
  day: IsoDate;
  /** The account's own time of day, HH:MM(:SS). */
  time: string;
  kinds: { streak: boolean; league: boolean; reminder: boolean; social: boolean };
  reminderAt: string;
  quietFrom: string;
  quietUntil: string;
  metToday: boolean;
  streakAlive: boolean;
  due: number;
  /** Reminders already sent today. */
  sent: readonly string[];
  /** What the timer remembered from before. */
  state: Readonly<Record<string, string>>;
  /** The latest league result, if one came in the last two days. */
  leagueResult: { id: string; tier: number; rank: number; outcome: string } | null;
  /** Whether the admin left the golden hour on. */
  goldenHourOn: boolean;
  /** Whether the account asked for dense reminders. */
  dense: boolean;
  goalProgress: GoalProgress;
  /** When the last reminder went to this person, on any day (ISO). */
  lastSentAt: string | null;
}

export interface LeagueMember {
  group: string;
  tier: number;
  createdAt: string;
  user: string;
  xp: number;
  joinedAt: string;
}

export type Social =
  | { kind: 'friend'; user: string; other: string; nickname: string | null; myXp: number; otherXp: number }
  | { kind: 'challenge'; user: string; other: string; nickname: string | null; id: string };

export interface Reminder {
  user: string;
  day: IsoDate;
  key: string;
  title: string;
  body: string;
  url: string;
}

export interface Decision {
  sends: Reminder[];
  state: Array<{ user: string; key: string; value: string }>;
}

const minutes = (time: string) => {
  const [hours, mins] = time.split(':').map(Number);
  return (hours ?? 0) * 60 + (mins ?? 0);
};

/** Whether a time of day falls in the quiet hours, which may run over midnight. */
export function isQuiet(time: string, from: string, until: string): boolean {
  const at = minutes(time);
  const start = minutes(from);
  const end = minutes(until);
  if (start === end) return false;
  return start < end ? at >= start && at < end : at >= start || at < end;
}

const pick = (language: 'vi' | 'en', en: string, vi: string) => (language === 'en' ? en : vi);

/** Where each real member of a group stands now, rivals counted as the league page counts them. */
export function zonesNow(members: readonly LeagueMember[], now: Date): Map<string, 'up' | 'down' | 'stay'> {
  const zones = new Map<string, 'up' | 'down' | 'stay'>();
  const groups = new Map<string, LeagueMember[]>();
  for (const member of members) groups.set(member.group, [...(groups.get(member.group) ?? []), member]);
  const week = leagueWeekOf(now);
  for (const [id, group] of groups) {
    const { tier, createdAt } = group[0]!;
    const bots = groupBots(id, tier, group.length);
    const ranked = rankStandings([
      ...group.map((member) => ({ id: member.user, xp: member.xp, joinedAt: member.joinedAt })),
      ...bots.map((bot) => ({ id: `bot:${bot.seat}`, xp: botXp(bot, week, now), joinedAt: createdAt })),
    ]);
    const size = Math.max(GROUP_SIZE, ranked.length);
    for (const standing of ranked) {
      if (standing.id.startsWith('bot:')) continue;
      const zone = standing.rank <= MOVING && tier < TIERS ? 'up' : standing.rank > size - MOVING && tier > 1 ? 'down' : 'stay';
      zones.set(standing.id, zone);
    }
  }
  return zones;
}

/** Decides one timer run's reminders, and what to remember for the next. */
export function decide(candidates: readonly Candidate[], league: readonly LeagueMember[], social: readonly Social[], now: Date): Decision {
  const decision: Decision = { sends: [], state: [] };
  const zones = zonesNow(league, now);
  const week = leagueWeekOf(now);
  const vietnam = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(vietnam.formatToParts(now).map((part) => [part.type, part.value]));
  const sundayEvening = parts.weekday === 'Sun' && minutes(`${parts.hour}:${parts.minute}`) >= minutes(DEMOTION_WARNING_FROM);

  for (const person of candidates) {
    const { user, day, language: lang } = person;
    const at = minutes(person.time);
    const wanted: Reminder[] = [];
    const want = (key: string, title: string, body: string, url: string) => {
      if (!person.sent.includes(key)) wanted.push({ user, day, key, title, body, url });
    };
    const remember = (key: string, value: string) => {
      if (person.state[key] !== value) decision.state.push({ user, key, value });
    };
    /** Remembered only once its reminder goes (or is not wanted), so quiet hours delay it rather than drop it. */
    const once: Array<{ key: string; state: string; value: string; wanted: boolean }> = [];

    const { percent, left } = goalPercent(person.goalProgress);
    const done = person.goalProgress.newWords + person.goalProgress.reviews + person.goalProgress.practice;
    const stamp = (milestone: string) => milestone.replace(':', '');

    // The streak, before the day is over. Normal mode keeps only the last warning; dense mode has five.
    if (person.kinds.streak && person.streakAlive && !person.metToday) {
      if (!person.dense) {
        if (at >= minutes('22:30')) {
          want(
            'streak_2230',
            pick(lang, 'Your streak ends at midnight', 'Chuỗi ngày sắp đứt'),
            pick(lang, 'A few reviews keep it going.', 'Ôn vài từ trước nửa đêm để giữ chuỗi.'),
            '/review',
          );
        }
      } else {
        // A late run sends only the latest milestone; the earlier ones have passed.
        const latest = [...DENSE_STREAK_TIMES].reverse().find((milestone) => at >= minutes(milestone));
        const [passedDay, passed] = (person.state.streak_passed ?? '').split(':');
        if (latest !== undefined && !(passedDay === day && Number(passed) >= Number(stamp(latest)))) {
          const text: Record<string, [string, string, string, string]> = {
            '18:00': ['Keep your streak', 'Today’s goals are not met yet.', 'Giữ chuỗi ngày nhé', 'Hôm nay bạn chưa đạt mục tiêu.'],
            '20:00': ['Your streak needs you', 'Today’s goals are not met yet.', 'Chuỗi ngày đang chờ bạn', 'Hôm nay bạn chưa đạt mục tiêu.'],
            '21:30': ['Two hours to keep your streak', 'A few reviews are enough.', 'Còn ít giờ để giữ chuỗi', 'Ôn vài từ là đủ.'],
            '22:30': ['Your streak ends at midnight', 'A few reviews keep it going.', 'Chuỗi ngày sắp đứt', 'Ôn vài từ trước nửa đêm để giữ chuỗi.'],
            '23:30': ['Last call for your streak', 'Thirty minutes left.', 'Sắp hết ngày rồi', 'Còn 30 phút để giữ chuỗi.'],
          };
          const [titleEn, bodyEn, titleVi, bodyVi] = text[latest]!;
          want(`streak_${stamp(latest)}`, pick(lang, titleEn, titleVi), pick(lang, bodyEn, bodyVi), '/review');
        }
      }
    }

    // The daily reminder at the chosen time.
    const from = minutes(person.reminderAt);
    if (person.kinds.reminder && !person.metToday && person.due > 0 && at >= from && at < from + REMINDER_WINDOW_MINUTES) {
      want(
        'reminder',
        pick(lang, 'Time to review', 'Đến giờ ôn bài'),
        pick(lang, `${person.due} ${person.due === 1 ? 'word is' : 'words are'} waiting.`, `${person.due} từ đang chờ bạn ôn.`),
        '/review',
      );
    }

    // Dense mode: the goals, the morning, the noon, and words falling due.
    if (person.dense && person.kinds.reminder && !person.metToday) {
      if (percent >= 80 && left > 0) {
        want(
          'goal_almost',
          pick(lang, 'Almost there', 'Gần đạt mục tiêu rồi'),
          pick(lang, `Only ${left} more to reach today’s goals.`, `Chỉ còn ${left} nữa là đạt mục tiêu hôm nay.`),
          '/review',
        );
      } else if (percent < 50 && at >= minutes('15:00')) {
        want(
          'goal_half',
          pick(lang, 'Today’s goals are waiting', 'Mục tiêu hôm nay đang chờ'),
          pick(lang, `Only ${percent}% of today’s goals so far.`, `Mới được ${percent}% mục tiêu hôm nay.`),
          '/review',
        );
      }
      if (done === 0 && at >= minutes('12:00')) {
        want(
          'dense_noon',
          pick(lang, 'No reviews yet today', 'Chưa ôn từ nào hôm nay'),
          pick(lang, 'A short session gets you started.', 'Ôn một chút để bắt đầu nhé.'),
          '/review',
        );
      }
    }
    if (person.dense && person.kinds.reminder && person.due > 0) {
      // With quiet hours off there is no morning edge: the window starts at 07:00.
      const morning = person.quietFrom === person.quietUntil ? minutes('07:00') : minutes(person.quietUntil);
      const since = (at - morning + 1440) % 1440;
      if (since < REMINDER_WINDOW_MINUTES) {
        want(
          'dense_morning',
          pick(lang, 'Good morning', 'Chào buổi sáng'),
          pick(lang, `${person.due} ${person.due === 1 ? 'word is' : 'words are'} due today.`, `Hôm nay có ${person.due} từ cần ôn.`),
          '/review',
        );
      }
    }
    // The count of due words, remembered per day: the first run sets it, a rise of ten is news, a fall lowers it.
    let dueMark: string | null = null;
    if (person.dense && person.kinds.reminder) {
      const [markDay, markValue] = (person.state.due ?? '').split(':');
      const current = `${day}:${person.due}`;
      if (markDay !== day || markValue === undefined) remember('due', current);
      else {
        const base = Number(markValue);
        const jumps = person.sent.filter((key) => key.startsWith('dense_due:')).length;
        if (person.due < base) remember('due', current);
        else if (person.due - base >= DUE_JUMP && jumps < DUE_JUMPS_PER_DAY) {
          dueMark = current;
          want(
            `dense_due:${jumps + 1}`,
            pick(lang, 'More words are due', 'Có thêm từ đến hạn'),
            pick(lang, `${person.due - base} more words just came due.`, `Thêm ${person.due - base} từ vừa đến hạn ôn.`),
            '/review',
          );
        }
      }
    }

    // The golden hour, just before it starts. Not delayed: if the gap holds it back, it is simply dropped.
    if (person.dense && person.kinds.social && person.goldenHourOn) {
      const start = goldenHour(user, day) * 60;
      if (start - at > 0 && start - at <= GOLDEN_LEAD_MINUTES) {
        want(
          'golden',
          pick(lang, 'Golden hour is about to start', 'Sắp đến giờ vàng'),
          pick(lang, `Double XP from ${start / 60}:00 for an hour.`, `x2 XP từ ${start / 60}:00 trong một giờ.`),
          '/review',
        );
      }
    }

    // The league: pushed out of the promotion zone, near the bottom on Sunday evening, the week's result.
    const zone = zones.get(user);
    if (zone !== undefined) {
      const before = person.state.zone;
      if (person.dense && person.kinds.league && before === `${week}:up` && zone !== 'up') {
        want(
          'league_overtaken',
          pick(lang, 'You were pushed out of the promotion zone', 'Bạn vừa bị đẩy khỏi vùng lên hạng'),
          pick(lang, 'A little XP gets you back in.', 'Thêm chút XP để quay lại.'),
          '/league',
        );
      }
      if (person.dense && person.kinds.league && sundayEvening && zone === 'down') {
        want(
          'league_down',
          pick(lang, 'The week ends tonight', 'Tuần đấu kết thúc tối nay'),
          pick(lang, 'You are in the demotion zone.', 'Bạn đang ở vùng xuống hạng.'),
          '/league',
        );
      }
      remember('zone', `${week}:${zone}`);
    }
    const result = person.leagueResult;
    if (result !== null && person.state.result !== result.id) {
      once.push({ key: 'league_result', state: 'result', value: result.id, wanted: person.dense && person.kinds.league });
      if (person.dense && person.kinds.league) {
        const title =
          result.outcome === 'up'
            ? pick(lang, 'Promoted', 'Bạn đã lên hạng')
            : result.outcome === 'down'
              ? pick(lang, 'A new week, a new league', 'Tuần mới, hạng mới')
              : pick(lang, 'The week is over', 'Tuần đấu đã kết thúc');
        want('league_result', title, pick(lang, `You finished #${result.rank}.`, `Bạn về hạng ${result.rank} trong nhóm.`), '/league');
      }
    }

    // Friends.
    for (const entry of social) {
      if (entry.user !== user) continue;
      const name = entry.nickname ?? pick(lang, 'A friend', 'Một người bạn');
      if (entry.kind === 'friend') {
        const ahead = entry.otherXp > entry.myXp ? 'them' : 'me';
        const key = `ahead:${entry.other}`;
        if (person.dense && person.kinds.social && person.state[key] === `${week}:me` && ahead === 'them') {
          want(
            `friend:${entry.other}`,
            pick(lang, `${name} passed you`, `${name} vừa vượt bạn`),
            pick(lang, 'Win this week back.', 'Giành lại vị trí tuần này nhé.'),
            '/friends',
          );
        }
        remember(key, `${week}:${ahead}`);
      } else {
        const key = `challenge:${entry.id}`;
        if (person.state[key] === undefined) {
          once.push({ key, state: key, value: 'seen', wanted: person.dense && person.kinds.social });
          if (person.dense && person.kinds.social)
            want(
              key,
              pick(lang, `${name} challenged you`, `${name} thách đấu bạn`),
              pick(lang, 'Most XP this week wins.', 'Ai nhiều XP hơn trong tuần sẽ thắng.'),
              '/friends',
            );
        }
      }
    }

    // Quiet hours, the gap and the daily limit decide whether anything may go now; then the first by priority.
    const gapped = person.lastSentAt !== null && now.getTime() - new Date(person.lastSentAt).getTime() < MIN_GAP_MINUTES * 60_000;
    const limit = person.dense ? DAILY_LIMIT_DENSE : DAILY_LIMIT_NORMAL;
    const rank = (key: string) => {
      const found = PRIORITY.findIndex((prefix) => key.startsWith(prefix));
      return found === -1 ? PRIORITY.length : found;
    };
    const open = !isQuiet(person.time, person.quietFrom, person.quietUntil) && !gapped && person.sent.length < limit;
    const chosen = open ? [...wanted].sort((a, b) => rank(a.key) - rank(b.key))[0] : undefined;
    const going = chosen === undefined ? [] : [chosen];
    decision.sends.push(...going);
    if (chosen?.key.startsWith('streak_') && person.dense) remember('streak_passed', `${day}:${chosen.key.slice('streak_'.length)}`);
    if (chosen?.key.startsWith('dense_due:') && dueMark !== null) remember('due', dueMark);
    for (const entry of once) {
      if (!entry.wanted || going.some((send) => send.key === entry.key)) remember(entry.state, entry.value);
    }
  }
  return decision;
}
