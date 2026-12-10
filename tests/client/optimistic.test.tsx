// @vitest-environment jsdom
/**
 * Changes that show before the server answers: the screen moves at once, and
 * goes back (with a message) if the server refuses.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { CollectionResponse, FriendsResponse, GameResponse } from '../../shared/api.js';
import { App } from '../../src/App.js';
import { ApiError } from '../../src/lib/api-client.js';
import { createSettingsStore } from '../../src/lib/settings.js';
import { createFakeApi, entry, gameResponse, type FakeApiOptions } from '../helpers/fake-api.js';
import { pageId } from '../helpers/fixtures.js';

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

/** A promise the test settles by hand. */
function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function open(path: string, options: FakeApiOptions = {}, prepare?: (api: ReturnType<typeof createFakeApi>['api']) => void) {
  window.history.replaceState(null, '', path);
  const fake = createFakeApi(options);
  prepare?.(fake.api);
  render(<App api={fake.api} settings={createSettingsStore(null)} />);
  await screen.findAllByRole('navigation');
  return { ...fake, user: userEvent.setup() };
}

const collection = (overrides: Partial<CollectionResponse> = {}): CollectionResponse => ({
  available: true,
  reason: null,
  stardust: 10,
  owned: ['pet_owl', 'pet_rabbit', 'theme_dawn'],
  slots: 2,
  leading: ['pet_owl'],
  petDays: {},
  sets: [],
  theme: null,
  ...overrides,
});

describe('equipping at once', () => {
  it('puts a companion in the line-up before the server answers, and takes it out again on failure', async () => {
    const equip = later<CollectionResponse>();
    const { api, user } = await open('/collection', {}, (fake) => {
      fake.fetchCollection.mockResolvedValue(collection());
      fake.equip.mockReturnValueOnce(equip.promise);
    });
    const rabbit = (await screen.findByText(/Moon rabbit/)).closest('li')!;
    const lead = within(rabbit).getByRole('button');
    expect(lead).toHaveAttribute('aria-pressed', 'false');
    await user.click(lead);
    await waitFor(() => expect(lead).toHaveAttribute('aria-pressed', 'true'));
    expect(api.equip).toHaveBeenCalledWith({ pets: ['pet_owl', 'pet_rabbit'] });
    equip.reject(new ApiError('network', 'Could not reach the server.'));
    await waitFor(() => expect(lead).toHaveAttribute('aria-pressed', 'false'));
    expect(await screen.findByText('Could not reach the server.')).toBeInTheDocument();
  });

  it('shows a chosen theme before the server answers, and goes back on failure', async () => {
    const equip = later<CollectionResponse>();
    const { user } = await open('/collection', {}, (fake) => {
      fake.fetchCollection.mockResolvedValue(collection());
      fake.fetchProfile.mockResolvedValue({ frame: null, title: null } as never);
      fake.equip.mockReturnValueOnce(equip.promise);
    });
    const dawn = await screen.findByRole('button', { name: /Dawn|Bình minh/ });
    expect(dawn).toHaveAttribute('aria-pressed', 'false');
    await user.click(dawn);
    await waitFor(() => expect(dawn).toHaveAttribute('aria-pressed', 'true'));
    equip.reject(new ApiError('network', 'Could not reach the server.'));
    await waitFor(() => expect(dawn).toHaveAttribute('aria-pressed', 'false'));
  });
});

describe('following at once', () => {
  const friends: FriendsResponse = { week: '2026-10-05', endsAt: '2026-10-11T17:00:00.000Z', nickname: 'me', weekXp: 0, friends: [], challenges: [] };

  it('turns the button to Following before the server answers, and back on failure', async () => {
    const follow = later<undefined>();
    const { user } = await open('/friends', {}, (fake) => {
      fake.fetchFriends.mockResolvedValue(friends);
      fake.searchPlayers.mockResolvedValue({ players: [{ nickname: 'anna', level: 3, tier: 1 }] });
      fake.friendAction.mockReturnValueOnce(follow.promise);
    });
    await user.type(await screen.findByRole('searchbox'), 'an');
    const button = await screen.findByRole('button', { name: /^(Follow|Theo dõi)$/ });
    await user.click(button);
    expect(await screen.findByRole('button', { name: /^(Following|Đang theo dõi)$/ })).toBeInTheDocument();
    follow.reject(new ApiError('network', 'Could not reach the server.'));
    expect(await screen.findByRole('button', { name: /^(Follow|Theo dõi)$/ })).toBeInTheDocument();
    expect(await screen.findByText('Could not reach the server.')).toBeInTheDocument();
  });
});

