import { useState, useEffect, useCallback } from 'react';

// Module-level state so timer survives component mount/unmount across tabs.
// Uses wall-clock target timestamps (`_endTime`) instead of counting interval ticks,
// so locking the phone or backgrounding the PWA never freezes or drifts the timer.
let _seconds = 60;
let _remainingMs = 60_000;
let _endTime: number | null = null;
let _running = false;
let _lastEmittedSecond = 60;
let _intervalId: ReturnType<typeof setInterval> | null = null;
let _resumeListenersAttached = false;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach(fn => fn());
}

function computeRemainingMs(now = Date.now()): number {
  if (_running && _endTime !== null) {
    return Math.max(0, _endTime - now);
  }
  return _remainingMs;
}

function handleResume() {
  if (_running) syncRestTimer();
}

function attachResumeListeners() {
  if (_resumeListenersAttached) return;
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleResume);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', handleResume);
  }
  _resumeListenersAttached = true;
}

function detachResumeListeners() {
  if (!_resumeListenersAttached) return;
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleResume);
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', handleResume);
  }
  _resumeListenersAttached = false;
}

function stopTicker() {
  if (_intervalId !== null) {
    clearInterval(_intervalId);
    _intervalId = null;
  }
  detachResumeListeners();
}

export function syncRestTimer(now = Date.now()): void {
  if (!_running || _endTime === null) return;
  const left = Math.max(0, _endTime - now);
  if (left <= 0) {
    stopTicker();
    _running = false;
    _endTime = null;
    _remainingMs = 0;
    _lastEmittedSecond = 0;
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate([200, 100, 200, 100, 200]);
    }
    notify();
    return;
  }
  const nextSec = Math.ceil(left / 1000);
  if (nextSec !== _lastEmittedSecond) {
    _lastEmittedSecond = nextSec;
    notify();
  }
}

export function startPauseRestTimer(now = Date.now()): void {
  if (_running) {
    _remainingMs = computeRemainingMs(now);
    _endTime = null;
    _running = false;
    stopTicker();
    _lastEmittedSecond = Math.ceil(_remainingMs / 1000);
    notify();
    return;
  }

  if (_remainingMs <= 0) {
    _remainingMs = _seconds * 1000;
  }
  _endTime = now + _remainingMs;
  _running = true;
  _lastEmittedSecond = Math.ceil(_remainingMs / 1000);
  if (_intervalId !== null) clearInterval(_intervalId);
  _intervalId = setInterval(() => syncRestTimer(), 250);
  attachResumeListeners();
  notify();
}

export function resetRestTimer(): void {
  stopTicker();
  _running = false;
  _endTime = null;
  _remainingMs = _seconds * 1000;
  _lastEmittedSecond = _seconds;
  notify();
}

export function setRestTimerPreset(s: number): void {
  stopTicker();
  _running = false;
  _endTime = null;
  _seconds = s;
  _remainingMs = s * 1000;
  _lastEmittedSecond = s;
  notify();
}

export function addRestTime(now = Date.now()): void {
  if (_running && _endTime !== null) {
    _endTime = Math.max(now, _endTime) + 15_000;
    _lastEmittedSecond = Math.ceil((_endTime - now) / 1000);
  } else {
    _remainingMs += 15_000;
    _lastEmittedSecond = Math.ceil(_remainingMs / 1000);
  }
  notify();
}

export function getRestTimerSnapshot(now = Date.now()) {
  const remainingMs = computeRemainingMs(now);
  return {
    seconds: _seconds,
    remaining: Math.ceil(remainingMs / 1000),
    running: _running,
  };
}

export function useRestTimer() {
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    const fn = () => forceUpdate(n => n + 1);
    listeners.add(fn);
    if (_running) syncRestTimer();
    return () => { listeners.delete(fn); };
  }, []);

  const startPause = useCallback(() => startPauseRestTimer(), []);
  const reset = useCallback(() => resetRestTimer(), []);
  const setPreset = useCallback((s: number) => setRestTimerPreset(s), []);
  const addTime = useCallback(() => addRestTime(), []);

  const snapshot = getRestTimerSnapshot();

  return {
    seconds: snapshot.seconds,
    remaining: snapshot.remaining,
    running: snapshot.running,
    startPause,
    reset,
    setPreset,
    addTime,
  };
}
