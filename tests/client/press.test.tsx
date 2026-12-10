// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { pressProps } from '../../src/lib/press.js';

function Button({ action, log }: { action: () => void; log?: string[] }) {
  return (
    <button
      type="button"
      {...pressProps(action)}
      onMouseUp={() => log?.push('mouseup')}
    >
      go
    </button>
  );
}

describe('pressProps', () => {
  it('acts on press, not again on the click that follows', () => {
    const log: string[] = [];
    const action = vi.fn(() => log.push('action'));
    render(<Button action={action} log={log} />);
    const button = screen.getByText('go');
    fireEvent.pointerDown(button, { button: 0 });
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.mouseUp(button);
    fireEvent.click(button, { detail: 1 });
    expect(action).toHaveBeenCalledTimes(1);
    expect(log).toEqual(['action', 'mouseup']);
  });

  it('still works from the keyboard', () => {
    const action = vi.fn();
    render(<Button action={action} />);
    fireEvent.click(screen.getByText('go'), { detail: 0 });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('ignores the right button', () => {
    const action = vi.fn();
    render(<Button action={action} />);
    fireEvent.pointerDown(screen.getByText('go'), { button: 2 });
    expect(action).not.toHaveBeenCalled();
  });

  it('two presses are two actions', () => {
    const action = vi.fn();
    render(<Button action={action} />);
    const button = screen.getByText('go');
    for (let i = 0; i < 2; i += 1) {
      fireEvent.pointerDown(button, { button: 0 });
      fireEvent.click(button, { detail: 1 });
    }
    expect(action).toHaveBeenCalledTimes(2);
  });

  it('a press dragged off the button does not swallow the next keyboard use', () => {
    const action = vi.fn();
    render(<Button action={action} />);
    const button = screen.getByText('go');
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.click(button, { detail: 0 });
    expect(action).toHaveBeenCalledTimes(2);
  });
});
