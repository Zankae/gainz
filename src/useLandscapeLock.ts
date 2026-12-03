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
let enteredFullscreen = false;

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

async function tryHardwareLandscapeLock(sessionId: number): Promise<void> {
  if (sessionId !== activeSessionId) return;
  if (lockStatus === 'locked' || lockStatus === 'locking' || lockStatus === 'unsupported') return;
  if (!shouldAttemptHardwareLock()) return;

  const orientation = getOrientation();
  if (!orientation?.lock) {
    lockStatus = 'unsupported';
    return;
  }

  lockStatus = 'locking';

  // On Android Chrome (browser tabs and many installed WebAPKs), screen.orientation.lock()
  // requires the document to be in fullscreen first. Request fullscreen inside the active
  // user gesture window, then lock orientation to landscape.
  const docEl = document.documentElement;
  if (!document.fullscreenElement && typeof docEl.requestFullscreen === 'function') {
    try {
      await docEl.requestFullscreen({ navigationUI: 'hide' });
      if (sessionId !== activeSessionId) {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        return;
      }
      enteredFullscreen = true;
    } catch {
      // Fall through: standalone PWAs or some Android browsers allow orientation.lock()
      // directly without fullscreen.
    }
  }

  if (sessionId !== activeSessionId) return;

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
    if (name === 'NotSupportedError') {
      lockStatus = 'unsupported';
      // Release fullscreen if we only entered it to rotate and this device cannot lock orientation.
      if (enteredFullscreen && document.fullscreenElement) {
        enteredFullscreen = false;
        document.exitFullscreen().catch(() => {});
      }
    } else {
      // E.g. SecurityError / NotAllowedError when triggered from a touch long-press timeout
      // before pointerup/touchend grants transient user activation. Allow retry on release.
      lockStatus = 'idle';
    }
  }
}

/**
 * Call synchronously inside the gesture callback that opens the expanded graph so
 * browsers with active user activation enter fullscreen + landscape immediately.
 */
export function startLandscapeLockSession(): number {
  activeSessionId += 1;
  lockStatus = 'idle';
  enteredFullscreen = false;
  const sessionId = activeSessionId;
  void tryHardwareLandscapeLock(sessionId);
  return sessionId;
}

/**
 * Release the landscape orientation lock and exit fullscreen if we entered it,
 * returning Android PWAs smoothly back to portrait mode.
 */
export function releaseLandscapeLockSession(): void {
  activeSessionId += 1;
  lockStatus = 'idle';
  const orientation = getOrientation();
  try {
    orientation?.unlock?.();
  } catch {
    // Ignore on platforms where unlock() throws when unlocked or unsupported.
  }
  if (enteredFullscreen && typeof document !== 'undefined' && document.fullscreenElement) {
    enteredFullscreen = false;
    document.exitFullscreen().catch(() => {});
  } else {
    enteredFullscreen = false;
  }
}

/**
 * Keeps the expanded graph locked to landscape while mounted:
 *  - Retries hardware fullscreen + screen.orientation.lock('landscape') on finger lift
 *    (pointerup/touchend) if the 500ms touch hold didn't yet carry transient activation.
 *  - Tracks viewport dimensions live so a CSS 90deg rotation fallback seamlessly keeps
 *    the page in landscape whenever the OS viewport is still portrait.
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

    // On Android Chrome, touchstart/touch pointerdown does NOT trigger transient user
    // activation — pointerup/touchend does. Retry the hardware landscape lock on finger
    // lift if the initial attempt at 500ms couldn't enter fullscreen yet.
    let retryAttempts = 0;
    const retryOnUserActivation = (event: Event) => {
      if (sessionId !== activeSessionId) return;
      if (event.target instanceof Element && event.target.closest('[data-expanded-graph-close]')) {
        return;
      }
      if (lockStatus === 'locked' || lockStatus === 'unsupported' || retryAttempts >= 2) {
        cleanupRetry();
        return;
      }
      if (lockStatus === 'locking') return;
      retryAttempts += 1;
      void tryHardwareLandscapeLock(sessionId);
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
    };
  }, [sessionId]);

  const isCssRotated = viewport.height > viewport.width;
  return {
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    isCssRotated,
  };
}
