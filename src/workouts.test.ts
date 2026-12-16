import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addExerciseToWorkout,
  addSetToWorkoutExercise,
  chartRowsForAllExercises,
  chartRowsForExercise,
  copyLastTimeSets,
  db,
  deleteExercise,
  deleteSetFromWorkout,
  exportBackup,
  finishWorkout,
  getActiveWorkout,
  getDraftWorkout,
  lastPerformance,
  normalizeWorkoutNote,
  personalBests,
  personalBestWeight,
  reorderWorkoutExercises,
  repairOrderIndices,
  replaceWorkoutExerciseSets,
  restoreBackup,
  saveDraftWorkout,
  seedIfEmpty,
  startWorkout,
  updateActiveWorkoutNote,
} from './gainz-db';
import { buildCandles, sessionsFromSets } from './gainz-candles';
import { buildVolumePeriods } from './gainz-volume';
import { applyTemplateToActiveWorkout, saveTemplate } from './templates';
import {
  buildPersonalBestSet,
  continueFinishedWorkout,
  countWorkoutSets,
  deleteFinishedWorkout,
  formatActiveWorkoutSets,
  loadWorkoutForEdit,
  moveExerciseInList,
  PERSONAL_BEST_DEFAULT_REPS,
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

describe('workout notes lifecycle, editing, backup, and chart feeds', () => {
  it('carries draft notes into active workouts, auto-saves live edits, and trims/commits on finish', async () => {
    await seedIfEmpty();
    const [ex1, ex2] = await db.exercises.limit(2).toArray();

    expect(normalizeWorkoutNote('  Great session  ')).toBe('Great session');
    expect(normalizeWorkoutNote('   \n\t  ')).toBeUndefined();
    expect(normalizeWorkoutNote(null)).toBeUndefined();

    // Draft note persists before starting
    await saveDraftWorkout({
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 60, reps: 8 }, { weightKg: 65, reps: 6 }] }],
      note: 'Warmup felt strong ',
    });
    expect((await getDraftWorkout())?.note).toBe('Warmup felt strong ');

    // Starting transfers the draft note to the active workout
    const workoutId = await startWorkout();
    expect(await getDraftWorkout()).toBeUndefined();
    expect((await db.workouts.get(workoutId))?.note).toBe('Warmup felt strong ');

    // Live edits while active update DB immediately; clearing removes the note property
    await updateActiveWorkoutNote(workoutId, '   ');
    expect('note' in ((await db.workouts.get(workoutId)) ?? {})).toBe(false);

    await updateActiveWorkoutNote(workoutId, '  Shoulder felt solid\nReady for +2.5kg next time  ');
    expect((await db.workouts.get(workoutId))?.note).toBe('  Shoulder felt solid\nReady for +2.5kg next time  ');

    // Finishing trims and commits the note (preserving internal newlines)
    await finishWorkout(workoutId);
    const finished = await db.workouts.get(workoutId);
    expect(finished?.note).toBe('Shoulder felt solid\nReady for +2.5kg next time');

    // updateActiveWorkoutNote must never modify an already finished workout
    await updateActiveWorkoutNote(workoutId, 'Should be ignored');
    expect((await db.workouts.get(workoutId))?.note).toBe('Shoulder felt solid\nReady for +2.5kg next time');

    // Explicit noteOverride on finishWorkout atomically overrides/clears active note
    await saveDraftWorkout({
      exercises: [{ exerciseId: ex2.id!, sets: [{ weightKg: 40, reps: 10 }] }],
      note: 'Temporary active note',
    });
    const clearedId = await startWorkout();
    await finishWorkout(clearedId, '   ');
    const clearedWorkout = await db.workouts.get(clearedId);
    expect('note' in (clearedWorkout ?? {})).toBe(false);
  });

  it('allows adding, editing, preserving, and clearing notes on finished workouts via saveEditedWorkout and preserves them in backups', async () => {
    await seedIfEmpty();
    const [ex1] = await db.exercises.limit(1).toArray();

    await saveDraftWorkout({
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 70, reps: 8 }] }],
    });
    const workoutId = await startWorkout();
    await finishWorkout(workoutId);
    const initial = (await db.workouts.get(workoutId))!;
    expect('note' in initial).toBe(false);

    // Add a note afterwards in History edit
    const added = await saveEditedWorkout(workoutId, {
      startedAt: initial.startedAt,
      endedAt: initial.endedAt,
      note: '  Felt sluggish at first, strong finish  ',
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 70, reps: 8 }] }],
    });
    expect(added.note).toBe('Felt sluggish at first, strong finish');
    expect((await loadWorkoutForEdit(workoutId)).workout.note).toBe('Felt sluggish at first, strong finish');

    // Omitting `note` preserves the existing note
    const preserved = await saveEditedWorkout(workoutId, {
      startedAt: initial.startedAt,
      endedAt: initial.endedAt,
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 72.5, reps: 8 }] }],
    });
    expect(preserved.note).toBe('Felt sluggish at first, strong finish');

    // Backup export & restore preserves notes verbatim and normalizes legacy/empty notes
    const backup = await exportBackup();
    expect(backup.workouts.find(w => w.id === workoutId)?.note).toBe('Felt sluggish at first, strong finish');
    await restoreBackup({
      ...backup,
      workouts: [
        ...backup.workouts,
        { id: 999, startedAt: initial.startedAt - 86_400_000, endedAt: initial.startedAt - 82_800_000, note: '   ' },
      ],
    });
    expect((await db.workouts.get(workoutId))?.note).toBe('Felt sluggish at first, strong finish');
    expect('note' in ((await db.workouts.get(999)) ?? {})).toBe(false);

    // Clearing the note removes the property completely
    const cleared = await saveEditedWorkout(workoutId, {
      startedAt: initial.startedAt,
      endedAt: initial.endedAt,
      note: '   ',
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 72.5, reps: 8 }] }],
    });
    expect('note' in cleared).toBe(false);
    expect('note' in ((await db.workouts.get(workoutId)) ?? {})).toBe(false);
  });

  it('propagates workout notes once per workout into chart rows, candles, and volume periods', async () => {
    await seedIfEmpty();
    const [ex1, ex2] = await db.exercises.limit(2).toArray();

    // Workout 1 (with note, multiple exercises & sets)
    await saveDraftWorkout({
      exercises: [
        { exerciseId: ex1.id!, sets: [{ weightKg: 80, reps: 8 }, { weightKg: 85, reps: 6 }] },
        { exerciseId: ex2.id!, sets: [{ weightKg: 40, reps: 12 }, { weightKg: 40, reps: 10 }] },
      ],
    });
    const w1 = await startWorkout();
    await finishWorkout(w1, 'Heavy push day PR');
    const t1 = Date.parse('2026-11-09T17:00:00+01:00');
    await db.workouts.update(w1, { startedAt: t1, endedAt: t1 + 3_600_000 });

    // Workout 2 (same week, no note)
    await saveDraftWorkout({
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 82.5, reps: 8 }] }],
    });
    const w2 = await startWorkout();
    await finishWorkout(w2);
    const t2 = Date.parse('2026-11-11T17:00:00+01:00');
    await db.workouts.update(w2, { startedAt: t2, endedAt: t2 + 3_600_000 });

    // Workout 3 (same week, with note, earlier timestamp than DB insert order to test chronological sort)
    await saveDraftWorkout({
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 75, reps: 10 }] }],
    });
    const w3 = await startWorkout();
    await finishWorkout(w3, 'Lighter technique session');
    const t3 = Date.parse('2026-11-13T17:00:00+01:00');
    await db.workouts.update(w3, { startedAt: t3, endedAt: t3 + 3_600_000 });

    // Strength candles: one note per noted workout, deduplicated across sets
    const ex1Rows = await chartRowsForExercise(ex1.id!);
    const sessions = sessionsFromSets(ex1Rows);
    expect(sessions.map(s => s.note)).toEqual([
      'Heavy push day PR',
      undefined,
      'Lighter technique session',
    ]);

    const dayCandles = buildCandles(sessions, 'Day', 'weight');
    expect(dayCandles[0].notes).toEqual([{ at: t1, note: 'Heavy push day PR' }]);
    expect(dayCandles[1].notes).toBeUndefined();
    expect(dayCandles[2].notes).toEqual([{ at: t3, note: 'Lighter technique session' }]);

    const [weekCandle] = buildCandles(sessions, 'Week', 'weight');
    expect(weekCandle.notes).toEqual([
      { at: t1, note: 'Heavy push day PR' },
      { at: t3, note: 'Lighter technique session' },
    ]);

    // Total volume: one note per noted workout across multiple exercises & sets, sorted chronologically
    const allRows = await chartRowsForAllExercises();
    const reversedRows = [...allRows].reverse();
    const [weekVolume] = buildVolumePeriods(reversedRows, 'Week');
    expect(weekVolume.workouts).toBe(3);
    expect(weekVolume.notes).toEqual([
      { at: t1, note: 'Heavy push day PR' },
      { at: t3, note: 'Lighter technique session' },
    ]);
  });
});

