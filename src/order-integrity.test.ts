import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  seedIfEmpty,
  saveDraftWorkout,
  startWorkout,
  finishWorkout,
  addExerciseToWorkout,
  removeExerciseFromWorkout,
  reorderWorkoutExercises,
  addSetToWorkoutExercise,
  deleteSetFromWorkout,
  copyLastTimeSets,
  deleteExercise,
  lastPerformance,
  normalizeSetOrders,
  normalizeWorkoutExerciseOrders,
  repairOrderIndices,
  restoreBackup,
  exportBackup,
  type Backup,
  type SetEntry,
  type WorkoutExercise,
} from './gainz-db';

beforeEach(async () => {
  db.close();
  await db.delete();
  await db.open();
});

function expectContiguousOrders(rows: ReadonlyArray<{ order: number }>) {
  expect(rows.map(row => row.order)).toEqual(rows.map((_, index) => index));
}

function expectChronologicalOrders(rows: ReadonlyArray<SetEntry>) {
  const byOrder = [...rows].sort((a, b) => a.order - b.order || (a.id ?? 0) - (b.id ?? 0));
  const byTime = [...rows].sort((a, b) => a.performedAt - b.performedAt || (a.id ?? 0) - (b.id ?? 0));
  expectContiguousOrders(byOrder);
  expect(byOrder.map(row => row.id)).toEqual(byTime.map(row => row.id));
}

