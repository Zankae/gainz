import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  db,
  seedIfEmpty,
  saveDraftWorkout,
  startWorkout,
  finishWorkout,
  abandonActiveWorkout,
  getActiveWorkout,
  personalBests,
  deleteExercise,
  restoreExercise,
  restoreFactoryExercises,
  chartRowsForExercise,
} from './gainz-db';
import { buildCandles, sessionsFromSets } from './gainz-candles';
import {
  addRestTime,
  getRestTimerSnapshot,
  resetRestTimer,
  setRestTimerPreset,
  startPauseRestTimer,
  syncRestTimer,
} from './useRestTimer';
import { parseLaunchShortcut, stripShortcutParams } from './launch-shortcut';

beforeEach(async () => {
  db.close();
  await db.delete();
  await db.open();
  setRestTimerPreset(60);
});

afterEach(() => {
  resetRestTimer();
  vi.restoreAllMocks();
});

describe('personalBests isolation', () => {
  it('excludes sets from active unfinished workouts and archived/hidden exercises', async () => {
    await seedIfEmpty();
    const [ex1, ex2, ex3] = await db.exercises.limit(3).toArray();

    // Completed workout establishes real PBs
    await saveDraftWorkout({
      exercises: [
        { exerciseId: ex1.id!, sets: [{ weightKg: 80, reps: 5 }] },
        { exerciseId: ex2.id!, sets: [{ weightKg: 0, reps: 12 }] },
      ],
    });
    await finishWorkout(await startWorkout());

    // Active (unfinished) workout with a huge weight must NOT appear in PBs
    await saveDraftWorkout({
      exercises: [
        { exerciseId: ex1.id!, sets: [{ weightKg: 999, reps: 1 }] },
        { exerciseId: ex3.id!, sets: [{ weightKg: 250, reps: 5 }] },
      ],
    });
    const activeId = await startWorkout();
    expect((await getActiveWorkout())?.id).toBe(activeId);

    const pbsWhileActive = await personalBests();
    expect(pbsWhileActive.map(pb => ({ id: pb.exercise.id, weight: pb.weight }))).toEqual([
      { id: ex1.id, weight: 80 },
      { id: ex2.id, weight: 0 },
    ]);

    // Archiving ex1 removes it from PBs without losing sets; restoring brings it back
    await deleteExercise(ex1.id!, false);
    expect((await personalBests()).map(pb => pb.exercise.id)).toEqual([ex2.id]);
    await restoreExercise(ex1.id!);
    expect((await personalBests()).map(pb => ({ id: pb.exercise.id, weight: pb.weight }))).toEqual([
      { id: ex1.id, weight: 80 },
      { id: ex2.id, weight: 0 },
    ]);
  });
});

describe('abandonActiveWorkout', () => {
  it('deletes only an active workout and never touches finished workouts', async () => {
    await seedIfEmpty();
    const first = await db.exercises.orderBy('id').first();
    await saveDraftWorkout({ exercises: [{ exerciseId: first!.id!, sets: [{ weightKg: 50, reps: 8 }] }] });
    const finishedId = await startWorkout();
    await finishWorkout(finishedId);

    await saveDraftWorkout({ exercises: [{ exerciseId: first!.id!, sets: [{ weightKg: 60, reps: 8 }] }] });
    const activeId = await startWorkout();

    // Attempting to abandon a finished workout must be a safe no-op
    await abandonActiveWorkout(finishedId);
    expect(await db.workouts.get(finishedId)).toBeDefined();
    expect(await db.sets.where('workoutId').equals(finishedId).count()).toBe(1);

    // Abandoning the active workout removes all of its rows while preserving finished history
    await abandonActiveWorkout(activeId);
    expect(await getActiveWorkout()).toBeUndefined();
    expect(await db.workouts.get(activeId)).toBeUndefined();
    expect(await db.workoutExercises.where('workoutId').equals(activeId).count()).toBe(0);
    expect(await db.sets.where('workoutId').equals(activeId).count()).toBe(0);
    expect(await db.workouts.get(finishedId)).toBeDefined();
    expect(await db.sets.where('workoutId').equals(finishedId).count()).toBe(1);
  });
});

describe('archived exercise recovery & restoreFactoryExercises', () => {
  it('unarchives archived factory exercises and re-adds deleted ones without creating duplicates', async () => {
    await seedIfEmpty();
    const [exWithHistory, exWithoutHistory] = await db.exercises.limit(2).toArray();

    // Log a finished workout for exWithHistory so deleteExercise(..., false) archives it
    await saveDraftWorkout({
      exercises: [{ exerciseId: exWithHistory.id!, sets: [{ weightKg: 42.5, reps: 10 }] }],
    });
    await finishWorkout(await startWorkout());

    await deleteExercise(exWithHistory.id!, false);
    await deleteExercise(exWithoutHistory.id!, false);

    expect(await db.exercises.get(exWithHistory.id!)).toMatchObject({ archived: true, hidden: true });
    expect(await db.exercises.get(exWithoutHistory.id!)).toBeUndefined();

    const restored = await restoreFactoryExercises();
    expect(restored).toEqual({ added: 1, unarchived: 1 });
    expect(await db.exercises.count()).toBe(104);
    expect(await db.exercises.get(exWithHistory.id!)).toMatchObject({ archived: false, hidden: false });
    expect(await chartRowsForExercise(exWithHistory.id!)).toHaveLength(1);

    // Running again is a no-op with zero duplicates
    expect(await restoreFactoryExercises()).toEqual({ added: 0, unarchived: 0 });
    expect(await db.exercises.count()).toBe(104);
  });

  it('restores an archived custom exercise with its history intact', async () => {
    const customId = await db.exercises.add({
      name: 'Cable Rear Delt Pull',
      group: 'Shoulders',
      equipment: 'cable',
      perHand: false,
      custom: true,
      favorite: true,
      hidden: false,
      archived: false,
    });
    await saveDraftWorkout({ exercises: [{ exerciseId: customId, sets: [{ weightKg: 15, reps: 12 }] }] });
    await finishWorkout(await startWorkout());

    await deleteExercise(customId, false);
    expect(await db.exercises.get(customId)).toMatchObject({ archived: true, hidden: true });

    await restoreExercise(customId);
    expect(await db.exercises.get(customId)).toMatchObject({ archived: false, hidden: false, favorite: true });
    expect(await chartRowsForExercise(customId)).toHaveLength(1);
  });
});