describe('continuing finished workouts', () => {
  it('reopens a finished workout preserving start time, note, exercises, and sets, and supports logging more sets before re-finishing', async () => {
    await seedIfEmpty();
    const [ex1, ex2, ex3] = await db.exercises.limit(3).toArray();

    // Earlier finished workout to verify lastPerformance excludes the resumed workout
    await saveDraftWorkout({
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 50, reps: 10 }] }],
    });
    const priorId = await startWorkout();
    await finishWorkout(priorId);
    const priorStart = Date.parse('2026-12-01T10:00:00Z');
    await db.workouts.update(priorId, { startedAt: priorStart, endedAt: priorStart + 1_800_000 });

    // Workout the user accidentally finished early
    await saveDraftWorkout({
      exercises: [
        { exerciseId: ex1.id!, sets: [{ weightKg: 60, reps: 8 }, { weightKg: 62.5, reps: 8 }] },
        { exerciseId: ex2.id!, sets: [{ weightKg: 30, reps: 12 }] },
      ],
      note: 'Accidentally hit finish halfway through',
    });
    const workoutId = await startWorkout();
    await finishWorkout(workoutId);
    const original = (await db.workouts.get(workoutId))!;
    expect(original.endedAt).toBeGreaterThan(0);

    // Unrelated staged draft & template should remain untouched
    await saveDraftWorkout({
      exercises: [{ exerciseId: ex3.id!, sets: [{ weightKg: 20, reps: 15 }] }],
    });
    const draftBefore = await getDraftWorkout();

    const resumed = await continueFinishedWorkout(workoutId);
    expect(resumed).toEqual({
      id: workoutId,
      startedAt: original.startedAt,
      endedAt: 0,
      note: 'Accidentally hit finish halfway through',
    });
    expect(await getActiveWorkout()).toEqual(resumed);
    expect(await getDraftWorkout()).toEqual(draftBefore);

    // While active, resumed workout is temporarily excluded from finished charts & lastPerformance
    expect((await lastPerformance(ex1.id!, workoutId)).map(s => s.weightKg)).toEqual([50]);
    expect((await chartRowsForExercise(ex1.id!)).every(r => r.workoutId !== workoutId)).toBe(true);

    // Keep logging: add another set to ex1, add a new exercise ex3, update note
    const wes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(wes.map(we => we.exerciseId)).toEqual([ex1.id, ex2.id]);

    const addedSet = await addSetToWorkoutExercise(wes[0].id!, { weightKg: 65, reps: 6 });
    expect(addedSet.order).toBe(2);

    const addedEx = await addExerciseToWorkout(workoutId, ex3.id!);
    expect(addedEx.workoutExercise.order).toBe(2);
    await db.sets.update(addedEx.initialSet.id!, { weightKg: 25, reps: 12 });

    await updateActiveWorkoutNote(workoutId, 'Finished all sets after continuing');

    // Finish again
    await finishWorkout(workoutId);
    expect(await getActiveWorkout()).toBeUndefined();

    const refinalized = (await db.workouts.get(workoutId))!;
    expect(refinalized.startedAt).toBe(original.startedAt);
    expect(refinalized.endedAt).toBeGreaterThanOrEqual(original.endedAt);
    expect(refinalized.note).toBe('Finished all sets after continuing');

    const loaded = await loadWorkoutForEdit(workoutId);
    expect(loaded.exercises.map(ex => ex.exerciseId)).toEqual([ex1.id, ex2.id, ex3.id]);
    expect(loaded.exercises[0].sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 60, reps: 8 },
      { order: 1, weightKg: 62.5, reps: 8 },
      { order: 2, weightKg: 65, reps: 6 },
    ]);
    expect(loaded.exercises[2].sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 25, reps: 12 },
    ]);
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });

    // Downstream PBs & charts now reflect the newly added sets
    const pbs = await personalBests();
    expect(pbs.find(pb => pb.exercise.id === ex1.id)?.weight).toBe(65);
    expect(pbs.find(pb => pb.exercise.id === ex3.id)?.weight).toBe(25);
  });

  it('refuses to create a second active workout unless discardActive is true, and rejects invalid targets', async () => {
    await seedIfEmpty();
    const [ex1, ex2] = await db.exercises.limit(2).toArray();

    await saveDraftWorkout({
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 70, reps: 8 }] }],
    });
    const finishedId = await startWorkout();
    await finishWorkout(finishedId);
    const finishedBefore = (await db.workouts.get(finishedId))!;

    await saveDraftWorkout({
      exercises: [{ exerciseId: ex2.id!, sets: [{ weightKg: 40, reps: 10 }] }],
    });
    const activeId = await startWorkout();

    // Non-existent and already-active workouts are rejected
    await expect(continueFinishedWorkout(999999)).rejects.toThrow('no longer exists');
    await expect(continueFinishedWorkout(activeId)).rejects.toThrow('already active');

    // Refuses to overwrite existing active workout by default
    await expect(continueFinishedWorkout(finishedId)).rejects.toThrow('active workout');
    expect(await db.workouts.get(finishedId)).toEqual(finishedBefore);
    expect((await getActiveWorkout())?.id).toBe(activeId);

    // Explicitly discarding the active workout atomically removes it and reopens the finished one
    const resumed = await continueFinishedWorkout(finishedId, { discardActive: true });
    expect(resumed.id).toBe(finishedId);
    expect(resumed.endedAt).toBe(0);
    expect(await db.workouts.where('endedAt').equals(0).count()).toBe(1);
    expect(await db.workouts.get(activeId)).toBeUndefined();
    expect(await db.workoutExercises.where('workoutId').equals(activeId).count()).toBe(0);
    expect(await db.sets.where('workoutId').equals(activeId).count()).toBe(0);
  });

  it('seeds a placeholder set if a resumed workout exercise somehow had zero sets', async () => {
    await seedIfEmpty();
    const [ex1] = await db.exercises.limit(1).toArray();
    const workoutId = await db.workouts.add({ startedAt: 1000, endedAt: 2000 });
    const weId = await db.workoutExercises.add({ workoutId, exerciseId: ex1.id!, order: 0 });

    await continueFinishedWorkout(workoutId);
    const sets = await db.sets.where('workoutExerciseId').equals(weId).toArray();
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ workoutId, exerciseId: ex1.id!, order: 0, weightKg: 0, reps: 0 });
  });

  it('logs everything accurately end-to-end across finish -> continue -> reload template (skipping 2 logged exercises) -> complete remaining exercises -> finish', async () => {
    await seedIfEmpty();
    const [ex1, ex2, ex3, ex4, ex5, ex6] = await db.exercises.limit(6).toArray();

    // Prior history so "Use Last Time" works on ex4
    await saveDraftWorkout({
      exercises: [
        { exerciseId: ex4.id!, sets: [{ weightKg: 55, reps: 10 }, { weightKg: 55, reps: 9 }] },
      ],
    });
    const priorId = await startWorkout();
    await finishWorkout(priorId);
    const priorStart = Date.parse('2026-12-01T16:00:00Z');
    await db.workouts.update(priorId, { startedAt: priorStart, endedAt: priorStart + 2_400_000 });

    // Create a 6-exercise template (like a routine day with 3 placeholder sets each)
    const template = await saveTemplate(undefined, 'Full Session', [
      { exerciseId: ex1.id!, sets: [{ weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }] },
      { exerciseId: ex2.id!, sets: [{ weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }] },
      { exerciseId: ex3.id!, sets: [{ weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }] },
      { exerciseId: ex4.id!, sets: [{ weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }] },
      { exerciseId: ex5.id!, sets: [{ weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }] },
      { exerciseId: ex6.id!, sets: [{ weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }] },
    ]);

    // 1. Start workout from template and log the first 2 exercises
    await saveDraftWorkout({
      exercises: template.exerciseIds.map(exerciseId => ({
        exerciseId,
        sets: [{ weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }],
      })),
    });
    const workoutId = await startWorkout();
    const initialStartedAt = (await db.workouts.get(workoutId))!.startedAt;
    const initialWes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);

    // Log 3 sets on ex1 and 2 sets (leaving 3rd at 0 reps) on ex2
    const ex1Sets = (await db.sets.where('workoutExerciseId').equals(initialWes[0].id!).toArray()).sort((a, b) => a.order - b.order);
    await db.sets.update(ex1Sets[0].id!, { weightKg: 70, reps: 10 });
    await db.sets.update(ex1Sets[1].id!, { weightKg: 72.5, reps: 8 });
    await db.sets.update(ex1Sets[2].id!, { weightKg: 72.5, reps: 7 });

    const ex2Sets = (await db.sets.where('workoutExerciseId').equals(initialWes[1].id!).toArray()).sort((a, b) => a.order - b.order);
    await db.sets.update(ex2Sets[0].id!, { weightKg: 40, reps: 12 });
    await db.sets.update(ex2Sets[1].id!, { weightKg: 42.5, reps: 10 });

    // 2. Accidentally finish early — ex3..ex6 and ex2's unlogged 3rd set are pruned
    await finishWorkout(workoutId);
    expect(await db.workoutExercises.where('workoutId').equals(workoutId).count()).toBe(2);
    expect(await db.sets.where('workoutId').equals(workoutId).count()).toBe(5);

    // 3. Continue the finished workout
    const resumed = await continueFinishedWorkout(workoutId);
    expect(resumed.startedAt).toBe(initialStartedAt);
    expect(resumed.endedAt).toBe(0);

    // 4. Reload the same template into the active workout — ex1 and ex2 are skipped, ex3..ex6 added
    const applied = await applyTemplateToActiveWorkout(workoutId, template);
    expect(applied.skippedCount).toBe(2);
    expect(applied.added.map(item => item.exercise.id)).toEqual([ex3.id, ex4.id, ex5.id, ex6.id]);

    // 5. Log remaining exercises with realistic edits:
    //    - Add a 3rd set to already-existing ex2
    const resumedWes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(resumedWes.map(we => we.exerciseId)).toEqual([ex1.id, ex2.id, ex3.id, ex4.id, ex5.id, ex6.id]);
    await addSetToWorkoutExercise(resumedWes[1].id!, { weightKg: 42.5, reps: 9 });

    //    - Log sets on template-loaded ex3, deleting its middle placeholder set first
    const [addedEx3, addedEx4, addedEx5] = applied.added;
    await db.sets.update(addedEx3.sets[0].id!, { weightKg: 30, reps: 12 });
    await deleteSetFromWorkout(addedEx3.sets[1].id!);
    await db.sets.update(addedEx3.sets[2].id!, { weightKg: 32.5, reps: 10 });

    //    - Use Last Time on template-loaded ex4, then add a 3rd set
    const lastEx4 = await lastPerformance(ex4.id!, workoutId);
    expect(lastEx4.map(s => ({ weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { weightKg: 55, reps: 10 },
      { weightKg: 55, reps: 9 },
    ]);
    await copyLastTimeSets(addedEx4.workoutExercise.id!, lastEx4);
    await addSetToWorkoutExercise(addedEx4.workoutExercise.id!, { weightKg: 57.5, reps: 8 });

    //    - Log 2 sets on template-loaded ex5
    await db.sets.update(addedEx5.sets[0].id!, { weightKg: 20, reps: 15 });
    await db.sets.update(addedEx5.sets[1].id!, { weightKg: 22.5, reps: 12 });

    //    - Leave template-loaded ex6 at 0 reps (skipped at the gym; should be pruned cleanly on finish)
    await updateActiveWorkoutNote(workoutId, 'Continued after accidental finish and crushed it');

    // 6. Actually finish the workout
    await finishWorkout(workoutId);

    // Verify only 1 workout exists for this session (plus the prior workout)
    expect(await db.workouts.where('endedAt').equals(0).count()).toBe(0);
    const finalWorkout = (await db.workouts.get(workoutId))!;
    expect(finalWorkout.startedAt).toBe(initialStartedAt);
    expect(finalWorkout.endedAt).toBeGreaterThan(initialStartedAt);
    expect(finalWorkout.note).toBe('Continued after accidental finish and crushed it');

    // Verify History / WorkoutEditor load returns exact 5 completed exercises & 13 completed sets in order
    const loaded = await loadWorkoutForEdit(workoutId);
    expect(loaded.exercises.map(ex => ex.exerciseId)).toEqual([ex1.id, ex2.id, ex3.id, ex4.id, ex5.id]);
    expect(loaded.exercises.map(ex => ex.sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps })))).toEqual([
      [
        { order: 0, weightKg: 70, reps: 10 },
        { order: 1, weightKg: 72.5, reps: 8 },
        { order: 2, weightKg: 72.5, reps: 7 },
      ],
      [
        { order: 0, weightKg: 40, reps: 12 },
        { order: 1, weightKg: 42.5, reps: 10 },
        { order: 2, weightKg: 42.5, reps: 9 },
      ],
      [
        { order: 0, weightKg: 30, reps: 12 },
        { order: 1, weightKg: 32.5, reps: 10 },
      ],
      [
        { order: 0, weightKg: 55, reps: 10 },
        { order: 1, weightKg: 55, reps: 9 },
        { order: 2, weightKg: 57.5, reps: 8 },
      ],
      [
        { order: 0, weightKg: 20, reps: 15 },
        { order: 1, weightKg: 22.5, reps: 12 },
      ],
    ]);

    // Verify zero order/timestamp corruption
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });

    // Verify Progress charts, Total Volume, PBs, and Last Time all include every exercise accurately
    const ex1Sessions = sessionsFromSets(await chartRowsForExercise(ex1.id!));
    expect(ex1Sessions).toHaveLength(1);
    expect(ex1Sessions[0]).toMatchObject({ at: initialStartedAt, topWeightKg: 72.5, repsAtTopWeight: 8, sets: 3 });

    const ex4Sessions = sessionsFromSets(await chartRowsForExercise(ex4.id!));
    expect(ex4Sessions).toHaveLength(2);
    expect(ex4Sessions[1]).toMatchObject({ at: initialStartedAt, topWeightKg: 57.5, repsAtTopWeight: 8, sets: 3 });

    const allVolumeDays = buildVolumePeriods(await chartRowsForAllExercises(), 'Day');
    const todayVolume = allVolumeDays[allVolumeDays.length - 1];
    const expectedVolume =
      70 * 10 + 72.5 * 8 + 72.5 * 7 +
      40 * 12 + 42.5 * 10 + 42.5 * 9 +
      30 * 12 + 32.5 * 10 +
      55 * 10 + 55 * 9 + 57.5 * 8 +
      20 * 15 + 22.5 * 12;
    expect(todayVolume).toMatchObject({
      workouts: 1,
      exercises: 5,
      sets: 13,
      volumeKg: expectedVolume,
    });

    const pbs = await personalBests();
    expect(pbs.find(pb => pb.exercise.id === ex1.id)?.weight).toBe(72.5);
    expect(pbs.find(pb => pb.exercise.id === ex2.id)?.weight).toBe(42.5);
    expect(pbs.find(pb => pb.exercise.id === ex3.id)?.weight).toBe(32.5);
    expect(pbs.find(pb => pb.exercise.id === ex4.id)?.weight).toBe(57.5);
    expect(pbs.find(pb => pb.exercise.id === ex5.id)?.weight).toBe(22.5);
    expect(pbs.find(pb => pb.exercise.id === ex6.id)).toBeUndefined();

    // Verify backup round-trip preserves everything identically
    const backup = await exportBackup();
    await restoreBackup(backup);
    const afterRestore = await loadWorkoutForEdit(workoutId);
    expect(afterRestore.exercises.map(ex => ex.exerciseId)).toEqual([ex1.id, ex2.id, ex3.id, ex4.id, ex5.id]);
    expect(afterRestore.exercises.reduce((sum, ex) => sum + ex.sets.length, 0)).toBe(13);
  });
});

