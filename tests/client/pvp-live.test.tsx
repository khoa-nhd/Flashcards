// @vitest-environment jsdom
/**
 * The duel page following its match live: the opponent's health from a
 * Realtime row, a slower heartbeat while the channel is up, and an answer
 * marked the moment it is pressed.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PvpMatch } from '../../shared/api.js';
import type { LiveRow } from '../../shared/pvp-live.js';
import { AppProvider, createAppServices } from '../../src/app-context.js';
import { createSettingsStore } from '../../src/lib/settings.js';
import { PvpPage } from '../../src/pages/PvpPage.js';
import { createFakeApi } from '../helpers/fake-api.js';

const match = (patch: Partial<PvpMatch> = {}): PvpMatch => ({
  id: 'm1',
  mode: 'ranked',
  side: 'a',
  version: 3,
  live: true,
  now: Date.now(),
  endsAt: Date.now() + 120_000,
  me: { nickname: 'Me', rating: 1000, hp: 100, correct: 0, wrong: 0, lockedUntil: 0, skill: null },
  them: { nickname: 'Them', rating: 1000, hp: 100, correct: 0 },
  question: { index: 0, direction: 'en-vi', prompt: 'cat', options: ['mèo', 'chó', 'gà', 'vịt'] },
  last: null,
  finished: false,
  result: null,
  reason: null,
  reward: null,
  words: [],
  ...patch,
});

const rowWith = (version: number, themHp: number): LiveRow => ({
  version,
  finished_at: null,
  state: { a: { hp: 100, at: 0, correct: 0 }, b: { hp: themHp, at: 1, correct: 1 }, finished: false, endsAt: Date.now() + 120_000 },
});

/** The page on a match, with a channel the test drives by hand. */
function open(initial: PvpMatch) {
  window.history.replaceState(null, '', '/pvp?m=m1');
  const fake = createFakeApi();
  fake.api.pvpMatch.mockImplementation(async () => initial);
  const channel = {
    onRow: (() => undefined) as (row: LiveRow) => void,
    onStatus: (() => undefined) as (status: 'live' | 'off') => void,
    close: vi.fn(),
  };
  const liveMatch = vi.fn((_id: string, onRow: (row: LiveRow) => void, onStatus: (status: 'live' | 'off') => void) => {
    channel.onRow = onRow;
    channel.onStatus = onStatus;
    return channel.close;
  });
  const services = { ...createAppServices(fake.api, createSettingsStore(null)), liveMatch };
  const { unmount } = render(
    <AppProvider value={services}>
      <PvpPage />
    </AppProvider>,
  );
  return { ...fake, channel, liveMatch, unmount };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
});
afterEach(() => {
  vi.useRealTimers();
});

