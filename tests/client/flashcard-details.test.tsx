// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Flashcard } from '../../src/components/Flashcard.js';
import { AppProvider, createAppServices } from '../../src/app-context.js';
import { createFakeApi } from '../helpers/fake-api.js';
import { card } from '../helpers/fixtures.js';
import { createSettingsStore } from '../../src/lib/settings.js';

const back = [
  { key: 'meaning', label: 'Meaning', value: 'nghĩa' },
  { key: 'definition', label: 'Definition', value: 'a long definition' },
  { key: 'example', label: 'Example', value: 'an example sentence' },
];

function show(detailCollapsed: boolean) {
  const { api } = createFakeApi();
  const services = createAppServices(api, createSettingsStore(null));
  const memory = { level: 3, reps: 3, lapses: 0, retrievability: 0.9, stability: 5, difficulty: 5, scheduledDays: 5 };
  return render(
    <AppProvider value={services}>
      <Flashcard
        card={card(1, { back, detailCollapsed, memory } as never)}
        today={null}
        flipped
        canGrade
        locked={false}
        pendingAction={null}
        muted
        onFlip={() => {}}
        onGrade={() => {}}
        onBlockedGrade={() => {}}
      />
    </AppProvider>,
  );
}

describe('folded definition and example', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens by itself after 5 seconds on the card', () => {
    show(true);
    expect(screen.queryByText('a long definition')).toBeNull();
    act(() => void vi.advanceTimersByTime(4900));
    expect(screen.queryByText('a long definition')).toBeNull();
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.getByText('a long definition')).toBeTruthy();
    expect(screen.getByText('an example sentence')).toBeTruthy();
  });

  it('shows everything at once for a word that is not folded', () => {
    show(false);
    expect(screen.getByText('a long definition')).toBeTruthy();
  });
});