describe('claiming at once', () => {
  const waiting: Partial<GameResponse> = {
    available: true,
    totalXp: 100,
    rewards: [{ id: 'r1', kind: 'quest', payload: { xp: 30 }, createdAt: '2026-10-08T00:00:00Z' }],
  };

  it('empties the list and adds the XP before the server answers, and restores both on failure', async () => {
    const claim = later<GameResponse>();
    const { user } = await open('/achievements', { game: gameResponse(waiting) }, (fake) => {
      fake.claimGameRewards.mockReturnValueOnce(claim.promise);
    });
    const button = await screen.findByRole('button', { name: /Claim 1 reward|Nhận 1 phần thưởng/ });
    expect(screen.getByText(/100 XP in all|Tổng 100 XP/)).toBeInTheDocument();
    await user.click(button);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Claim 1 reward|Nhận 1 phần thưởng/ })).not.toBeInTheDocument());
    expect(screen.getByText(/130 XP in all|Tổng 130 XP/)).toBeInTheDocument();
    claim.reject(new ApiError('network', 'Could not reach the server.'));
    expect(await screen.findByRole('button', { name: /Claim 1 reward|Nhận 1 phần thưởng/ })).toBeInTheDocument();
    expect(screen.getByText(/100 XP in all|Tổng 100 XP/)).toBeInTheDocument();
  });
});

describe('ticking a collection at once', () => {
  it('ticks before the server answers, and unticks on failure', async () => {
    const BOOKS = { id: pageId(902), name: 'Books', wordIds: [] as string[] };
    const membership = later<typeof BOOKS>();
    const { user } = await open(
      `/bank?word=${pageId(1)}`,
      { entries: [entry(1, { word: 'big', meaning: 'to', reviewable: true })], library: { collections: [BOOKS] } },
      (fake) => {
        fake.setMembership.mockReturnValueOnce(membership.promise);
      },
    );
    const box = await screen.findByRole('checkbox', { name: 'Books' });
    expect(box).not.toBeChecked();
    await user.click(box);
    await waitFor(() => expect(box).toBeChecked());
    membership.reject(new ApiError('network', 'Could not reach the server.'));
    await waitFor(() => expect(box).not.toBeChecked());
  });
});

describe('searching players', () => {
  it('cancels the older search and never shows its late answer', async () => {
    const friends: FriendsResponse = { week: '2026-10-05', endsAt: '2026-10-11T17:00:00.000Z', nickname: 'me', weekXp: 0, friends: [], challenges: [] };
    const first = later<{ players: Array<{ nickname: string; level: number; tier: 1 }> }>();
    const signals: Array<AbortSignal | undefined> = [];
    const { api, user } = await open('/friends', {}, (fake) => {
      fake.fetchFriends.mockResolvedValue(friends);
      fake.searchPlayers.mockImplementation((query, signal) => {
        signals.push(signal);
        return query === 'an' ? first.promise : Promise.resolve({ players: [{ nickname: 'anh', level: 2, tier: 1 }] });
      });
    });
    const box = await screen.findByRole('searchbox');
    await user.type(box, 'an');
    await waitFor(() => expect(api.searchPlayers).toHaveBeenCalledTimes(1));
    await user.type(box, 'h');
    await waitFor(() => expect(api.searchPlayers).toHaveBeenCalledTimes(2));
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    first.resolve({ players: [{ nickname: 'ana', level: 1, tier: 1 }] });
    expect(await screen.findByText('anh')).toBeInTheDocument();
    expect(screen.queryByText('ana')).not.toBeInTheDocument();
  });
});

describe('acting on a profile', () => {
  it('sends one follow for a double click and disables the buttons meanwhile', async () => {
    const follow = later<undefined>();
    const { api, user } = await open('/profile?u=anna', {}, (fake) => {
      fake.fetchProfile.mockResolvedValue({
        nickname: 'anna', frame: null, title: null, level: 3, totalXp: 100, tier: 1, streak: 2, mastered: 1, badges: [],
        me: false, limited: false, following: false, followedBy: false, blocked: false,
      });
      fake.friendAction.mockReturnValueOnce(follow.promise);
    });
    const button = await screen.findByRole('button', { name: /^(Follow|Theo dõi)$/ });
    await user.dblClick(button);
    expect(api.friendAction).toHaveBeenCalledTimes(1);
    expect(api.friendAction).toHaveBeenCalledWith('follow', 'anna');
    expect(screen.getByRole('button', { name: /^(Block|Chặn)$/ })).toBeDisabled();
    follow.resolve(undefined);
  });
});
