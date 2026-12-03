import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

const HOLD_DELAY_MS = 500;
const MOVE_TOLERANCE_PX = 10;

/**
 * Shared long-press gesture handler for touch, mouse, and keyboard.
 * A tap keeps its usual action; holding triggers `onHold` without a follow-up tap
 * or phantom release click inside a newly opened modal dialog.
 */
export function useLongPress(onHold: () => void) {
  const onHoldRef = useRef(onHold);
  onHoldRef.current = onHold;

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<{ x: number; y: number; id: number } | null>(null);
  const suppressClick = useRef(false);
  const stopReleaseGuard = useRef<(() => void) | null>(null);

  const cancelHold = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  };

  useEffect(() => () => {
    cancelHold();
    stopReleaseGuard.current?.();
  }, []);

  const triggerHold = () => {
    const heldPointer = origin.current;
    cancelHold();
    suppressClick.current = true;
    // A newly opened dialog can receive the touch's compatibility mouse events.
    // Ignore that release, but allow the next deliberate pointer/keyboard action.
    if (heldPointer) {
      stopReleaseGuard.current?.();
      let releaseTimer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(releaseTimer);
        window.removeEventListener('mousedown', blockRelease, true);
        window.removeEventListener('click', blockRelease, true);
        window.removeEventListener('pointerup', released, true);
        window.removeEventListener('pointercancel', released, true);
        window.removeEventListener('pointerdown', cleanup, true);
        if (stopReleaseGuard.current === cleanup) stopReleaseGuard.current = null;
      };
      const blockRelease = (event: MouseEvent) => {
        if (event.detail === 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type === 'click') cleanup();
      };
      const released = (event: PointerEvent) => {
        if (event.pointerId !== heldPointer.id) return;
        releaseTimer = setTimeout(cleanup, 500);
      };
      stopReleaseGuard.current = cleanup;
      window.addEventListener('mousedown', blockRelease, true);
      window.addEventListener('click', blockRelease, true);
      window.addEventListener('pointerup', released, true);
      window.addEventListener('pointercancel', released, true);
      window.addEventListener('pointerdown', cleanup, true);
    }
    onHoldRef.current();
  };

  const pointerHandlers = {
    onPointerDown: (event: ReactPointerEvent) => {
      if (!event.isPrimary) {
        cancelHold();
        return;
      }
      cancelHold();
      suppressClick.current = false;
      if (event.button !== 0) return;
      origin.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
      timer.current = setTimeout(triggerHold, HOLD_DELAY_MS);
    },
    onPointerMove: (event: ReactPointerEvent) => {
      const start = origin.current;
      if (start && start.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_TOLERANCE_PX) {
        suppressClick.current = true;
        cancelHold();
      }
    },
    onPointerUp: cancelHold,
    onPointerCancel: () => {
      suppressClick.current = true;
      cancelHold();
    },
    onPointerLeave: cancelHold,
    onBlur: cancelHold,
    onContextMenu: (event: ReactMouseEvent) => {
      event.preventDefault();
      if (!suppressClick.current) triggerHold();
    },
    onKeyDown: (event: ReactKeyboardEvent) => {
      if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
        event.preventDefault();
        triggerHold();
      } else if (event.key === 'Enter' || event.key === ' ') {
        suppressClick.current = false;
      }
    },
  };

  return { pointerHandlers, suppressClick };
}
