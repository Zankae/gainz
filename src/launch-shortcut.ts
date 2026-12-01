export type Tab = 'home' | 'workout' | 'history' | 'progress' | 'profile';

const VALID_TABS = new Set<string>(['home', 'workout', 'history', 'progress', 'profile']);

export interface LaunchShortcut {
  tab: Tab;
  autoStartWorkout: boolean;
  consumed: boolean;
}

/** Parse PWA manifest shortcut query params (?action=start-workout, ?screen=progress). */
export function parseLaunchShortcut(search: string): LaunchShortcut {
  const params = new URLSearchParams(search);
  const action = params.get('action');
  const screen = params.get('screen');
  if (action === 'start-workout') {
    return { tab: 'workout', autoStartWorkout: true, consumed: true };
  }
  if (screen && VALID_TABS.has(screen)) {
    return { tab: screen as Tab, autoStartWorkout: false, consumed: true };
  }
  return { tab: 'home', autoStartWorkout: false, consumed: false };
}

/** Remove consumed shortcut params while preserving base path, hash, and unrelated params. */
export function stripShortcutParams(url: string): string {
  const parsed = new URL(url, 'http://localhost');
  parsed.searchParams.delete('action');
  parsed.searchParams.delete('screen');
  const qs = parsed.searchParams.toString();
  return `${parsed.pathname}${qs ? `?${qs}` : ''}${parsed.hash}`;
}
