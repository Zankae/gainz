import { useEffect, useState } from 'react';

interface LockableScreenOrientation {
  lock?: (orientation: 'landscape' | 'landscape-primary' | 'landscape-secondary' | 'portrait' | 'any') => Promise<void>;
  unlock?: () => void;
  type?: string;
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
}

type LockStatus = 'idle' | 'locking' | 'locked' | 'unsupported';

let activeSessionId = 0;
let lockStatus: LockStatus = 'idle';

function getOrientation(): LockableScreenOrientation | undefined {
  if (typeof screen === 'undefined') return undefined;
  return screen.orientation as LockableScreenOrientation | undefined;
}

function readViewportSize(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 800, height: 400 };
  const vv = window.visualViewport;
  // Prefer innerWidth/innerHeight so pinch-zoom never distorts layout bounds,
  // falling back to visualViewport when needed.
  const width = window.innerWidth || vv?.width || 800;
  const height = window.innerHeight || vv?.height || 400;
  return { width, height };
}

function shouldAttemptHardwareLock(): boolean {
  if (typeof window === 'undefined') return false;
  const orientation = getOrientation();
  if (!orientation?.lock) return false;
  const isCoarse = typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches;
  const isPortrait = window.innerHeight > window.innerWidth;
  return isCoarse || isPortrait;
}

async function tryHardwareLandscapeLock(sessionId: number, isRetry = false): Promise<void> {
  if (sessionId !== activeSessionId) return;
  if (lockStatus === 'locked' || lockStatus === 'locking' || lockStatus === 'unsupported') return;
  if (!shouldAttemptHardwareLock()) return;

  const orientation = getOrientation();
  if (!orientation?.lock) {
    lockStatus = 'unsupported';
    return;
  }

  lockStatus = 'locking';

  // Intentionally do NOT call requestFullscreen(): entering HTML5 Fullscreen on Android Chrome
  // triggers a mandatory OS/browser exit-instructions banner at the bottom of the screen that
  // obscures the graph timeline and cannot be suppressed by a web app. Instead, try
  // screen.orientation.lock('landscape') directly (which works without fullscreen where allowed),
  // and otherwise rely seamlessly on the 90deg CSS landscape rotation fallback.
  try {
    await orientation.lock('landscape');
    if (sessionId !== activeSessionId) {
      try { orientation.unlock?.(); } catch { /* noop */ }
      return;
    }
    lockStatus = 'locked';
  } catch (err) {
    if (sessionId !== activeSessionId) return;
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotSupportedError' || isRetry) {
      lockStatus = 'unsupported';
    } else {
      // Allow one retry on finger lift (pointerup/touchend) in case orientation.lock()
      // needed transient user activation after the 500ms touch hold timer.
      lockStatus = 'idle';
    }
  }
}

/**
 * Call synchronously inside the gesture callback that opens the expanded graph so
 * browsers that support direct orientation locking rotate to landscape immediately
 * without triggering Chrome's fullscreen exit banner.
 */
export function startLandscapeLockSession(): number {
  activeSessionId += 1;
  lockStatus = 'idle';
  const sessionId = activeSessionId;
  void tryHardwareLandscapeLock(sessionId);
  return sessionId;
}

/**
 * Release any active landscape orientation lock, returning Android PWAs smoothly
 * back to their default portrait mode.
 */
export function releaseLandscapeLockSession(): void {
  const shouldUnlock = lockStatus === 'locked' || lockStatus === 'locking';
  activeSessionId += 1;
  lockStatus = 'idle';
  if (!shouldUnlock) return;
  const orientation = getOrientation();
  try {
    orientation?.unlock?.();
  } catch {
    // Ignore on platforms where unlock() throws when unlocked or unsupported.
  }
}

/**
 * Keeps the expanded graph locked to landscape while mounted without entering
 * HTML5 Fullscreen mode:
 *  - Attempts direct screen.orientation.lock('landscape') (with one finger-lift retry).
 *  - Tracks viewport dimensions live so the 90deg CSS rotation fallback seamlessly keeps
 *    the view in locked landscape whenever the OS viewport remains portrait.
 */
export function useLandscapeLock(sessionId: number) {
  const [viewport, setViewport] = useState(readViewportSize);

  useEffect(() => {
    const syncSize = () => setViewport(readViewportSize());
    syncSize();

    window.addEventListener('resize', syncSize);
    window.addEventListener('orientationchange', syncSize);
    const orientation = getOrientation();
    orientation?.addEventListener?.('change', syncSize);
    const vv = window.visualViewport;
    vv?.addEventListener?.('resize', syncSize);

    // On Android Chrome, touchstart/touch pointerdown does NOT trigger transient user
    // activation — pointerup/touchend does. Retry direct orientation.lock() once on
    // finger lift if the initial attempt at 500ms failed with a non-NotSupportedError.
    let retried = false;
    const retryOnUserActivation = (event: Event) => {
      if (sessionId !== activeSessionId) return;
      if (event.target instanceof Element && event.target.closest('[data-expanded-graph-close]')) {
        return;
      }
      if (lockStatus === 'locked' || lockStatus === 'unsupported' || retried) {
        cleanupRetry();
        return;
      }
      if (lockStatus === 'locking') return;
      retried = true;
      cleanupRetry();
      void tryHardwareLandscapeLock(sessionId, true);
    };

    const cleanupRetry = () => {
      window.removeEventListener('pointerup', retryOnUserActivation, true);
      window.removeEventListener('touchend', retryOnUserActivation, true);
    };

    window.addEventListener('pointerup', retryOnUserActivation, true);
    window.addEventListener('touchend', retryOnUserActivation, true);

    return () => {
      cleanupRetry();
      window.removeEventListener('resize', syncSize);
      window.removeEventListener('orientationchange', syncSize);
      orientation?.removeEventListener?.('change', syncSize);
      vv?.removeEventListener?.('resize', syncSize);
    };
  }, [sessionId]);

  const isCssRotated = viewport.height > viewport.width;
  return {
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    isCssRotated,
  };
}
