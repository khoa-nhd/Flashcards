import type { MouseEvent, PointerEvent } from 'react';

/** How long after a press its own click can still arrive. */
const CLICK_FOLLOWS_PRESS_MS = 1000;
let pressedAt = Number.NEGATIVE_INFINITY;

/**
 * Makes a button act when it is pressed, not when the finger or mouse comes up,
 * which is when a click arrives: tens of milliseconds sooner, and the answer
 * feels instant. Only for buttons in places that do not scroll (a card's
 * answer): elsewhere a press can be the start of a swipe.
 *
 * The click that follows a press is the same gesture and is dropped. A click
 * with no press before it (the keyboard's Enter or Space, which has `detail`
 * 0) acts as usual, so the button stays usable without a pointer.
 */
export function pressDown(event: PointerEvent<HTMLElement>, action: () => void): void {
  if (event.button !== 0) return;
  pressedAt = Date.now();
  action();
}

/** The click half of `pressDown`. */
export function pressClick(event: MouseEvent<HTMLElement>, action: () => void): void {
  // The press already acted. This is kept outside the component because the press itself
  // usually re-renders it (and the button may even be replaced) before the click arrives.
  if (event.detail !== 0 && Date.now() - pressedAt < CLICK_FOLLOWS_PRESS_MS) return;
  action();
}

/** Both halves as props, for a button that does not need to be told apart from its handlers. */
export function pressProps(action: () => void): {
  onPointerDown(event: PointerEvent<HTMLElement>): void;
  onClick(event: MouseEvent<HTMLElement>): void;
} {
  return {
    onPointerDown: (event) => pressDown(event, action),
    onClick: (event) => pressClick(event, action),
  };
}
