import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  db,
  exportBackup,
  finishWorkout,
  repairOrderIndices,
  restoreBackup,
  saveDraftWorkout,
  seedIfEmpty,
  startWorkout,
  type Template,
} from './gainz-db';
import {
  applyTemplateToActiveWorkout,
  mergeTemplateIntoDraftExercises,
  saveTemplate,
  templateExercises,
} from './templates';

beforeEach(async () => {
  db.close();
  await db.delete();
  await db.open();
});

describe('template editing', () => {
  it('updates the same template and preserves workouts, staged edits, favorites and settings', async () => {
    await seedIfEmpty();
    const [first, second, third] = await db.exercises.limit(3).toArray();
    await db.exercises.update(first.id!, { favorite: true });
    const draft = { exercises: [{ exerciseId: first.id!, sets: [{ weightKg: 25, reps: 8 }] }] };
    const finished = await startWorkout({ ...draft, updatedAt: 123 });
    await finishWorkout(finished);
    await startWorkout({ ...draft, updatedAt: 124 });
    await saveDraftWorkout(draft);
    await db.settings.put({ key: 'routineTemplates20261110', value: true });
    await db.bodyweight.add({ at: 123, kg: 72 });
    const id = await db.templates.add({ name: 'Original', exerciseIds: [first.id!, second.id!], draftJson: JSON.stringify(draft), lastUsedAt: 456 });
    const otherTables = db.tables.filter(table => table.name !== 'templates');
    const before = await Promise.all(otherTables.map(table => table.toArray()));
    const exercises = [
      { exerciseId: third.id!, sets: [{ weightKg: 0, reps: 0 }] },
      { exerciseId: first.id!, sets: [{ weightKg: 12.37, reps: 8 }, { weightKg: 0, reps: 0 }] },
    ];

    const saved = await saveTemplate(id, '  Renamed template  ', exercises);
    expect(saved).toMatchObject({ id, name: 'Renamed template', exerciseIds: [third.id!, first.id!], lastUsedAt: 456 });
    expect(templateExercises(saved)).toEqual(exercises);
    expect(await db.templates.count()).toBe(1);
    expect(await Promise.all(otherTables.map(table => table.toArray()))).toEqual(before);
    db.close();
    await db.open();
    expect(await db.templates.get(id)).toEqual(saved);
    const backup = await exportBackup();
    await db.templates.clear();
    await restoreBackup(backup);
    expect(await db.templates.get(id)).toEqual(saved);
  });

  it('creates a named template with unset weights and reps and at least one editable set', async () => {
    await seedIfEmpty();
    const exercise = await db.exercises.orderBy('id').first();
    const saved = await saveTemplate(undefined, '  New plan  ', [{ exerciseId: exercise!.id!, sets: [] }]);
    expect(saved.name).toBe('New plan');
    expect(saved.lastUsedAt).toBeNull();
    expect(templateExercises(saved)).toEqual([{ exerciseId: exercise!.id!, sets: [{ weightKg: 0, reps: 0 }] }]);
    expect(await db.workouts.count()).toBe(0);
    expect(await db.sets.count()).toBe(0);
    expect(await db.settings.count()).toBe(0);
  });

  it('rejects invalid edits and missing records without partially saving or recreating a deleted template', async () => {
    await seedIfEmpty();
    const exercise = await db.exercises.orderBy('id').first();
    const entry = { exerciseId: exercise!.id!, sets: [{ weightKg: 0, reps: 0 }] };
    const saved = await saveTemplate(undefined, 'Keep this', [entry]);
    await expect(saveTemplate(saved.id, ' ', [entry])).rejects.toThrow('name');
    await expect(saveTemplate(saved.id, 'Empty', [])).rejects.toThrow('at least one');
    await expect(saveTemplate(saved.id, 'Duplicates', [entry, entry])).rejects.toThrow('only once');
    await expect(saveTemplate(saved.id, 'Missing exercise', [{ ...entry, exerciseId: 99999 }])).rejects.toThrow('no longer in your library');
    await expect(saveTemplate(saved.id, 'Bad weight', [{ ...entry, sets: [{ weightKg: -1, reps: 8 }] }])).rejects.toThrow();
    await expect(saveTemplate(saved.id, 'Bad reps', [{ ...entry, sets: [{ weightKg: 20, reps: NaN }] }])).rejects.toThrow();
    expect(await db.templates.toArray()).toEqual([saved]);
    await db.templates.delete(saved.id!);
    await expect(saveTemplate(saved.id, 'Deleted', [entry])).rejects.toThrow('no longer exists');
    expect(await db.templates.count()).toBe(0);
  });
});

