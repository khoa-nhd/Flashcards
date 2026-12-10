// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useRemote } from '../../src/hooks/useRemote.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useRemote with a copy to show first', () => {
  it('shows the copy, then the fresh answer', async () => {
    const copy = deferred<string | null>();
    const fresh = deferred<string>();
    const load = () => fresh.promise;
    const peek = () => copy.promise;
    const { result } = renderHook(() => useRemote(load, 'failed', { peek }));
    expect(result.current.status).toBe('loading');
    await act(async () => copy.resolve('old'));
    expect(result.current).toMatchObject({ status: 'ready', data: 'old', refreshing: true });
    await act(async () => fresh.resolve('new'));
    expect(result.current).toMatchObject({ status: 'ready', data: 'new', refreshing: false });
  });

  it('a late copy never replaces a fresh answer', async () => {
    const copy = deferred<string | null>();
    const fresh = deferred<string>();
    const load = () => fresh.promise;
    const peek = () => copy.promise;
    const { result } = renderHook(() => useRemote(load, 'failed', { peek }));
    await act(async () => fresh.resolve('new'));
    await act(async () => copy.resolve('old'));
    expect(result.current).toMatchObject({ status: 'ready', data: 'new', refreshing: false });
  });

  it('a failed refresh keeps the copy on screen', async () => {
    const fresh = deferred<string>();
    const load = () => fresh.promise;
    const peek = () => Promise.resolve<string | null>('old');
    const { result } = renderHook(() => useRemote(load, 'failed', { peek }));
    await waitFor(() => expect(result.current.data).toBe('old'));
    await act(async () => fresh.reject(new Error('down')));
    expect(result.current).toMatchObject({ status: 'ready', data: 'old', refreshing: false });
  });

  it('without a copy it still goes loading, then ready', async () => {
    const fresh = deferred<string>();
    const load = () => fresh.promise;
    const peek = () => Promise.resolve<string | null>(null);
    const { result } = renderHook(() => useRemote(load, 'failed', { peek }));
    expect(result.current.status).toBe('loading');
    await act(async () => fresh.resolve('new'));
    expect(result.current).toMatchObject({ status: 'ready', data: 'new', refreshing: false });
  });

  it('a failed load for a new target never leaves the previous target on screen', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    let load = () => first.promise;
    const { result, rerender } = renderHook(() => useRemote(load, 'failed', { peek: () => Promise.resolve<string | null>(null) }));
    await act(async () => first.resolve('B'));
    expect(result.current.data).toBe('B');
    load = () => second.promise;
    rerender();
    await act(async () => second.reject(new Error('gone')));
    expect(result.current).toMatchObject({ status: 'failed', data: null });
  });

  it('a save adopted while the first read is in flight is not overwritten by it', async () => {
    const fresh = deferred<string>();
    const load = () => fresh.promise;
    const peek = () => Promise.resolve<string | null>('old');
    const { result } = renderHook(() => useRemote(load, 'failed', { peek }));
    await waitFor(() => expect(result.current.data).toBe('old'));
    act(() => result.current.adopt('saved'));
    await act(async () => fresh.resolve('stale read'));
    expect(result.current).toMatchObject({ data: 'saved', refreshing: false });
  });
});
