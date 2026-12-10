// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Link } from '../../src/components/Link.js';
import { PAGE_MODULES, prefetchRoute, registerPageData, resetPrefetch } from '../../src/lib/prefetch.js';

const original = { ...PAGE_MODULES };

beforeEach(() => {
  vi.useFakeTimers();
  resetPrefetch();
});
afterEach(() => {
  vi.useRealTimers();
  Object.assign(PAGE_MODULES, original);
});

describe('prefetchRoute', () => {
  it('loads the page code and its data once on hover', () => {
    const module = vi.fn(async () => ({}));
    const warm = vi.fn(async () => ({}));
    PAGE_MODULES.bank = module;
    registerPageData('bank', warm);
    prefetchRoute('/bank');
    prefetchRoute('/bank');
    expect(module).toHaveBeenCalledTimes(1);
    expect(warm).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_001);
    prefetchRoute('/bank');
    expect(module).toHaveBeenCalledTimes(2);
    expect(warm).toHaveBeenCalledTimes(2);
  });

  it('ignores unknown paths', () => {
    const module = vi.fn(async () => ({}));
    PAGE_MODULES.bank = module;
    expect(() => prefetchRoute('/khong-co')).not.toThrow();
    expect(module).not.toHaveBeenCalled();
  });

  it('swallows a failing load', async () => {
    PAGE_MODULES.bank = () => Promise.reject(new Error('offline'));
    registerPageData('bank', () => Promise.reject(new Error('offline')));
    expect(() => prefetchRoute('/bank')).not.toThrow();
    await vi.runAllTimersAsync();
  });

  it('Link prefetches on touch start and on pointer enter', () => {
    const module = vi.fn(async () => ({}));
    PAGE_MODULES.bank = module;
    render(<Link to="/bank">Bank</Link>);
    fireEvent.touchStart(screen.getByText('Bank'));
    expect(module).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_001);
    fireEvent.pointerEnter(screen.getByText('Bank'));
    expect(module).toHaveBeenCalledTimes(2);
  });
});
