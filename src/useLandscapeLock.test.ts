import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  releaseLandscapeLockSession,
  startLandscapeLockSession,
} from './useLandscapeLock';

function flushMicrotasks() {
  return new Promise<void>(resolve => {
    setTimeout(resolve, 0);
  });
}

describe('useLandscapeLock fullscreen avoidance and orientation lock lifecycle', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalScreen = globalThis.screen;

  afterEach(() => {
    releaseLandscapeLockSession();
    Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: originalDocument, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'screen', { value: originalScreen, configurable: true, writable: true });
  });

  function installPortraitBrowserMocks(lockImpl: () => Promise<void>) {
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const exitFullscreen = vi.fn().mockResolvedValue(undefined);
    const lock = vi.fn(lockImpl);
    const unlock = vi.fn();

    Object.defineProperty(globalThis, 'window', {
      value: {
        innerWidth: 412,
        innerHeight: 915,
        matchMedia: () => ({ matches: true }),
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'document', {
      value: {
        fullscreenElement: null,
        exitFullscreen,
        documentElement: { requestFullscreen },
      },
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'screen', {
      value: {
        orientation: { lock, unlock },
      },
      configurable: true,
      writable: true,
    });

    return { requestFullscreen, exitFullscreen, lock, unlock };
  }

  it('locks landscape directly without ever calling requestFullscreen or exitFullscreen', async () => {
    const { requestFullscreen, exitFullscreen, lock, unlock } = installPortraitBrowserMocks(
      () => Promise.resolve(),
    );

    startLandscapeLockSession();
    await flushMicrotasks();

    expect(requestFullscreen).not.toHaveBeenCalled();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledWith('landscape');

    releaseLandscapeLockSession();
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(exitFullscreen).not.toHaveBeenCalled();
  });

  it('never falls back to requestFullscreen when orientation.lock rejects and skips unnecessary unlock', async () => {
    const err = new Error('The page needs to be fullscreen in order to call screen.orientation.lock()');
    err.name = 'SecurityError';
    const { requestFullscreen, exitFullscreen, lock, unlock } = installPortraitBrowserMocks(
      () => Promise.reject(err),
    );

    startLandscapeLockSession();
    await flushMicrotasks();

    expect(lock).toHaveBeenCalledTimes(1);
    expect(requestFullscreen).not.toHaveBeenCalled();

    releaseLandscapeLockSession();
    expect(unlock).not.toHaveBeenCalled();
    expect(exitFullscreen).not.toHaveBeenCalled();
  });

  it('unlocks cleanly if the session closes while orientation.lock is still pending', async () => {
    let resolveLock!: () => void;
    const { requestFullscreen, lock, unlock } = installPortraitBrowserMocks(
      () => new Promise<void>(resolve => { resolveLock = resolve; }),
    );

    startLandscapeLockSession();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(requestFullscreen).not.toHaveBeenCalled();

    releaseLandscapeLockSession();
    resolveLock();
    await flushMicrotasks();

    expect(unlock).toHaveBeenCalled();
    expect(requestFullscreen).not.toHaveBeenCalled();
  });
});
