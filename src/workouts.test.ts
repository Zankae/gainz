import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  chartRowsForAllExercises,
  chartRowsForExercise,
  db,
  deleteExercise,
  exportBackup,
  finishWorkout,
  lastPerformance,
  personalBests,
  repairOrderIndices,
  restoreBackup,
  saveDraftWorkout,
  seedIfEmpty,
  startWorkout,
} from './gainz-db';
import { sessionsFromSets } from './gainz-candles';
import { buildVolumePeriods } from './gainz-volume';
import {
  countWorkoutSets,
  deleteFinishedWorkout,
  formatActiveWorkoutSets,
  loadWorkoutForEdit,
  resolveEditedWorkoutTimes,
  saveEditedWorkout,
  stockholmDateTimeToEpoch,
  toWorkoutDateInput,
  toWorkoutTimeInput,
} from './workouts';

beforeEach(async () => {
  db.close();
  await db.delete();
  await db.open();
});

describe('editing finished workouts', () => {
  it('updates exercises, order, sets, and times in place without touching active workouts, drafts, templates, or other tables', async () => {
    await seedIfEmpty();
    const [first, second, third] = await db.exercises.limit(3).toArray();

    // Create two finished workouts
    await saveDraftWorkout({
      exercises: [
        { exerciseId: first.id!, sets: [{ weightKg: 60, reps: 10 }, { weightKg: 65, reps: 8 }] },
        { exerciseId: second.id!, sets: [{ weightKg: 30, reps: 12 }] },
      ],
    });
    const editedId = await startWorkout();
    await finishWorkout(editedId);
    const originalStart = Date.parse('2026-11-10T13:00:00Z'); // 14:00 CET
    const originalEnd = Date.parse('2026-11-10T14:00:00Z');   // 15:00 CET
    await db.workouts.update(editedId, { startedAt: originalStart, endedAt: originalEnd });

    await saveDraftWorkout({
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 50, reps: 10 }] }],
    });
    const otherFinishedId = await startWorkout();
    await finishWorkout(otherFinishedId);
    await db.workouts.update(otherFinishedId, {
      startedAt: Date.parse('2026-11-08T13:00:00Z'),
      endedAt: Date.parse('2026-11-08T13:45:00Z'),
    });

    // Also create an active workout, staged draft, template, bodyweight, and setting
    await saveDraftWorkout({
      exercises: [{ exerciseId: third.id!, sets: [{ weightKg: 20, reps: 15 }] }],
    });
    const activeId = await startWorkout();
    await saveDraftWorkout({
      exercises: [{ exerciseId: second.id!, sets: [{ weightKg: 15, reps: 10 }] }],
    });
    await db.templates.add({
      name: 'Upper',
      exerciseIds: [first.id!],
      draftJson: JSON.stringify({ exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 60, reps: 8 }] }] }),
      lastUsedAt: 123,
    });
    await db.bodyweight.add({ at: 456, kg: 75.5 });
    await db.settings.put({ key: 'theme', value: 'dark' });

    const untouchedBefore = await Promise.all([
      db.exercises.toArray(),
      db.templates.toArray(),
      db.bodyweight.toArray(),
      db.settings.toArray(),
      db.workouts.get(otherFinishedId),
      db.workoutExercises.where('workoutId').equals(otherFinishedId).toArray(),
      db.sets.where('workoutId').equals(otherFinishedId).toArray(),
      db.workouts.get(activeId),
      db.workoutExercises.where('workoutId').equals(activeId).toArray(),
      db.sets.where('workoutId').equals(activeId).toArray(),
    ]);

    const newStart = Date.parse('2026-11-11T15:30:00Z'); // 16:30 CET
    const newEnd = Date.parse('2026-11-11T16:45:00Z');   // 17:45 CET

    // Reorder (second -> third -> first), edit weights/reps (including 0 kg bodyweight), add/remove sets
    const updated = await saveEditedWorkout(editedId, {
      startedAt: newStart,
      endedAt: newEnd,
      exercises: [
        { exerciseId: second.id!, sets: [{ weightKg: 0, reps: 15 }, { weightKg: 32.5, reps: 10 }] },
        { exerciseId: third.id!, sets: [{ weightKg: 22.75, reps: 12 }] },
        { exerciseId: first.id!, sets: [{ weightKg: 82.5, reps: 6 }, { weightKg: 82.5, reps: 5 }, { weightKg: 75, reps: 8 }] },
      ],
    });

    expect(updated).toEqual({ id: editedId, startedAt: newStart, endedAt: newEnd });

    // Load back via loadWorkoutForEdit
    const loaded = await loadWorkoutForEdit(editedId);
    expect(loaded.workout).toEqual(updated);
    expect(loaded.exercises.map(ex => ex.exerciseId)).toEqual([second.id, third.id, first.id]);
    expect(loaded.exercises[0].sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 0, reps: 15 },
      { order: 1, weightKg: 32.5, reps: 10 },
    ]);
    expect(loaded.exercises[2].sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 82.5, reps: 6 },
      { order: 1, weightKg: 82.5, reps: 5 },
      { order: 2, weightKg: 75, reps: 8 },
    ]);

    // Order integrity & chronological performedAt anchored to startedAt
    const allSets = await db.sets.where('workoutId').equals(editedId).toArray();
    expect(allSets.every(s => s.performedAt >= newStart && s.performedAt < newStart + 100)).toBe(true);
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });

    // Other tables & workouts completely untouched
    const untouchedAfter = await Promise.all([
      db.exercises.toArray(),
      db.templates.toArray(),
      db.bodyweight.toArray(),
      db.settings.toArray(),
      db.workouts.get(otherFinishedId),
      db.workoutExercises.where('workoutId').equals(otherFinishedId).toArray(),
      db.sets.where('workoutId').equals(otherFinishedId).toArray(),
      db.workouts.get(activeId),
      db.workoutExercises.where('workoutId').equals(activeId).toArray(),
      db.sets.where('workoutId').equals(activeId).toArray(),
    ]);
    expect(untouchedAfter).toEqual(untouchedBefore);

    // Downstream views: PBs, candles, volume, and lastPerformance all reflect edits
    const pbs = await personalBests();
    expect(pbs.find(pb => pb.exercise.id === first.id)?.weight).toBe(82.5);
    expect(pbs.find(pb => pb.exercise.id === third.id)?.weight).toBe(22.75);

    const firstSessions = sessionsFromSets(await chartRowsForExercise(first.id!));
    expect(firstSessions).toHaveLength(2);
    expect(firstSessions[1]).toMatchObject({
      at: newStart,
      topWeightKg: 82.5,
      repsAtTopWeight: 6, // first set at 82.5 wins
      sets: 3,
      volumeKg: 82.5 * 6 + 82.5 * 5 + 75 * 8,
    });

    const dayVolumes = buildVolumePeriods(await chartRowsForAllExercises(), 'Day');
    const editedDay = dayVolumes.find(period => period.key === '2026-11-11');
    expect(editedDay).toMatchObject({
      workouts: 1,
      exercises: 3,
      sets: 6,
      volumeKg: 0 * 15 + 32.5 * 10 + 22.75 * 12 + 82.5 * 6 + 82.5 * 5 + 75 * 8,
    });

    const latestFirst = await lastPerformance(first.id!);
    expect(latestFirst.map(s => ({ weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { weightKg: 82.5, reps: 6 },
      { weightKg: 82.5, reps: 5 },
      { weightKg: 75, reps: 8 },
    ]);

    // Survives backup export & restore verbatim
    const backup = await exportBackup();
    await restoreBackup(backup);
    const afterRestore = await loadWorkoutForEdit(editedId);
    expect(afterRestore.exercises.map(ex => ex.exerciseId)).toEqual([second.id, third.id, first.id]);
    expect(afterRestore.exercises[2].sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 82.5, reps: 6 },
      { order: 1, weightKg: 82.5, reps: 5 },
      { order: 2, weightKg: 75, reps: 8 },
    ]);
  });

  it('allows editing a finished workout that contains an archived exercise', async () => {
    await seedIfEmpty();
    const [first] = await db.exercises.limit(1).toArray();
    await saveDraftWorkout({
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 50, reps: 8 }] }],
    });
    const workoutId = await startWorkout();
    await finishWorkout(workoutId);

    // Archive the exercise while preserving its history
    await deleteExercise(first.id!, false);
    expect(await db.exercises.get(first.id!)).toMatchObject({ archived: true, hidden: true });

    const loaded = await loadWorkoutForEdit(workoutId);
    expect(loaded.exercises[0].exercise?.id).toBe(first.id);

    await saveEditedWorkout(workoutId, {
      startedAt: loaded.workout.startedAt,
      endedAt: loaded.workout.endedAt,
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 52.5, reps: 10 }] }],
    });

    const reloaded = await loadWorkoutForEdit(workoutId);
    expect(reloaded.exercises[0].sets.map(s => ({ weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { weightKg: 52.5, reps: 10 },
    ]);
  });

  it('rejects invalid edits without partial writes and never allows editing active workouts', async () => {
    await seedIfEmpty();
    const [first] = await db.exercises.limit(1).toArray();

    await saveDraftWorkout({
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 40, reps: 10 }] }],
    });
    const finishedId = await startWorkout();
    await finishWorkout(finishedId);
    const finished = (await db.workouts.get(finishedId))!;

    await saveDraftWorkout({
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 45, reps: 8 }] }],
    });
    const activeId = await startWorkout();

    const snapshotSets = await db.sets.where('workoutId').equals(finishedId).toArray();
    const snapshotWes = await db.workoutExercises.where('workoutId').equals(finishedId).toArray();

    await expect(saveEditedWorkout(finishedId, {
      startedAt: finished.startedAt,
      endedAt: finished.endedAt,
      exercises: [],
    })).rejects.toThrow('at least one exercise');

    await expect(saveEditedWorkout(finishedId, {
      startedAt: finished.startedAt,
      endedAt: finished.endedAt,
      exercises: [{ exerciseId: first.id!, sets: [] }],
    })).rejects.toThrow('at least one set');

    await expect(saveEditedWorkout(finishedId, {
      startedAt: finished.startedAt,
      endedAt: finished.endedAt,
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 40, reps: 0 }] }],
    })).rejects.toThrow('at least 1 rep');

    await expect(saveEditedWorkout(finishedId, {
      startedAt: finished.startedAt,
      endedAt: finished.endedAt,
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: -5, reps: 10 }] }],
    })).rejects.toThrow();

    await expect(saveEditedWorkout(finishedId, {
      startedAt: finished.startedAt,
      endedAt: finished.endedAt,
      exercises: [{ exerciseId: 999999, sets: [{ weightKg: 40, reps: 10 }] }],
    })).rejects.toThrow('no longer in your library');

    await expect(saveEditedWorkout(finishedId, {
      startedAt: finished.endedAt,
      endedAt: finished.startedAt,
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 40, reps: 10 }] }],
    })).rejects.toThrow('after start time');

    await expect(saveEditedWorkout(activeId, {
      startedAt: 1000,
      endedAt: 2000,
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 40, reps: 10 }] }],
    })).rejects.toThrow('Active workouts');

    await expect(loadWorkoutForEdit(activeId)).rejects.toThrow('Finish this workout');

    await expect(saveEditedWorkout(999999, {
      startedAt: 1000,
      endedAt: 2000,
      exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 40, reps: 10 }] }],
    })).rejects.toThrow('no longer exists');

    // Original finished workout untouched
    expect(await db.workouts.get(finishedId)).toEqual(finished);
    expect(await db.workoutExercises.where('workoutId').equals(finishedId).toArray()).toEqual(snapshotWes);
    expect(await db.sets.where('workoutId').equals(finishedId).toArray()).toEqual(snapshotSets);
  });

  it('deletes a finished workout cleanly while refusing to delete active workouts', async () => {
    await seedIfEmpty();
    const [first] = await db.exercises.limit(1).toArray();

    await saveDraftWorkout({ exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 40, reps: 10 }] }] });
    const w1 = await startWorkout();
    await finishWorkout(w1);

    await saveDraftWorkout({ exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 50, reps: 10 }] }] });
    const w2 = await startWorkout();
    await finishWorkout(w2);

    await saveDraftWorkout({ exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 60, reps: 10 }] }] });
    const activeId = await startWorkout();

    await expect(deleteFinishedWorkout(activeId)).rejects.toThrow('Active workouts');
    expect(await db.workouts.get(activeId)).toBeDefined();

    await deleteFinishedWorkout(w1);
    expect(await db.workouts.get(w1)).toBeUndefined();
    expect(await db.workoutExercises.where('workoutId').equals(w1).count()).toBe(0);
    expect(await db.sets.where('workoutId').equals(w1).count()).toBe(0);

    // Other finished workout and active workout remain intact
    expect(await db.workouts.get(w2)).toBeDefined();
    expect(await db.sets.where('workoutId').equals(w2).count()).toBe(1);
    expect(await db.workouts.get(activeId)).toBeDefined();

    // Deleting an already-deleted ID is a safe no-op
    await deleteFinishedWorkout(w1);
  });
});

