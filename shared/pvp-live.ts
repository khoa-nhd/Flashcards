/**
 * Following a duel live. The browser listens to its match's row (Supabase
 * Realtime) and folds what it carries into the view the server last rendered.
 * Only what is plain in the row moves: health, progress, the clock and the
 * end. The question, the last answer, the reward and the words stay as the
 * server rendered them — the server is the referee.
 */
import { z } from 'zod';
import type { PvpMatch } from './api.js';

/** A row of `pvp_matches` as Realtime sends it. */
export interface LiveRow {
  version: number;
  state: unknown;
  finished_at: string | null;
}

const playerSchema = z.object({ hp: z.number(), correct: z.number() });
/** The least of a match's state this needs to read; anything else in it is left alone. */
const liveStateSchema = z.object({ a: playerSchema, b: playerSchema, finished: z.boolean(), endsAt: z.number() });

/**
 * The view with the row's changes, or null when the row is no newer than the
 * view (an event that arrived after a later reply) or cannot be read.
 */
export function mergeLive(view: PvpMatch, version: number, row: LiveRow, side: 'a' | 'b'): { view: PvpMatch; version: number } | null {
  if (!Number.isInteger(row.version) || row.version <= version) return null;
  const parsed = liveStateSchema.safeParse(row.state);
  if (!parsed.success) return null;
  const state = parsed.data;
  const mine = state[side];
  const theirs = state[side === 'a' ? 'b' : 'a'];
  return {
    version: row.version,
    view: {
      ...view,
      version: row.version,
      endsAt: state.endsAt,
      finished: view.finished || state.finished,
      me: { ...view.me, hp: mine.hp, correct: mine.correct },
      them: { ...view.them, hp: theirs.hp, correct: theirs.correct },
    },
  };
}
