import { useCallback, useEffect, useState } from 'react';
import { ApiError, type AppApi } from '../lib/api-client.js';

export type Remote<T> =
  | { status: 'loading'; data: null; error: null }
  | { status: 'ready'; data: T; error: null }
  | { status: 'failed'; data: null; error: string };

/** The `peek` option for a read that the cached API keeps a copy of; nothing where there is no cache. */
export function peekRead<T>(api: AppApi, method: string, args: unknown[] = []): () => Promise<T | null> {
  return () => api.peek?.<T>(method, args) ?? Promise.resolve(null);
}

export interface RemoteOptions<T> {
  /** This device's last copy, if any. Shown at once while the fresh answer loads. */
  peek?: () => Promise<T | null>;
}

/**
 * Loads something once when the component appears, and again on `reload`.
 * `load` must keep its identity between renders (an API method does). A reload
 * keeps what is on screen until the new answer arrives. `adopt` puts an answer
 * that arrived another way (a save, say) on screen without another request.
 *
 * With `peek`, a copy kept from last time is on screen at once (`refreshing`
 * is true) and is replaced when the fresh answer arrives. A copy that comes
 * back after the fresh answer is dropped, and a failed refresh leaves the copy.
 */
export function useRemote<T>(
  load: () => Promise<T>,
  fallbackMessage: string,
  options: RemoteOptions<T> = {},
): Remote<T> & { refreshing: boolean; reload(): void; adopt(data: T): void } {
  const [state, setState] = useState<Remote<T>>({ status: 'loading', data: null, error: null });
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const peek = options.peek;

  useEffect(() => {
    let current = true;
    let fresh = false;
    if (peek !== undefined && attempt === 0) {
      peek()
        .then((copy) => {
          if (!current || fresh || copy === null) return;
          setState({ status: 'ready', data: copy, error: null });
          setRefreshing(true);
        })
        .catch(() => undefined);
    }
    load()
      .then((data) => {
        if (!current) return;
        fresh = true;
        setState({ status: 'ready', data, error: null });
        setRefreshing(false);
      })
      .catch((cause: unknown) => {
        if (!current) return;
        fresh = true;
        setRefreshing(false);
        // A copy already on screen stays: a failed refresh is not a reason to blank the page.
        setState((previous) =>
          previous.status === 'ready' && attempt === 0
            ? previous
            : { status: 'failed', data: null, error: cause instanceof ApiError ? cause.message : fallbackMessage },
        );
      });
    return () => {
      current = false;
    };
    // `peek` is a fresh closure each render; only the first attempt reads the copy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, fallbackMessage, attempt]);

  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  const adopt = useCallback((data: T) => setState({ status: 'ready', data, error: null }), []);
  return { ...state, refreshing, reload, adopt };
}
