import {
  db,
  normalizeReps,
  normalizeWeight,
  type DraftExercise,
  type Exercise,
  type SetEntry,
  type Template,
  type WorkoutExercise,
} from './gainz-db';

/** Older templates may have only exerciseIds, or an incomplete draft payload. */
export function templateExercises(template: Template): DraftExercise[] {
  let stored: unknown;
  try { stored = JSON.parse(template.draftJson); } catch { stored = undefined; }
  const rows: unknown[] = stored && typeof stored === 'object' && 'exercises' in stored && Array.isArray(stored.exercises)
    ? stored.exercises : [];
  return [...new Set(template.exerciseIds)].filter(id => Number.isInteger(id) && id > 0).map(exerciseId => {
    const row = rows.find((entry): entry is { exerciseId: number; sets?: unknown } =>
      !!entry && typeof entry === 'object' && 'exerciseId' in entry && entry.exerciseId === exerciseId,
    );
    const sets = Array.isArray(row?.sets) ? row.sets : [];
    return {
      exerciseId,
      sets: (sets.length ? sets : [{}]).map(set => ({
        weightKg: typeof set?.weightKg === 'number' && Number.isFinite(set.weightKg) && set.weightKg >= 0 ? set.weightKg : 0,
        reps: typeof set?.reps === 'number' && Number.isFinite(set.reps) && set.reps >= 0 ? Math.round(set.reps) : 0,
      })),
    };
  });
}

/** Merge a template into a draft exercise list, skipping any exercises already present. */
export function mergeTemplateIntoDraftExercises(
  existing: ReadonlyArray<DraftExercise>,
  template: Template,
): { exercises: DraftExercise[]; added: DraftExercise[]; skippedCount: number } {
  const seen = new Set(existing.map(exercise => exercise.exerciseId));
  const added: DraftExercise[] = [];
  let skippedCount = 0;

  for (const item of templateExercises(template)) {
    if (seen.has(item.exerciseId)) {
      skippedCount += 1;
      continue;
    }
    seen.add(item.exerciseId);
    added.push({
      exerciseId: item.exerciseId,
      sets: (item.sets.length ? item.sets : [{ weightKg: 0, reps: 0 }]).map(set => ({
        weightKg: normalizeWeight(set.weightKg),
        reps: normalizeReps(set.reps),
      })),
    });
  }

  return {
    exercises: [...existing, ...added],
    added,
    skippedCount,
  };
}

export interface AppliedTemplateExercise {
  workoutExercise: WorkoutExercise;
  exercise: Exercise;
  sets: SetEntry[];
}

export interface ApplyTemplateResult {
  added: AppliedTemplateExercise[];
  skippedCount: number;
  lastUsedAt: number;
}

/**
 * Append a template's exercises and sets to an active workout in a single transaction,
 * skipping any exercises already present in the workout so no duplicates are created.
 */
export async function applyTemplateToActiveWorkout(
  workoutId: number,
  template: Template,
): Promise<ApplyTemplateResult> {
  return db.transaction(
    'rw',
    [db.workouts, db.workoutExercises, db.sets, db.exercises, db.templates],
    async () => {
      const workout = await db.workouts.get(workoutId);
      if (!workout || workout.endedAt !== 0) {
        throw new Error('Workout is no longer active');
      }

      const existingWeRows = await db.workoutExercises.where('workoutId').equals(workoutId).toArray();
      const existingExerciseIds = new Set(existingWeRows.map(row => row.exerciseId));
      let nextWeOrder = existingWeRows.length > 0
        ? existingWeRows.reduce(
          (max, row) => Math.max(max, typeof row.order === 'number' && Number.isFinite(row.order) ? row.order : -1),
          -1,
        ) + 1
        : 0;

      const existingSets = await db.sets.where('workoutId').equals(workoutId).toArray();
      const maxPerformedAt = existingSets.reduce(
        (max, set) => Math.max(max, typeof set.performedAt === 'number' && Number.isFinite(set.performedAt) ? set.performedAt : -Infinity),
        -Infinity,
      );
      const basePerformedAt = Number.isFinite(maxPerformedAt)
        ? Math.max(Date.now(), maxPerformedAt + 1)
        : Date.now();
      let sequence = 0;

      const added: AppliedTemplateExercise[] = [];
      let skippedCount = 0;

      for (const item of templateExercises(template)) {
        if (existingExerciseIds.has(item.exerciseId)) {
          skippedCount += 1;
          continue;
        }
        const exercise = await db.exercises.get(item.exerciseId);
        if (!exercise) continue;

        existingExerciseIds.add(item.exerciseId);
        const workoutExercise: WorkoutExercise = {
          workoutId,
          exerciseId: item.exerciseId,
          order: nextWeOrder++,
        };
        workoutExercise.id = await db.workoutExercises.add(workoutExercise);

        const sourceSets = item.sets.length ? item.sets : [{ weightKg: 0, reps: 0 }];
        const setRows: SetEntry[] = sourceSets.map((set, setOrder) => ({
          workoutExerciseId: workoutExercise.id!,
          workoutId,
          exerciseId: item.exerciseId,
          performedAt: basePerformedAt + sequence++,
          order: setOrder,
          weightKg: normalizeWeight(set.weightKg),
          reps: normalizeReps(set.reps),
        }));
        const ids = await db.sets.bulkAdd(setRows, { allKeys: true });
        added.push({
          workoutExercise,
          exercise,
          sets: setRows.map((row, index) => ({ ...row, id: ids[index] })),
        });
      }

      const lastUsedAt = Date.now();
      if (template.id !== undefined) {
        await db.templates.update(template.id, { lastUsedAt });
      }

      return { added, skippedCount, lastUsedAt };
    },
  );
}

/** Edit the template in place; never change a staged or active workout. */
export async function saveTemplate(id: number | undefined, name: string, exercises: DraftExercise[]): Promise<Template> {
  const trimmedName = name.trim();
  if (!trimmedName) throw new Error('Enter a template name.');
  if (!exercises.length) throw new Error('Add at least one exercise.');
  const ids = exercises.map(exercise => exercise.exerciseId);
  if (ids.some(exerciseId => !Number.isInteger(exerciseId) || exerciseId <= 0)) throw new Error('Invalid exercise.');
  if (new Set(ids).size !== ids.length) throw new Error('Add each exercise only once.');
  const draft = {
    exercises: exercises.map(exercise => ({
      exerciseId: exercise.exerciseId,
      sets: (exercise.sets.length ? exercise.sets : [{ weightKg: 0, reps: 0 }]).map(set => ({
        weightKg: normalizeWeight(set.weightKg), reps: normalizeReps(set.reps),
      })),
    })),
  };

  return db.transaction('rw', db.templates, db.exercises, async () => {
    const existing = id === undefined ? undefined : await db.templates.get(id);
    if (id !== undefined && !existing) throw new Error('This template no longer exists.');
    if ((await db.exercises.bulkGet(ids)).some(exercise => !exercise)) {
      throw new Error('Remove exercises that are no longer in your library.');
    }
    const saved: Template = {
      ...existing, name: trimmedName, exerciseIds: ids,
      draftJson: JSON.stringify(draft), lastUsedAt: existing?.lastUsedAt ?? null,
    };
    saved.id = await db.templates.put(saved);
    return saved;
  });
}
