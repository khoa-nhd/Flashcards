/**
 * The reads that survive a lost connection.
 *
 * Most of what a page shows is read once and then only changed by a write, so
 * the last answer this device saw is still worth showing when the server
 * cannot be reached. Wrapping those reads keeps that in one place: every
 * successful read is kept on the device, and a read that fails because the
 * server cannot be reached — and only then — is answered from what was kept.
 *
 * Two kinds of copy are kept apart. Some answers depend on the reviewer's own
 * day (what is due, today's goal, weak words as of now): for those, only a copy
 * from today is used, so yesterday's "today" is never shown as today's. The
 * rest — settings, the library, a word, practice history — keep for a week.
 *
 * Nothing here can decide what is due or change any data: the queue and the
 * vocabulary have their own, stricter handling.
 */
import { ApiError, type AppApi } from '../api-client.js';
import type { LocalStore } from './storage.js';

/** Bumped when the shape of a stored read changes, so an old copy is never served. */
const READ_CACHE_VERSION = 2;
/** The longest a day-independent copy is served. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The longest a copy is shown straight away, before the fresh answer arrives. */
const PEEK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Every wrapped read and whether it depends on the reviewer's own day (so only
 * a copy from today is used). The game pages are day-scoped too: a league or a
 * shop from yesterday is not what is true now.
 */
const READS: Record<string, boolean> = {
  fetchSettings: true,
  fetchScheduler: true,
  fetchSimulation: true,
  fetchAnalytics: true,
  fetchWeakWords: true,
  fetchPlan: true,
  fetchReviewDays: true,
  fetchLeague: true,
  fetchFriends: true,
  fetchShop: true,
  fetchCollection: true,
  fetchProfile: true,
  fetchLibrary: false,
  fetchPracticeHistory: false,
  fetchPracticeMastery: false,
  fetchEntry: false,
  fetchTrash: false,
};

interface CachedRead {
  version: number;
  /** When it was stored. */
  at: number;
  /** The device's own day when it was stored, `YYYY-MM-DD`. */
  day: string;
  value: unknown;
}

/** The device's own calendar day, not the account's: it only has to be stable across a reload. */
function localDay(at: number): string {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Whether the failure means the server was never reached. */
function unreachable(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === null;
}

export interface CachedReadsOptions {
  store: LocalStore;
  /** The signed-in account's id; copies from one account are never shown to another. */
  accountId: string;
  now?: () => number;
}

/**
 * Returns the same API with its read-only methods backed by this device's
 * copies. Writes, the queue and the vocabulary are passed through untouched.
 */
export function withCachedReads(api: AppApi, options: CachedReadsOptions): AppApi {
  const { store, accountId } = options;
  const now = options.now ?? Date.now;

  const keyFor = (name: string, args: unknown[]): string =>
    `${accountId}:read:${name}:${args.length === 0 ? '' : JSON.stringify(args)}`;

  const keep = (name: string, args: unknown[], value: unknown): void => {
    const record: CachedRead = { version: READ_CACHE_VERSION, at: now(), day: localDay(now()), value };
    void store.kv.put(keyFor(name, args), record).catch(() => undefined);
  };

  const recall = async <T>(
    name: string,
    args: unknown[],
    dayScoped: boolean,
    maxAge: number = MAX_AGE_MS,
  ): Promise<T | null> => {
    const record = await store.kv.get<CachedRead>(keyFor(name, args)).catch(() => null);
    if (record === null || record.version !== READ_CACHE_VERSION) return null;
    if (dayScoped && record.day !== localDay(now())) return null;
    if (now() - record.at > maxAge) return null;
    return record.value as T;
  };

  const read = <T>(name: string, args: unknown[], run: () => Promise<T>): Promise<T> => {
    const dayScoped = READS[name] ?? true;
    return run()
      .then((value) => {
        keep(name, args, value);
        return value;
      })
      .catch(async (error: unknown) => {
        if (!unreachable(error)) throw error;
        const remembered = await recall<T>(name, args, dayScoped);
        if (remembered === null) throw error;
        return remembered;
      });
  };

  return {
    ...api,
    peek: <T>(method: string, args: unknown[] = []): Promise<T | null> => {
      const dayScoped = READS[method];
      if (dayScoped === undefined) return Promise.resolve(null);
      return recall<T>(method, args, dayScoped, PEEK_MAX_AGE_MS);
    },
    fetchSettings: () => read('fetchSettings', [], () => api.fetchSettings()),
    fetchScheduler: () => read('fetchScheduler', [], () => api.fetchScheduler()),
    fetchSimulation: (retention?: number) =>
      read('fetchSimulation', [retention ?? null], () => api.fetchSimulation(retention)),
    fetchAnalytics: () => read('fetchAnalytics', [], () => api.fetchAnalytics()),
    fetchWeakWords: () => read('fetchWeakWords', [], () => api.fetchWeakWords()),
    fetchPlan: () => read('fetchPlan', [], () => api.fetchPlan()),
    fetchReviewDays: (from, to) => read('fetchReviewDays', [from, to], () => api.fetchReviewDays(from, to)),
    fetchLeague: () => read('fetchLeague', [], () => api.fetchLeague()),
    fetchFriends: () => read('fetchFriends', [], () => api.fetchFriends()),
    fetchShop: () => read('fetchShop', [], () => api.fetchShop()),
    fetchCollection: () => read('fetchCollection', [], () => api.fetchCollection()),
    fetchProfile: (nickname) => read('fetchProfile', [nickname], () => api.fetchProfile(nickname)),
    fetchLibrary: () => read('fetchLibrary', [], () => api.fetchLibrary()),
    fetchPracticeHistory: (since) => read('fetchPracticeHistory', [since], () => api.fetchPracticeHistory(since)),
    fetchPracticeMastery: (id) => read('fetchPracticeMastery', [id], () => api.fetchPracticeMastery(id)),
    fetchEntry: (id) => read('fetchEntry', [id], () => api.fetchEntry(id)),
    fetchTrash: () => read('fetchTrash', [], () => api.fetchTrash()),
  };
}