describe('wall-clock rest timer recovery', () => {
  it('stays accurate across background sleep / screen lock without intermediate ticks', () => {
    const t0 = 1_700_000_000_000;
    setRestTimerPreset(60);
    startPauseRestTimer(t0);
    expect(getRestTimerSnapshot(t0)).toEqual({ seconds: 60, remaining: 60, running: true });

    // Simulate 45 seconds passing while screen was off (zero interval callbacks fired)
    syncRestTimer(t0 + 45_000);
    expect(getRestTimerSnapshot(t0 + 45_000)).toEqual({ seconds: 60, remaining: 15, running: true });

    // Pause at 15s remaining, wait 30s while paused, confirm no drift while paused
    startPauseRestTimer(t0 + 45_000);
    expect(getRestTimerSnapshot(t0 + 75_000)).toEqual({ seconds: 60, remaining: 15, running: false });

    // Resume and jump past expiration
    startPauseRestTimer(t0 + 75_000);
    syncRestTimer(t0 + 95_000);
    expect(getRestTimerSnapshot(t0 + 95_000)).toEqual({ seconds: 60, remaining: 0, running: false });
  });

  it('adds +15s cleanly both while running and while paused without mutating the preset', () => {
    const t0 = 1_700_000_000_000;
    setRestTimerPreset(60);
    startPauseRestTimer(t0);
    addRestTime(t0 + 10_000);
    expect(getRestTimerSnapshot(t0 + 10_000)).toEqual({ seconds: 60, remaining: 65, running: true });

    // Pause, expire, and tap +15s — preset stays 60s
    syncRestTimer(t0 + 80_000);
    expect(getRestTimerSnapshot(t0 + 80_000)).toEqual({ seconds: 60, remaining: 0, running: false });
    addRestTime(t0 + 80_000);
    expect(getRestTimerSnapshot(t0 + 80_000)).toEqual({ seconds: 60, remaining: 15, running: false });
    resetRestTimer();
    expect(getRestTimerSnapshot(t0 + 80_000)).toEqual({ seconds: 60, remaining: 60, running: false });
  });
});

describe('bodyweight (0 kg) candle repsAtTopWeight', () => {
  it('preserves repsAtTopWeight for 0 kg bodyweight sessions', () => {
    const t1 = Date.parse('2026-11-10T12:00:00+01:00');
    const t2 = Date.parse('2026-11-12T12:00:00+01:00');
    const sessions = sessionsFromSets([
      { workoutId: 1, workoutStartedAt: t1, performedAt: t1, weightKg: 0, reps: 15 },
      { workoutId: 1, workoutStartedAt: t1, performedAt: t1 + 1000, weightKg: 0, reps: 12 },
      { workoutId: 2, workoutStartedAt: t2, performedAt: t2, weightKg: 0, reps: 18 },
    ]);
    const dayCandles = buildCandles(sessions, 'Day', 'reps');
    expect(dayCandles.map(c => ({ topWeightKg: c.topWeightKg, repsAtTopWeight: c.repsAtTopWeight, c: c.c }))).toEqual([
      { topWeightKg: 0, repsAtTopWeight: 15, c: 15 },
      { topWeightKg: 0, repsAtTopWeight: 18, c: 18 },
    ]);
    const [weekCandle] = buildCandles(sessions, 'Week', 'reps');
    expect(weekCandle.topWeightKg).toBe(0);
    expect(weekCandle.repsAtTopWeight).toBe(15);
  });
});

describe('PWA launch shortcut parsing', () => {
  it('routes start-workout and progress shortcuts and cleans query params safely', () => {
    expect(parseLaunchShortcut('?action=start-workout')).toEqual({
      tab: 'workout', autoStartWorkout: true, consumed: true,
    });
    expect(parseLaunchShortcut('?screen=progress')).toEqual({
      tab: 'progress', autoStartWorkout: false, consumed: true,
    });
    expect(parseLaunchShortcut('?screen=invalid')).toEqual({
      tab: 'home', autoStartWorkout: false, consumed: false,
    });
    expect(parseLaunchShortcut('')).toEqual({
      tab: 'home', autoStartWorkout: false, consumed: false,
    });

    expect(stripShortcutParams('https://zankae.github.io/gainz/?action=start-workout')).toBe('/gainz/');
    expect(stripShortcutParams('https://zankae.github.io/gainz/?screen=progress&keep=1#top')).toBe('/gainz/?keep=1#top');
  });
});