describe('legacy template loading', () => {
  const template: Template = { name: 'Legacy', exerciseIds: [2, 1], draftJson: '', lastUsedAt: null };

  it.each(['', 'broken JSON', '{}', '{"exercises":null}'])('loads ID-only templates with missing or malformed drafts: %s', draftJson => {
    expect(templateExercises({ ...template, draftJson })).toEqual([
      { exerciseId: 2, sets: [{ weightKg: 0, reps: 0 }] },
      { exerciseId: 1, sets: [{ weightKg: 0, reps: 0 }] },
    ]);
  });

  it('keeps saved exercise order and valid values while repairing incomplete legacy set rows', () => {
    expect(templateExercises({ ...template, draftJson: JSON.stringify({ exercises: [
      { exerciseId: 1, sets: [{ weightKg: 12.37, reps: 8 }, null, { weightKg: -5, reps: 'bad' }] },
      { exerciseId: 999, sets: [{ weightKg: 50, reps: 10 }] },
    ] }) })).toEqual([
      { exerciseId: 2, sets: [{ weightKg: 0, reps: 0 }] },
      { exerciseId: 1, sets: [{ weightKg: 12.37, reps: 8 }, { weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }] },
    ]);
  });
});

describe('loading templates into active and staged workouts', () => {
  it('appends only non-duplicate template exercises into an active workout and preserves existing sets and order integrity', async () => {
    await seedIfEmpty();
    const [ex1, ex2, ex3, ex4] = await db.exercises.limit(4).toArray();

    // Start an active workout that already has ex1 (with logged sets) and ex3
    await saveDraftWorkout({
      exercises: [
        { exerciseId: ex1.id!, sets: [{ weightKg: 80, reps: 8 }, { weightKg: 82.5, reps: 6 }] },
        { exerciseId: ex3.id!, sets: [{ weightKg: 40, reps: 12 }] },
      ],
    });
    const activeId = await startWorkout();

    const template = await saveTemplate(undefined, 'Upper Mix', [
      { exerciseId: ex1.id!, sets: [{ weightKg: 60, reps: 10 }] },
      { exerciseId: ex2.id!, sets: [{ weightKg: 35, reps: 10 }, { weightKg: 35, reps: 10 }, { weightKg: 35, reps: 8 }] },
      { exerciseId: ex3.id!, sets: [{ weightKg: 25, reps: 15 }] },
      { exerciseId: ex4.id!, sets: [{ weightKg: 0, reps: 0 }, { weightKg: 0, reps: 0 }] },
    ]);

    const result = await applyTemplateToActiveWorkout(activeId, template);
    expect(result.skippedCount).toBe(2);
    expect(result.added.map(item => item.exercise.id)).toEqual([ex2.id, ex4.id]);
    expect(result.added[0].workoutExercise.order).toBe(2);
    expect(result.added[1].workoutExercise.order).toBe(3);
    expect(result.added[0].sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 35, reps: 10 },
      { order: 1, weightKg: 35, reps: 10 },
      { order: 2, weightKg: 35, reps: 8 },
    ]);
    expect(result.added[1].sets.map(s => ({ order: s.order, weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { order: 0, weightKg: 0, reps: 0 },
      { order: 1, weightKg: 0, reps: 0 },
    ]);

    // Existing exercises and their logged sets are untouched; no duplicates exist
    const wes = (await db.workoutExercises.where('workoutId').equals(activeId).toArray())
      .sort((a, b) => a.order - b.order);
    expect(wes.map(we => ({ exerciseId: we.exerciseId, order: we.order }))).toEqual([
      { exerciseId: ex1.id, order: 0 },
      { exerciseId: ex3.id, order: 1 },
      { exerciseId: ex2.id, order: 2 },
      { exerciseId: ex4.id, order: 3 },
    ]);
    const ex1Sets = (await db.sets.where('workoutExerciseId').equals(wes[0].id!).toArray())
      .sort((a, b) => a.order - b.order);
    expect(ex1Sets.map(s => ({ weightKg: s.weightKg, reps: s.reps }))).toEqual([
      { weightKg: 80, reps: 8 },
      { weightKg: 82.5, reps: 6 },
    ]);
    expect(await repairOrderIndices()).toEqual({ workoutExercisesUpdated: 0, setsUpdated: 0 });
    expect((await db.templates.get(template.id!))?.lastUsedAt).toBe(result.lastUsedAt);

    // Loading the same template a second time skips everything cleanly
    const secondPass = await applyTemplateToActiveWorkout(activeId, template);
    expect(secondPass.added).toHaveLength(0);
    expect(secondPass.skippedCount).toBe(4);
    expect(await db.workoutExercises.where('workoutId').equals(activeId).count()).toBe(4);
  });

  it('rejects finished or missing workouts and ignores deleted exercises in legacy templates', async () => {
    await seedIfEmpty();
    const [ex1, ex2] = await db.exercises.limit(2).toArray();

    await saveDraftWorkout({
      exercises: [{ exerciseId: ex1.id!, sets: [{ weightKg: 50, reps: 10 }] }],
    });
    const finishedId = await startWorkout();
    await finishWorkout(finishedId);

    const template: Template = {
      name: 'With Missing Exercise',
      exerciseIds: [999999, ex2.id!],
      draftJson: JSON.stringify({
        exercises: [
          { exerciseId: 999999, sets: [{ weightKg: 10, reps: 10 }] },
          { exerciseId: ex2.id!, sets: [{ weightKg: 20, reps: 12 }] },
        ],
      }),
      lastUsedAt: null,
    };

    await expect(applyTemplateToActiveWorkout(finishedId, template)).rejects.toThrow('no longer active');
    await expect(applyTemplateToActiveWorkout(999999, template)).rejects.toThrow('no longer active');

    const activeId = await startWorkout({ exercises: [], updatedAt: Date.now() });
    const result = await applyTemplateToActiveWorkout(activeId, template);
    expect(result.added.map(item => item.exercise.id)).toEqual([ex2.id]);
    expect(await db.workoutExercises.where('workoutId').equals(activeId).count()).toBe(1);
  });

  it('merges templates into staged draft exercises without duplicating existing exercises', () => {
    const template: Template = {
      name: 'Push',
      exerciseIds: [1, 2, 3],
      draftJson: JSON.stringify({
        exercises: [
          { exerciseId: 1, sets: [{ weightKg: 50, reps: 10 }] },
          { exerciseId: 2, sets: [{ weightKg: 30, reps: 12 }, { weightKg: 30, reps: 10 }] },
          { exerciseId: 3, sets: [{ weightKg: 0, reps: 0 }] },
        ],
      }),
      lastUsedAt: null,
    };

    const merged = mergeTemplateIntoDraftExercises(
      [{ exerciseId: 2, sets: [{ weightKg: 35, reps: 8 }] }],
      template,
    );
    expect(merged.skippedCount).toBe(1);
    expect(merged.added).toEqual([
      { exerciseId: 1, sets: [{ weightKg: 50, reps: 10 }] },
      { exerciseId: 3, sets: [{ weightKg: 0, reps: 0 }] },
    ]);
    expect(merged.exercises).toEqual([
      { exerciseId: 2, sets: [{ weightKg: 35, reps: 8 }] },
      { exerciseId: 1, sets: [{ weightKg: 50, reps: 10 }] },
      { exerciseId: 3, sets: [{ weightKg: 0, reps: 0 }] },
    ]);
  });
});