describe('reordering exercises in current workout', () => {
  it('moves items up and down without mutating input and no-ops at boundaries', () => {
    const items = ['A', 'B', 'C'];
    expect(moveExerciseInList(items, 1, -1)).toEqual(['B', 'A', 'C']);
    expect(moveExerciseInList(items, 1, 1)).toEqual(['A', 'C', 'B']);
    expect(moveExerciseInList(items, 0, -1)).toEqual(['A', 'B', 'C']);
    expect(moveExerciseInList(items, 2, 1)).toEqual(['A', 'B', 'C']);
    expect(moveExerciseInList(items, -1, 1)).toEqual(['A', 'B', 'C']);
    expect(moveExerciseInList(['Only'], 0, -1)).toEqual(['Only']);
    expect(moveExerciseInList(['Only'], 0, 1)).toEqual(['Only']);
    expect(items).toEqual(['A', 'B', 'C']);
  });

  it('preserves reordered exercises across draft -> start -> active reorder -> finish -> continue -> reorder -> finish -> backup', async () => {
    await seedIfEmpty();
    const [ex1, ex2, ex3, ex4] = await db.exercises.limit(4).toArray();

    // 1. Draft workout: reorder [ex1, ex2, ex3] -> move ex3 up -> [ex1, ex3, ex2]
    const initialDraft = [
      { exerciseId: ex1.id!, sets: [{ weightKg: 60, reps: 10 }] },
      { exerciseId: ex2.id!, sets: [{ weightKg: 40, reps: 12 }] },
      { exerciseId: ex3.id!, sets: [{ weightKg: 25, reps: 15 }] },
    ];
    const reorderedDraft = moveExerciseInList(initialDraft, 2, -1);
    await saveDraftWorkout({ exercises: reorderedDraft, note: 'Adjusted exercise order' });

    const loadedDraft = await getDraftWorkout();
    expect(loadedDraft?.exercises.map(ex => ex.exerciseId)).toEqual([ex1.id, ex3.id, ex2.id]);
    expect(loadedDraft?.note).toBe('Adjusted exercise order');

    // 2. Start workout — inherits exact draft order
    const workoutId = await startWorkout();
    let wes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(wes.map(we => we.exerciseId)).toEqual([ex1.id, ex3.id, ex2.id]);

    // 3. While active, add ex4 (initially unlogged), then move ex2 up to top: [ex2, ex1, ex3, ex4]
    const added4 = await addExerciseToWorkout(workoutId, ex4.id!);
    wes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    const step1 = moveExerciseInList(wes, 2, -1); // [ex1, ex2, ex3, ex4]
    await reorderWorkoutExercises(workoutId, step1.map(we => we.id!));
    const step2 = moveExerciseInList(step1, 1, -1); // [ex2, ex1, ex3, ex4]
    await reorderWorkoutExercises(workoutId, step2.map(we => we.id!));

    // Finish workout — unlogged ex4 is pruned, remaining order [ex2, ex1, ex3] is preserved and contiguous
    await finishWorkout(workoutId);
    const afterFirstFinish = await loadWorkoutForEdit(workoutId);
    expect(afterFirstFinish.exercises.map(ex => ex.exerciseId)).toEqual([ex2.id, ex1.id, ex3.id]);
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });

    // 4. Continue workout, add ex4 with real reps, move it to position 2: [ex2, ex4, ex1, ex3]
    await continueFinishedWorkout(workoutId);
    const resumedEx4 = await addExerciseToWorkout(workoutId, ex4.id!);
    await db.sets.update(resumedEx4.initialSet.id!, { weightKg: 15, reps: 12 });
    const resumedWes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(resumedWes.map(we => we.exerciseId)).toEqual([ex2.id, ex1.id, ex3.id, ex4.id]);

    const movedOnce = moveExerciseInList(resumedWes, 3, -1); // [ex2, ex1, ex4, ex3]
    const movedTwice = moveExerciseInList(movedOnce, 2, -1); // [ex2, ex4, ex1, ex3]
    await reorderWorkoutExercises(workoutId, movedTwice.map(we => we.id!));

    await finishWorkout(workoutId);

    const afterSecondFinish = await loadWorkoutForEdit(workoutId);
    expect(afterSecondFinish.exercises.map(ex => ex.exerciseId)).toEqual([ex2.id, ex4.id, ex1.id, ex3.id]);
    expect(afterSecondFinish.exercises[1].sets).toHaveLength(1);
    expect(afterSecondFinish.exercises[1].sets[0]).toMatchObject({ weightKg: 15, reps: 12 });
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });

    // Backup round-trip keeps reordered order intact
    const backup = await exportBackup();
    await restoreBackup(backup);
    const afterRestore = await loadWorkoutForEdit(workoutId);
    expect(afterRestore.exercises.map(ex => ex.exerciseId)).toEqual([ex2.id, ex4.id, ex1.id, ex3.id]);
    expect(added4.workoutExercise.id).toBeDefined();
  });
});

