import { describe, expect, it } from 'vitest';
import { reminderPayload } from '../../server/notification-service.js';

const tag = (key: string) => JSON.parse(reminderPayload({ title: 't', body: 'b', url: '/', key })).tag;

describe('reminderPayload tag', () => {
  it('lets reminders of one kind replace each other', () => {
    for (const key of ['streak_1800', 'streak_2000', 'streak_2130', 'streak_2230', 'streak_2330']) expect(tag(key)).toBe('streak');
    expect(tag('goal_1900')).toBe('goal');
  });

  it('keeps the part before the colon for the others', () => {
    expect(tag('dense_due:2026-12-09')).toBe('dense_due');
    expect(tag('dense_morning')).toBe('dense_morning');
  });
});