describe('Stockholm workout date and time editing helpers', () => {
  it('round-trips CET (winter) and CEST (summer) wall-clock dates and times accurately', () => {
    const winter = Date.parse('2026-12-01T13:30:00Z'); // 14:30 CET
    expect(toWorkoutDateInput(winter)).toBe('2026-12-01');
    expect(toWorkoutTimeInput(winter)).toBe('14:30');
    expect(stockholmDateTimeToEpoch('2026-12-01', '14:30')).toBe(winter);

    const summer = Date.parse('2026-07-15T12:45:00Z'); // 14:45 CEST
    expect(toWorkoutDateInput(summer)).toBe('2026-07-15');
    expect(toWorkoutTimeInput(summer)).toBe('14:45');
    expect(stockholmDateTimeToEpoch('2026-07-15', '14:45')).toBe(summer);
  });

  it('preserves exact timestamps when inputs are unchanged, rolls overnight end times, and validates bad inputs', () => {
    const original = {
      startedAt: Date.parse('2026-12-01T13:30:27.456Z'), // 14:30 CET
      endedAt: Date.parse('2026-12-01T14:25:12.789Z'),   // 15:25 CET
    };
    expect(resolveEditedWorkoutTimes(original, '2026-12-01', '14:30', '15:25')).toEqual(original);

    // Overnight workout: 23:30 -> 00:45 rolls to next calendar day (month rollover too)
    const overnight = resolveEditedWorkoutTimes(original, '2026-11-30', '23:30', '00:45');
    expect(overnight).toEqual({
      startedAt: Date.parse('2026-11-30T22:30:00Z'),
      endedAt: Date.parse('2026-11-30T23:45:00Z'),
    });

    // Sub-minute workout whose date is moved keeps its duration
    const shortWorkout = {
      startedAt: Date.parse('2026-12-01T13:30:10Z'),
      endedAt: Date.parse('2026-12-01T13:30:45Z'),
    };
    const movedShort = resolveEditedWorkoutTimes(shortWorkout, '2026-12-02', '14:30', '14:30');
    expect(movedShort.endedAt - movedShort.startedAt).toBe(35_000);
    expect(toWorkoutDateInput(movedShort.startedAt)).toBe('2026-12-02');

    // Editing start/end to the exact same minute fails clearly
    expect(() => resolveEditedWorkoutTimes(original, '2026-12-01', '14:30', '14:30')).toThrow('different');

    // Invalid calendar date fails clearly
    expect(() => stockholmDateTimeToEpoch('2026-02-31', '14:00')).toThrow('valid date');
  });
});

