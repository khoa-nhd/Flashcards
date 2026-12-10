import { describe, expect, it } from 'vitest';
import type { PvpMatch } from '../../shared/api.js';
import { mergeLive } from '../../shared/pvp-live.js';

const view = (): PvpMatch => ({
  id: 'm1',
  mode: 'ranked',
  side: 'a',
  version: 3,
  live: true,
  now: 1000,
  endsAt: 121_000,
  me: { nickname: 'Me', rating: 1000, hp: 100, correct: 0, wrong: 0, lockedUntil: 0, skill: null },
  them: { nickname: 'Them', rating: 1000, hp: 100, correct: 0 },
  question: { index: 0, direction: 'en-vi', prompt: 'cat', options: ['a', 'b', 'c', 'd'] },
  last: null,
  finished: false,
  result: null,
  reason: null,
  reward: null,
  words: [],
});

const state = (patch: Record<string, unknown> = {}) => ({
  a: { hp: 100, at: 0, correct: 0 },
  b: { hp: 85, at: 1, correct: 1 },
  finished: false,
  endsAt: 121_000,
  ...patch,
});

describe('following a duel live', () => {
  it('takes the opponent’s health from a newer row', () => {
    const merged = mergeLive(view(), 3, { version: 4, state: state(), finished_at: null }, 'a');
    expect(merged?.view.them).toMatchObject({ hp: 85, correct: 1 });
    expect(merged?.version).toBe(4);
  });

  it('reads the sides the other way round for the second player', () => {
    const merged = mergeLive(view(), 3, { version: 4, state: state(), finished_at: null }, 'b');
    expect(merged?.view.them.hp).toBe(100);
    expect(merged?.view.me.hp).toBe(85);
  });

  it('ignores an older or equal row', () => {
    expect(mergeLive(view(), 3, { version: 3, state: state(), finished_at: null }, 'a')).toBeNull();
    expect(mergeLive(view(), 3, { version: 2, state: state(), finished_at: null }, 'a')).toBeNull();
  });

  it('ignores a row it cannot read', () => {
    expect(mergeLive(view(), 3, { version: 4, state: { nonsense: true }, finished_at: null }, 'a')).toBeNull();
  });

  it('marks the match finished, leaving the result to the server', () => {
    const merged = mergeLive(view(), 3, { version: 4, state: state({ finished: true }), finished_at: '2026-12-10T00:00:00Z' }, 'a');
    expect(merged?.view.finished).toBe(true);
    expect(merged?.view.result).toBeNull();
    expect(merged?.view.question).not.toBeNull();
  });
});
