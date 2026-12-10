// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SkeletonPage } from '../../src/components/Skeleton.js';

describe('SkeletonPage', () => {
  it('announces loading once and hides the shapes', () => {
    const { container } = render(<SkeletonPage kind="list" label="Đang tải" />);
    const region = screen.getByRole('status', { name: 'Đang tải' });
    expect(region).toHaveAttribute('aria-busy', 'true');
    const shapes = container.querySelectorAll('.animate-pulse');
    expect(shapes.length).toBeGreaterThan(0);
    for (const shape of shapes) expect(shape).toHaveAttribute('aria-hidden', 'true');
  });

  it('does not pulse with reduced motion', () => {
    const { container } = render(<SkeletonPage kind="cards" label="Đang tải" />);
    for (const shape of container.querySelectorAll('.animate-pulse')) {
      expect(shape.className).toContain('motion-reduce:animate-none');
    }
  });
});