const settle = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};
const tick = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe('a duel followed live', () => {
  it('updates the opponent’s health from a live row without waiting for the heartbeat', async () => {
    const { channel, api } = open(match());
    await settle();
    expect(screen.getByRole('progressbar', { name: /Opponent’s health/ })).toHaveAttribute('aria-valuenow', '100');
    const asked = api.pvpMatch.mock.calls.length;
    act(() => channel.onStatus('live'));
    act(() => channel.onRow(rowWith(4, 70)));
    expect(screen.getByRole('progressbar', { name: /Opponent’s health/ })).toHaveAttribute('aria-valuenow', '70');
    expect(api.pvpMatch.mock.calls.length).toBe(asked);
  });

  it('does not let an older row undo a newer reply', async () => {
    const { channel } = open(match());
    await settle();
    act(() => channel.onRow(rowWith(5, 60)));
    act(() => channel.onRow(rowWith(4, 90)));
    expect(screen.getByRole('progressbar', { name: /Opponent’s health/ })).toHaveAttribute('aria-valuenow', '60');
  });

  it('slows the heartbeat to 3 s while live, back to 1 s when the channel drops', async () => {
    const { channel, api } = open(match());
    await settle();
    act(() => channel.onStatus('live'));
    api.pvpMatch.mockClear();
    await tick(2900);
    expect(api.pvpMatch).not.toHaveBeenCalled();
    await tick(200);
    expect(api.pvpMatch).toHaveBeenCalledTimes(1);
    act(() => channel.onStatus('off'));
    api.pvpMatch.mockClear();
    await tick(3000);
    expect(api.pvpMatch.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('keeps the 1 s heartbeat against a rival, which only moves on a heartbeat', async () => {
    const { channel, api } = open(match({ mode: 'rival' }));
    await settle();
    act(() => channel.onStatus('live'));
    api.pvpMatch.mockClear();
    await tick(3000);
    expect(api.pvpMatch.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('does not listen where the database does not stream matches', async () => {
    const { liveMatch } = open(match({ live: false }));
    await settle();
    expect(liveMatch).not.toHaveBeenCalled();
  });

  it('closes the channel on leaving', async () => {
    const { channel, liveMatch, unmount } = open(match());
    await settle();
    expect(liveMatch).toHaveBeenCalledTimes(1);
    expect(channel.close).not.toHaveBeenCalled();
    unmount();
    expect(channel.close).toHaveBeenCalledTimes(1);
  });
});

describe('the end arriving live', () => {
  it('asks the server for the result instead of showing a guess', async () => {
    const { channel, api } = open(match());
    await settle();
    api.pvpMatch.mockImplementation(async () => match({ version: 5, finished: true, result: 'won', reason: 'left', question: null }));
    await act(async () =>
      channel.onRow({ ...rowWith(5, 100), state: { a: { hp: 100, at: 0, correct: 0 }, b: { hp: 100, at: 1, correct: 1 }, finished: true, endsAt: Date.now() } }),
    );
    await settle();
    expect(screen.queryByText('You lost')).not.toBeInTheDocument();
    expect(screen.getByText('You won')).toBeInTheDocument();
    expect(screen.getByText('Your opponent left the match.')).toBeInTheDocument();
  });
});

describe('answering on press', () => {
  it('takes a fresh view when its reply is older than a live row', async () => {
    const { channel, api } = open(match());
    await settle();
    api.pvpAnswer.mockImplementation(async () => match({ version: 4, last: { index: 0, correct: true, crit: false, damage: 10, right: 1 } }));
    api.pvpMatch.mockImplementation(async () => match({ version: 5, question: { index: 1, direction: 'en-vi', prompt: 'dog', options: ['a', 'b', 'c', 'd'] } }));
    act(() => channel.onRow(rowWith(5, 90)));
    fireEvent.click(screen.getByRole('button', { name: /vịt/ }));
    await settle();
    await settle();
    expect(screen.getByRole('heading', { name: 'dog' })).toBeInTheDocument();
  });

  it('marks the chosen option on press and sends only one answer', async () => {
    const { api } = open(match());
    await settle();
    let release: (value: PvpMatch) => void = () => undefined;
    api.pvpAnswer.mockImplementation(() => new Promise<PvpMatch>((resolve) => (release = resolve)));
    const second = screen.getByRole('button', { name: /chó/ });
    fireEvent.pointerDown(second, { button: 0, pointerType: 'mouse' });
    await settle();
    expect(screen.getByRole('button', { name: /chó/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.pointerDown(screen.getByRole('button', { name: /gà/ }), { button: 0, pointerType: 'mouse' });
    await settle();
    expect(api.pvpAnswer).toHaveBeenCalledTimes(1);
    expect(api.pvpAnswer).toHaveBeenCalledWith('m1', 0, 1);
    await act(async () => release(match({ version: 4, last: { index: 0, correct: true, crit: false, damage: 10, right: 1 } })));
  });

  it('still answers from the keyboard, once', async () => {
    const { api } = open(match());
    await settle();
    api.pvpAnswer.mockImplementation(async () => match({ version: 4 }));
    fireEvent.click(screen.getByRole('button', { name: /vịt/ }));
    await settle();
    expect(api.pvpAnswer).toHaveBeenCalledTimes(1);
  });
});