describe('loading personal best set (PB button)', () => {
  it('returns null without finished history, distinguishes 0 kg bodyweight history, and picks all-time heaviest finished set over lighter last time', async () => {
    await seedIfEmpty();
    const [exWeighted, exBodyweight, exNeverDone] = await db.exercises.limit(3).toArray();

    // No history yet
    expect(await personalBestWeight(exWeighted.id!)).toBeNull();
    expect(await personalBestWeight(exBodyweight.id!)).toBeNull();
    expect(await personalBestWeight(exNeverDone.id!)).toBeNull();

    // Earlier finished workout establishes all-time PB of 87.5 kg (and 0 kg bodyweight)
    await saveDraftWorkout({
      exercises: [
        { exerciseId: exWeighted.id!, sets: [{ weightKg: 80, reps: 8 }, { weightKg: 87.5, reps: 5 }] },
        { exerciseId: exBodyweight.id!, sets: [{ weightKg: 0, reps: 12 }] },
      ],
    });
    const olderId = await startWorkout();
    await finishWorkout(olderId);
    const olderStart = Date.parse('2026-11-10T10:00:00Z');
    await db.workouts.update(olderId, { startedAt: olderStart, endedAt: olderStart + 3_600_000 });

    // More recent finished workout used a lighter weight (75 kg)
    await saveDraftWorkout({
      exercises: [
        { exerciseId: exWeighted.id!, sets: [{ weightKg: 75, reps: 10 }, { weightKg: 75, reps: 9 }] },
      ],
    });
    const recentId = await startWorkout();
    await finishWorkout(recentId);
    const recentStart = Date.parse('2026-11-15T10:00:00Z');
    await db.workouts.update(recentId, { startedAt: recentStart, endedAt: recentStart + 3_600_000 });

    // Active unfinished workout with a higher weight must NOT pollute PB
    await saveDraftWorkout({
      exercises: [
        { exerciseId: exWeighted.id!, sets: [{ weightKg: 120, reps: 1 }] },
        { exerciseId: exNeverDone.id!, sets: [{ weightKg: 50, reps: 8 }] },
      ],
    });
    const activeId = await startWorkout();

    expect(await personalBestWeight(exWeighted.id!, activeId)).toBe(87.5);
    expect((await lastPerformance(exWeighted.id!, activeId)).map(s => ({ weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { weightKg: 75, reps: 10 },
      { weightKg: 75, reps: 9 },
    ]);
    expect(await personalBestWeight(exBodyweight.id!, activeId)).toBe(0);
    expect(await personalBestWeight(exNeverDone.id!, activeId)).toBeNull();
    // Respects explicit excludeWorkoutId
    expect(await personalBestWeight(exWeighted.id!, olderId)).toBe(75);
  });

  it('replaces existing active sets with one PB set of 8 reps while keeping editable IDs, clean order, and untouched sibling exercises', async () => {
    await seedIfEmpty();
    const [ex1, ex2] = await db.exercises.limit(2).toArray();

    expect(PERSONAL_BEST_DEFAULT_REPS).toBe(8);
    expect(buildPersonalBestSet(82.75)).toEqual([{ weightKg: 82.75, reps: 8 }]);
    expect(buildPersonalBestSet(0)).toEqual([{ weightKg: 0, reps: 8 }]);

    // Finished workout sets PB = 82.5 kg
    await saveDraftWorkout({
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 75, reps: 10 }, { weightKg: 82.5, reps: 6 }] }],
    });
    const finishedId = await startWorkout();
    await finishWorkout(finishedId);
    const [finishedWe] = await db.workoutExercises.where('workoutId').equals(finishedId).toArray();

    // Active workout starts with 3 template sets on ex1 and 2 sets on ex2
    await saveDraftWorkout({
      exercises: [
        { exerciseId: ex1.id!, sets: [{ weightKg: 60, reps: 10 }, { weightKg: 60, reps: 10 }, { weightKg: 60, reps: 10 }] },
        { exerciseId: ex2.id!, sets: [{ weightKg: 30, reps: 12 }, { weightKg: 32.5, reps: 10 }] },
      ],
    });
    const activeId = await startWorkout();
    const [we1, we2] = (await db.workoutExercises.where('workoutId').equals(activeId).toArray())
      .sort((a, b) => a.order - b.order);
    const ex1InitialSets = (await db.sets.where('workoutExerciseId').equals(we1.id!).toArray())
      .sort((a, b) => a.order - b.order);
    const ex2SetsBefore = await db.sets.where('workoutExerciseId').equals(we2.id!).sortBy('order');

    const pb = await personalBestWeight(ex1.id!, activeId);
    expect(pb).toBe(82.5);

    const replaced = await replaceWorkoutExerciseSets(we1.id!, buildPersonalBestSet(pb!));
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).toMatchObject({
      id: ex1InitialSets[0].id,
      workoutId: activeId,
      workoutExerciseId: we1.id,
      exerciseId: ex1.id,
      order: 0,
      weightKg: 82.5,
      reps: 8,
    });

    // Persisted in DB with surplus sets removed and sibling exercise untouched
    const storedEx1 = await db.sets.where('workoutExerciseId').equals(we1.id!).sortBy('order');
    expect(storedEx1).toEqual(replaced);
    expect(await db.sets.where('workoutExerciseId').equals(we2.id!).sortBy('order')).toEqual(ex2SetsBefore);

    // Can immediately edit the PB set and append a second set
    await db.sets.update(replaced[0].id!, { reps: 9 });
    const set2 = await addSetToWorkoutExercise(we1.id!, { weightKg: 82.5, reps: 8 });
    expect(set2.order).toBe(1);
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });

    // Rejects empty set list and finished workout exercises
    await expect(replaceWorkoutExerciseSets(we1.id!, [])).rejects.toThrow('At least one set');
    await expect(replaceWorkoutExerciseSets(finishedWe.id!, buildPersonalBestSet(82.5))).rejects.toThrow('no longer in an active workout');
  });
});