describe('active workout set counter', () => {
  it('counts total and completed (reps > 0) sets across all exercises', () => {
    expect(countWorkoutSets([])).toEqual({ totalSets: 0, completedSets: 0 });
    expect(countWorkoutSets([
      { sets: [{ reps: 0 }] },
    ])).toEqual({ totalSets: 1, completedSets: 0 });
    expect(countWorkoutSets([
      { sets: [{ reps: 10 }, { reps: 8 }, { reps: 8 }] },
      { sets: [{ reps: 12 }, { reps: 0 }] },
    ])).toEqual({ totalSets: 5, completedSets: 4 });
    expect(countWorkoutSets([
      { sets: [{ reps: 10 }, { reps: 10 }] },
      { sets: [{ reps: 12 }] },
    ])).toEqual({ totalSets: 3, completedSets: 3 });
  });

  it('formats singular, plural, and partially logged set counts cleanly', () => {
    expect(formatActiveWorkoutSets({ totalSets: 0, completedSets: 0 })).toBe('0 sets');
    expect(formatActiveWorkoutSets({ totalSets: 1, completedSets: 0 })).toBe('0 / 1 set');
    expect(formatActiveWorkoutSets({ totalSets: 1, completedSets: 1 })).toBe('1 set');
    expect(formatActiveWorkoutSets({ totalSets: 12, completedSets: 0 })).toBe('0 / 12 sets');
    expect(formatActiveWorkoutSets({ totalSets: 12, completedSets: 9 })).toBe('9 / 12 sets');
    expect(formatActiveWorkoutSets({ totalSets: 12, completedSets: 12 })).toBe('12 sets');
  });
});