describe('order integrity in active workouts and deletions', () => {
  it('keeps set order strictly 0..n-1 without inversions when deleting first/middle sets and adding more (W12 weId=86 trace)', async () => {
    await seedIfEmpty();
    await saveDraftWorkout({
      exercises: [{ exerciseId: 1, sets: [{ weightKg: 55, reps: 12 }, { weightKg: 55, reps: 12 }] }],
    });
    const workoutId = await startWorkout();
    const [we] = await db.workoutExercises.where('workoutId').equals(workoutId).toArray();
    const initialSets = (await db.sets.where('workoutExerciseId').equals(we.id!).toArray())
      .sort((a, b) => a.order - b.order);

    // 1. Add a 3rd set (order 2)
    const set3 = await addSetToWorkoutExercise(we.id!, { weightKg: 55, reps: 12 });
    expect(set3.order).toBe(2);

    // 2. Delete the first two sets (previously left only order: 2)
    await deleteSetFromWorkout(initialSets[0].id!);
    let remaining = (await db.sets.where('workoutExerciseId').equals(we.id!).toArray())
      .sort((a, b) => a.order - b.order);
    expectContiguousOrders(remaining);
    expect(remaining.map(s => s.id)).toEqual([initialSets[1].id, set3.id]);

    await deleteSetFromWorkout(initialSets[1].id!);
    remaining = (await db.sets.where('workoutExerciseId').equals(we.id!).toArray())
      .sort((a, b) => a.order - b.order);
    expect(remaining.map(s => ({ id: s.id, order: s.order }))).toEqual([{ id: set3.id, order: 0 }]);

    // 3. Add two more sets and delete the middle set, then add another
    const set4 = await addSetToWorkoutExercise(we.id!, { weightKg: 55, reps: 11 });
    const set5 = await addSetToWorkoutExercise(we.id!, { weightKg: 55, reps: 10 });
    expect([set4.order, set5.order]).toEqual([1, 2]);

    await deleteSetFromWorkout(set4.id!);
    const set6 = await addSetToWorkoutExercise(we.id!, { weightKg: 55, reps: 9 });

    const finalSets = (await db.sets.where('workoutExerciseId').equals(we.id!).toArray())
      .sort((a, b) => a.order - b.order);
    expect(finalSets.map(s => s.id)).toEqual([set3.id, set5.id, set6.id]);
    expectChronologicalOrders(finalSets);
  });

  it('keeps workoutExercise order strictly 0..n-1 when deleting first/middle exercises and adding more', async () => {
    await seedIfEmpty();
    await saveDraftWorkout({
      exercises: [
        { exerciseId: 1, sets: [{ weightKg: 40, reps: 10 }] },
        { exerciseId: 2, sets: [{ weightKg: 30, reps: 10 }] },
      ],
    });
    const workoutId = await startWorkout();

    const added3 = await addExerciseToWorkout(workoutId, 3);
    const added4 = await addExerciseToWorkout(workoutId, 4);
    expect([added3.workoutExercise.order, added4.workoutExercise.order]).toEqual([2, 3]);

    const initial = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);

    // Delete first exercise (order 0)
    await removeExerciseFromWorkout(initial[0].id!);
    expect(await db.sets.where('workoutExerciseId').equals(initial[0].id!).count()).toBe(0);
    let current = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(current.map(we => we.exerciseId)).toEqual([2, 3, 4]);
    expectContiguousOrders(current);

    // Delete middle exercise (exerciseId 3, now order 1)
    await removeExerciseFromWorkout(added3.workoutExercise.id!);
    current = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(current.map(we => we.exerciseId)).toEqual([2, 4]);
    expectContiguousOrders(current);

    // Add two more exercises
    const added5 = await addExerciseToWorkout(workoutId, 5);
    const added6 = await addExerciseToWorkout(workoutId, 6);
    expect([added5.workoutExercise.order, added6.workoutExercise.order]).toEqual([2, 3]);

    const finalExercises = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(finalExercises.map(we => we.exerciseId)).toEqual([2, 4, 5, 6]);
    expectContiguousOrders(finalExercises);
  });

  it('computes new order from max(order) + 1 even if a gap already exists in the DB', async () => {
    await seedIfEmpty();
    const workoutId = await db.workouts.add({ startedAt: 1000, endedAt: 0 });
    const weId = await db.workoutExercises.add({ workoutId, exerciseId: 1, order: 2 });
    await db.sets.add({
      workoutExerciseId: weId,
      workoutId,
      exerciseId: 1,
      performedAt: 2000,
      order: 2,
      weightKg: 50,
      reps: 10,
    });

    const addedSet = await addSetToWorkoutExercise(weId, { weightKg: 52.5, reps: 8 });
    expect(addedSet.order).toBe(3);

    const { workoutExercise: addedWe } = await addExerciseToWorkout(workoutId, 2);
    expect(addedWe.order).toBe(3);
  });

  it('re-indexes remaining exercises and sets when finishWorkout discards zero-rep placeholders and empty exercises', async () => {
    await seedIfEmpty();
    await saveDraftWorkout({
      exercises: [
        {
          exerciseId: 1,
          sets: [
            { weightKg: 20, reps: 0 },
            { weightKg: 20, reps: 10 },
            { weightKg: 20, reps: 0 },
            { weightKg: 22.5, reps: 8 },
          ],
        },
        {
          exerciseId: 2,
          sets: [{ weightKg: 0, reps: 0 }],
        },
        {
          exerciseId: 3,
          sets: [
            { weightKg: 30, reps: 0 },
            { weightKg: 30, reps: 12 },
          ],
        },
      ],
    });
    const workoutId = await startWorkout();
    await finishWorkout(workoutId);

    const wes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(wes.map(we => we.exerciseId)).toEqual([1, 3]);
    expectContiguousOrders(wes);

    const ex1Sets = (await db.sets.where('workoutExerciseId').equals(wes[0].id!).toArray())
      .sort((a, b) => a.order - b.order);
    expect(ex1Sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 20, reps: 10 },
      { order: 1, weightKg: 22.5, reps: 8 },
    ]);

    const ex3Sets = (await db.sets.where('workoutExerciseId').equals(wes[1].id!).toArray())
      .sort((a, b) => a.order - b.order);
    expect(ex3Sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 30, reps: 12 },
    ]);
  });

  it('re-indexes remaining workoutExercises across affected workouts when deleting an exercise with wipeHistory', async () => {
    await seedIfEmpty();
    await saveDraftWorkout({
      exercises: [
        { exerciseId: 1, sets: [{ weightKg: 40, reps: 10 }] },
        { exerciseId: 2, sets: [{ weightKg: 30, reps: 10 }] },
        { exerciseId: 3, sets: [{ weightKg: 20, reps: 10 }] },
      ],
    });
    const workoutId = await startWorkout();
    await finishWorkout(workoutId);

    await deleteExercise(2, true);

    expect(await db.exercises.get(2)).toBeUndefined();
    expect(await db.sets.where('exerciseId').equals(2).count()).toBe(0);
    const wes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(wes.map(we => ({ exerciseId: we.exerciseId, order: we.order }))).toEqual([
      { exerciseId: 1, order: 0 },
      { exerciseId: 3, order: 1 },
    ]);
  });

  it('assigns contiguous order and strictly increasing performedAt in copyLastTimeSets', async () => {
    await seedIfEmpty();
    await saveDraftWorkout({
      exercises: [{ exerciseId: 1, sets: [{ weightKg: 40, reps: 10 }, { weightKg: 45, reps: 8 }] }],
    });
    await finishWorkout(await startWorkout());
    const history = await lastPerformance(1);

    await saveDraftWorkout({ exercises: [{ exerciseId: 1, sets: [{ weightKg: 0, reps: 0 }] }] });
    const activeId = await startWorkout();
    const [we] = await db.workoutExercises.where('workoutId').equals(activeId).toArray();

    const copied = await copyLastTimeSets(we.id!, history);
    expectContiguousOrders(copied);
    expect(copied[1].performedAt).toBeGreaterThan(copied[0].performedAt);
  });

  it('persists reordered workoutExercises contiguously without altering sets or other workouts', async () => {
    await seedIfEmpty();
    // Create an existing finished workout that must never be affected
    await saveDraftWorkout({
      exercises: [
        { exerciseId: 1, sets: [{ weightKg: 60, reps: 10 }] },
        { exerciseId: 2, sets: [{ weightKg: 40, reps: 10 }] },
      ],
    });
    const finishedId = await startWorkout();
    await finishWorkout(finishedId);
    const finishedWesBefore = await db.workoutExercises.where('workoutId').equals(finishedId).toArray();

    // Start an active workout with 3 exercises
    await saveDraftWorkout({
      exercises: [
        { exerciseId: 1, sets: [{ weightKg: 50, reps: 10 }, { weightKg: 55, reps: 8 }] },
        { exerciseId: 2, sets: [{ weightKg: 30, reps: 12 }] },
        { exerciseId: 3, sets: [{ weightKg: 20, reps: 15 }] },
      ],
    });
    const activeId = await startWorkout();
    const initialWes = (await db.workoutExercises.where('workoutId').equals(activeId).toArray())
      .sort((a, b) => a.order - b.order);
    const setsBefore = await db.sets.where('workoutId').equals(activeId).toArray();

    // Move exercise 3 up twice -> [3, 1, 2]
    await reorderWorkoutExercises(activeId, [initialWes[0].id!, initialWes[2].id!, initialWes[1].id!]);
    const reordered = await reorderWorkoutExercises(activeId, [initialWes[2].id!, initialWes[0].id!, initialWes[1].id!]);
    expect(reordered.map(we => ({ exerciseId: we.exerciseId, order: we.order }))).toEqual([
      { exerciseId: 3, order: 0 },
      { exerciseId: 1, order: 1 },
      { exerciseId: 2, order: 2 },
    ]);

    // DB rows match, sets are completely unchanged, and repairOrderIndices finds zero issues
    const storedWes = (await db.workoutExercises.where('workoutId').equals(activeId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(storedWes.map(we => ({ id: we.id, exerciseId: we.exerciseId, order: we.order }))).toEqual([
      { id: initialWes[2].id, exerciseId: 3, order: 0 },
      { id: initialWes[0].id, exerciseId: 1, order: 1 },
      { id: initialWes[1].id, exerciseId: 2, order: 2 },
    ]);
    expect(await db.sets.where('workoutId').equals(activeId).toArray()).toEqual(setsBefore);
    expect(await db.workoutExercises.where('workoutId').equals(finishedId).toArray()).toEqual(finishedWesBefore);
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });

    // Adding a new exercise appends at max(order)+1, and removing keeps remaining reordered order contiguous
    const added4 = await addExerciseToWorkout(activeId, 4);
    expect(added4.workoutExercise.order).toBe(3);
    await removeExerciseFromWorkout(initialWes[0].id!); // remove exercise 1 (currently order 1)
    const afterDelete = (await db.workoutExercises.where('workoutId').equals(activeId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(afterDelete.map(we => ({ exerciseId: we.exerciseId, order: we.order }))).toEqual([
      { exerciseId: 3, order: 0 },
      { exerciseId: 2, order: 1 },
      { exerciseId: 4, order: 2 },
    ]);
  });

  it('handles duplicate, foreign, and omitted IDs safely and rejects finished workouts in reorderWorkoutExercises', async () => {
    await seedIfEmpty();
    await saveDraftWorkout({
      exercises: [
        { exerciseId: 1, sets: [{ weightKg: 40, reps: 10 }] },
        { exerciseId: 2, sets: [{ weightKg: 30, reps: 10 }] },
      ],
    });
    const finishedId = await startWorkout();
    await finishWorkout(finishedId);
    const finishedWes = (await db.workoutExercises.where('workoutId').equals(finishedId).toArray())
      .sort((a, b) => a.order - b.order);

    await expect(
      reorderWorkoutExercises(finishedId, [finishedWes[1].id!, finishedWes[0].id!]),
    ).rejects.toThrow('no longer active');
    await expect(reorderWorkoutExercises(999999, [1, 2])).rejects.toThrow('no longer active');

    // Active workout with a pre-existing gap (orders 0, 2, 5)
    const activeId = await db.workouts.add({ startedAt: 1000, endedAt: 0 });
    const weA = await db.workoutExercises.add({ workoutId: activeId, exerciseId: 1, order: 0 });
    const weB = await db.workoutExercises.add({ workoutId: activeId, exerciseId: 2, order: 2 });
    const weC = await db.workoutExercises.add({ workoutId: activeId, exerciseId: 3, order: 5 });

    // Pass duplicate weC, foreign finished weId, unknown ID, and omit weB
    const result = await reorderWorkoutExercises(activeId, [weC, finishedWes[0].id!, 999999, weC, weA]);
    expect(result.map(we => ({ id: we.id, exerciseId: we.exerciseId, order: we.order }))).toEqual([
      { id: weC, exerciseId: 3, order: 0 },
      { id: weA, exerciseId: 1, order: 1 },
      { id: weB, exerciseId: 2, order: 2 },
    ]);
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });
  });
});

describe('order repair routine, backup restore repair, and Dexie v1->v2 migration', () => {
  function corruptedSampleTables(): { workoutExercises: WorkoutExercise[]; sets: SetEntry[] } {
    const workoutExercises: WorkoutExercise[] = [
      // W2 pattern: [0, 1, 3, 3]
      { id: 9, workoutId: 2, exerciseId: 1, order: 0 },
      { id: 10, workoutId: 2, exerciseId: 2, order: 1 },
      { id: 12, workoutId: 2, exerciseId: 3, order: 3 },
      { id: 13, workoutId: 2, exerciseId: 4, order: 3 },
      // W10 pattern: gap at 5 -> [0, 1, 3, 4]
      { id: 68, workoutId: 10, exerciseId: 1, order: 0 },
      { id: 69, workoutId: 10, exerciseId: 2, order: 1 },
      { id: 74, workoutId: 10, exerciseId: 3, order: 3 },
      { id: 75, workoutId: 10, exerciseId: 4, order: 4 },
    ];

    const sets: SetEntry[] = [
      // W9 weId=61 inverted & duplicate pattern: order 2 (earliest), 1 (middle), 2 (latest)
      { id: 167, workoutExerciseId: 13, workoutId: 2, exerciseId: 4, performedAt: 1795571902781, order: 2, weightKg: 20, reps: 10 },
      { id: 169, workoutExerciseId: 13, workoutId: 2, exerciseId: 4, performedAt: 1795572213200, order: 1, weightKg: 22, reps: 10 },
      { id: 171, workoutExerciseId: 13, workoutId: 2, exerciseId: 4, performedAt: 1795572404558, order: 2, weightKg: 22, reps: 9 },
      // Non-zero starting order without duplicates
      { id: 34, workoutExerciseId: 9, workoutId: 2, exerciseId: 1, performedAt: 1793845043662, order: 3, weightKg: 30, reps: 12 },
      // Equal performedAt tie-break by id ASC (Use Last Time)
      { id: 274, workoutExerciseId: 68, workoutId: 10, exerciseId: 1, performedAt: 1795922143782, order: 1, weightKg: 70, reps: 8 },
      { id: 273, workoutExerciseId: 68, workoutId: 10, exerciseId: 1, performedAt: 1795922143782, order: 0, weightKg: 70, reps: 10 },
    ];

    return { workoutExercises, sets };
  }

  it('normalizes workoutExercises by (order ASC, id ASC) and sets by (performedAt ASC, id ASC) without mutating inputs', () => {
    const { workoutExercises, sets } = corruptedSampleTables();
    const weSnapshot = structuredClone(workoutExercises);
    const setSnapshot = structuredClone(sets);

    const fixedWes = normalizeWorkoutExerciseOrders(workoutExercises);
    const fixedSets = normalizeSetOrders(sets);

    expect(workoutExercises).toEqual(weSnapshot);
    expect(sets).toEqual(setSnapshot);

    expect(fixedWes.filter(we => we.workoutId === 2).map(we => ({ id: we.id, order: we.order }))).toEqual([
      { id: 9, order: 0 },
      { id: 10, order: 1 },
      { id: 12, order: 2 },
      { id: 13, order: 3 },
    ]);
    expect(fixedWes.filter(we => we.workoutId === 10).map(we => ({ id: we.id, order: we.order }))).toEqual([
      { id: 68, order: 0 },
      { id: 69, order: 1 },
      { id: 74, order: 2 },
      { id: 75, order: 3 },
    ]);

    expect(fixedSets.filter(s => s.workoutExerciseId === 13).map(s => ({ id: s.id, order: s.order, weightKg: s.weightKg }))).toEqual([
      { id: 167, order: 0, weightKg: 20 },
      { id: 169, order: 1, weightKg: 22 },
      { id: 171, order: 2, weightKg: 22 },
    ]);
    expect(fixedSets.find(s => s.id === 34)?.order).toBe(0);
    expect(
      fixedSets
        .filter(s => s.workoutExerciseId === 68)
        .sort((a, b) => a.order - b.order)
        .map(s => ({ id: s.id, order: s.order })),
    ).toEqual([
      { id: 273, order: 0 },
      { id: 274, order: 1 },
    ]);
  });

  it('repairs corrupted orders in-place via repairOrderIndices and is idempotent', async () => {
    await seedIfEmpty();
    const { workoutExercises, sets } = corruptedSampleTables();
    await db.workouts.bulkAdd([
      { id: 2, startedAt: 1000, endedAt: 2000 },
      { id: 10, startedAt: 3000, endedAt: 4000 },
    ]);
    await db.workoutExercises.bulkAdd(workoutExercises);
    await db.sets.bulkAdd(sets);

    const firstPass = await repairOrderIndices();
    expect(firstPass.workoutExercisesUpdated).toBe(3); // ids 12, 74, 75
    expect(firstPass.setsUpdated).toBe(2); // ids 167 (2->0), 34 (3->0)

    const secondPass = await repairOrderIndices();
    expect(secondPass).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });

    const repairedSets = await db.sets.where('workoutExerciseId').equals(13).sortBy('order');
    expect(repairedSets.map(s => s.id)).toEqual([167, 169, 171]);
    expectChronologicalOrders(repairedSets);
  });

  it('repairs corrupted backups on restoreBackup without mutating the input backup', async () => {
    await seedIfEmpty();
    const base = await exportBackup();
    const { workoutExercises, sets } = corruptedSampleTables();
    const corruptedBackup: Backup = {
      ...base,
      workouts: [
        { id: 2, startedAt: 1000, endedAt: 2000 },
        { id: 10, startedAt: 3000, endedAt: 4000 },
      ],
      workoutExercises,
      sets,
    };
    const inputSnapshot = structuredClone(corruptedBackup);

    await restoreBackup(corruptedBackup);
    expect(corruptedBackup).toEqual(inputSnapshot);

    const restoredW2Exercises = (await db.workoutExercises.where('workoutId').equals(2).toArray())
      .sort((a, b) => a.order - b.order);
    expect(restoredW2Exercises.map(we => ({ id: we.id, order: we.order }))).toEqual([
      { id: 9, order: 0 },
      { id: 10, order: 1 },
      { id: 12, order: 2 },
      { id: 13, order: 3 },
    ]);

    const lastEx4 = await lastPerformance(4);
    expect(lastEx4.map(s => ({ id: s.id, order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { id: 167, order: 0, weightKg: 20, reps: 10 },
      { id: 169, order: 1, weightKg: 22, reps: 10 },
      { id: 171, order: 2, weightKg: 22, reps: 9 },
    ]);
  });

  it('automatically repairs corrupted v1 databases on Dexie v1 -> v2 upgrade', async () => {
    db.close();
    await db.delete();

    // Seed a legacy v1 database directly with corrupted orders.
    const legacy = new Dexie('gainz');
    legacy.version(1).stores({
      exercises:        '++id, name, group, equipment',
      workouts:         '++id, startedAt, endedAt',
      workoutExercises: '++id, workoutId, exerciseId, [workoutId+order]',
      sets:             '++id, workoutExerciseId, workoutId, exerciseId, [exerciseId+performedAt]',
      bodyweight:       '++id, at',
      templates:        '++id, name',
      settings:         'key',
    });
    await legacy.open();
    const { workoutExercises, sets } = corruptedSampleTables();
    await legacy.table('workouts').bulkAdd([
      { id: 2, startedAt: 1000, endedAt: 2000 },
      { id: 10, startedAt: 3000, endedAt: 4000 },
    ]);
    await legacy.table('workoutExercises').bulkAdd(workoutExercises);
    await legacy.table('sets').bulkAdd(sets);
    legacy.close();

    // Reopen through the v2 GainzDB instance — upgrade must repair everything automatically.
    await db.open();
    expect(db.verno).toBe(2);

    const w2Exercises = (await db.workoutExercises.where('workoutId').equals(2).toArray())
      .sort((a, b) => a.order - b.order);
    expect(w2Exercises.map(we => ({ id: we.id, order: we.order }))).toEqual([
      { id: 9, order: 0 },
      { id: 10, order: 1 },
      { id: 12, order: 2 },
      { id: 13, order: 3 },
    ]);

    const we13Sets = (await db.sets.where('workoutExerciseId').equals(13).toArray())
      .sort((a, b) => a.order - b.order);
    expect(we13Sets.map(s => ({ id: s.id, order: s.order }))).toEqual([
      { id: 167, order: 0 },
      { id: 169, order: 1 },
      { id: 171, order: 2 },
    ]);
    expectChronologicalOrders(we13Sets);
  });
});
