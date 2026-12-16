import {
  db,
  normalizeReps,
  normalizeWeight,
  normalizeWorkoutNote,
  type Exercise,
  type SetEntry,
  type Workout,
} from './gainz-db';
import { TRAINING_TIME_ZONE } from './training-day';

export interface EditableWorkoutExerciseInput {
  exerciseId: number;
  sets: Array<{ weightKg: number; reps: number }>;
}

export interface SaveEditedWorkoutInput {
  startedAt: number;
  endedAt: number;
  note?: string;
  exercises: EditableWorkoutExerciseInput[];
}

export interface LoadedWorkoutExercise {
  key: string;
  exerciseId: number;
  exercise?: Exercise;
  sets: SetEntry[];
}

export interface LoadedWorkoutForEdit {
  workout: Workout;
  exercises: LoadedWorkoutExercise[];
}

const stockholmDateTimeParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TRAINING_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function readStockholmParts(at: number) {
  const parts = stockholmDateTimeParts.formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)!.value;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

/** Format an epoch timestamp as YYYY-MM-DD in Sweden wall-clock time for <input type="date">. */
export function toWorkoutDateInput(at: number): string {
  const { year, month, day } = readStockholmParts(at);
  return `${year}-${month}-${day}`;
}

/** Format an epoch timestamp as HH:MM in Sweden wall-clock time for <input type="time">. */
export function toWorkoutTimeInput(at: number): string {
  const { hour, minute } = readStockholmParts(at);
  return `${hour}:${minute}`;
}

/** Convert a Sweden wall-clock date (YYYY-MM-DD) and time (HH:MM) into UTC epoch milliseconds. */
export function stockholmDateTimeToEpoch(dateStr: string, timeStr: string): number {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) {
    throw new Error('Enter a valid date and time.');
  }

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);

  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year
    || calendarCheck.getUTCMonth() !== month - 1
    || calendarCheck.getUTCDate() !== day
    || hour < 0 || hour > 23
    || minute < 0 || minute > 59
  ) {
    throw new Error('Enter a valid date and time.');
  }

  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute);
  let guess = targetWallMs;
  for (let i = 0; i < 3; i++) {
    const wall = readStockholmParts(guess);
    const wallMs = Date.UTC(
      Number(wall.year),
      Number(wall.month) - 1,
      Number(wall.day),
      Number(wall.hour),
      Number(wall.minute),
    );
    const diff = targetWallMs - wallMs;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/**
 * Resolve edited date/start/end inputs into epoch timestamps.
 * Unchanged inputs preserve the exact original millisecond timestamps.
 * When end time is earlier than start time (e.g. 23:30 -> 00:45), it rolls over to the next day.
 */
export function resolveEditedWorkoutTimes(
  original: Pick<Workout, 'startedAt' | 'endedAt'>,
  dateStr: string,
  startTimeStr: string,
  endTimeStr: string,
): { startedAt: number; endedAt: number } {
  const origDate = toWorkoutDateInput(original.startedAt);
  const origStart = toWorkoutTimeInput(original.startedAt);
  const origEnd = toWorkoutTimeInput(original.endedAt);

  if (dateStr === origDate && startTimeStr === origStart && endTimeStr === origEnd) {
    return { startedAt: original.startedAt, endedAt: original.endedAt };
  }

  const startedAt = stockholmDateTimeToEpoch(dateStr, startTimeStr);

  if (startTimeStr === origStart && endTimeStr === origEnd && startTimeStr === endTimeStr) {
    const duration = Math.max(1, original.endedAt - original.startedAt);
    return { startedAt, endedAt: startedAt + duration };
  }

  if (startTimeStr === endTimeStr) {
    throw new Error('End time must be different from start time.');
  }

  let endedAt = stockholmDateTimeToEpoch(dateStr, endTimeStr);
  if (endedAt <= startedAt) {
    const [year, month, day] = dateStr.split('-').map(Number);
    const nextDate = new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
    endedAt = stockholmDateTimeToEpoch(nextDate, endTimeStr);
  }
  return { startedAt, endedAt };
}

/** Load a finished workout, its ordered exercises, and completed sets for editing. */
export async function loadWorkoutForEdit(workoutId: number): Promise<LoadedWorkoutForEdit> {
  return db.transaction('r', db.workouts, db.workoutExercises, db.sets, db.exercises, async () => {
    const workout = await db.workouts.get(workoutId);
    if (!workout) throw new Error('This workout no longer exists.');
    if (workout.endedAt <= 0) throw new Error('Finish this workout before editing it in History.');

    const weRows = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order || (a.id ?? 0) - (b.id ?? 0));
    const library = await db.exercises.bulkGet(weRows.map(we => we.exerciseId));

    const exercises: LoadedWorkoutExercise[] = [];
    for (let i = 0; i < weRows.length; i++) {
      const we = weRows[i];
      const sets = (await db.sets.where('workoutExerciseId').equals(we.id!).toArray())
        .sort((a, b) => a.order - b.order || (a.id ?? 0) - (b.id ?? 0))
        .filter(set => set.reps > 0);
      exercises.push({
        key: `we-${we.id ?? i}`,
        exerciseId: we.exerciseId,
        exercise: library[i],
        sets,
      });
    }

    return { workout, exercises };
  });
}

/**
 * Edit a finished workout in place inside a single transaction.
 * Keeps workoutExercises/sets orders strictly contiguous (0..n-1) with monotonic performedAt
 * anchored to `startedAt`, and never modifies active workouts, drafts, templates, or other data.
 */
export async function saveEditedWorkout(
  workoutId: number,
  input: SaveEditedWorkoutInput,
): Promise<Workout> {
  if (!Number.isFinite(input.startedAt) || input.startedAt <= 0) {
    throw new Error('Enter a valid workout date and start time.');
  }
  if (!Number.isFinite(input.endedAt) || input.endedAt <= input.startedAt) {
    throw new Error('Workout end time must be after start time.');
  }
  if (!input.exercises.length) {
    throw new Error('Add at least one exercise.');
  }

  const validatedExercises = input.exercises.map(exercise => {
    if (!Number.isInteger(exercise.exerciseId) || exercise.exerciseId <= 0) {
      throw new Error('Invalid exercise.');
    }
    if (!exercise.sets.length) {
      throw new Error('Each exercise needs at least one set.');
    }
    return {
      exerciseId: exercise.exerciseId,
      sets: exercise.sets.map(set => {
        const weightKg = normalizeWeight(set.weightKg);
        const reps = normalizeReps(set.reps);
        if (reps < 1) {
          throw new Error('Every set needs at least 1 rep.');
        }
        return { weightKg, reps };
      }),
    };
  });

  return db.transaction('rw', db.workouts, db.workoutExercises, db.sets, db.exercises, async () => {
    const existing = await db.workouts.get(workoutId);
    if (!existing) throw new Error('This workout no longer exists.');
    if (existing.endedAt <= 0) throw new Error('Active workouts cannot be edited from History.');

    const uniqueIds = [...new Set(validatedExercises.map(ex => ex.exerciseId))];
    if ((await db.exercises.bulkGet(uniqueIds)).some(ex => !ex)) {
      throw new Error('Remove exercises that are no longer in your library.');
    }

    const nextNote = 'note' in input
      ? normalizeWorkoutNote(input.note)
      : normalizeWorkoutNote(existing.note);
    const updated: Workout = {
      ...existing,
      startedAt: input.startedAt,
      endedAt: input.endedAt,
    };
    if (nextNote !== undefined) {
      updated.note = nextNote;
    } else {
      delete updated.note;
    }
    await db.workouts.put(updated);

    const oldWeRows = await db.workoutExercises.where('workoutId').equals(workoutId).toArray();
    const oldWeIds = oldWeRows.map(row => row.id).filter((id): id is number => id !== undefined);
    if (oldWeIds.length) {
      await db.sets.where('workoutExerciseId').anyOf(oldWeIds).delete();
    }
    await db.sets.where('workoutId').equals(workoutId).delete();
    await db.workoutExercises.where('workoutId').equals(workoutId).delete();

    let sequence = 0;
    for (const [exerciseOrder, exercise] of validatedExercises.entries()) {
      const workoutExerciseId = await db.workoutExercises.add({
        workoutId,
        exerciseId: exercise.exerciseId,
        order: exerciseOrder,
      });
      await db.sets.bulkAdd(exercise.sets.map((set, setOrder) => ({
        workoutExerciseId,
        workoutId,
        exerciseId: exercise.exerciseId,
        performedAt: updated.startedAt + sequence++,
        order: setOrder,
        weightKg: set.weightKg,
        reps: set.reps,
      })));
    }

    return updated;
  });
}

/** Delete a finished workout and all of its exercises and sets; never deletes an active workout. */
export async function deleteFinishedWorkout(workoutId: number): Promise<void> {
  await db.transaction('rw', db.workouts, db.workoutExercises, db.sets, async () => {
    const workout = await db.workouts.get(workoutId);
    if (!workout) return;
    if (workout.endedAt <= 0) {
      throw new Error('Active workouts cannot be deleted from History.');
    }
    const oldWeRows = await db.workoutExercises.where('workoutId').equals(workoutId).toArray();
    const oldWeIds = oldWeRows.map(row => row.id).filter((id): id is number => id !== undefined);
    if (oldWeIds.length) {
      await db.sets.where('workoutExerciseId').anyOf(oldWeIds).delete();
    }
    await db.sets.where('workoutId').equals(workoutId).delete();
    await db.workoutExercises.where('workoutId').equals(workoutId).delete();
    await db.workouts.delete(workoutId);
  });
}

export interface ContinueWorkoutOptions {
  /** If true, atomically discard any currently active workout before resuming this one. */
  discardActive?: boolean;
}

/**
 * Reopen a finished workout as the active workout (`endedAt = 0`) inside a single transaction.
 * Preserves the original start time, note, exercises, sets, and order indices so the user can
 * keep logging where they left off. Refuses to create a second active workout unless
 * `discardActive: true` is explicitly passed.
 */
export async function continueFinishedWorkout(
  workoutId: number,
  options?: ContinueWorkoutOptions,
): Promise<Workout> {
  return db.transaction('rw', db.workouts, db.workoutExercises, db.sets, async () => {
    const workout = await db.workouts.get(workoutId);
    if (!workout) throw new Error('This workout no longer exists.');
    if (workout.endedAt <= 0) {
      throw new Error('This workout is already active.');
    }

    const activeWorkouts = await db.workouts.where('endedAt').equals(0).toArray();
    if (activeWorkouts.length > 0) {
      if (!options?.discardActive) {
        throw new Error('Finish or discard your active workout before continuing this one.');
      }
      for (const active of activeWorkouts) {
        if (active.id === undefined) continue;
        const activeWeRows = await db.workoutExercises.where('workoutId').equals(active.id).toArray();
        const activeWeIds = activeWeRows.map(row => row.id).filter((id): id is number => id !== undefined);
        if (activeWeIds.length) {
          await db.sets.where('workoutExerciseId').anyOf(activeWeIds).delete();
        }
        await db.sets.where('workoutId').equals(active.id).delete();
        await db.workoutExercises.where('workoutId').equals(active.id).delete();
        await db.workouts.delete(active.id);
      }
    }

    // Ensure every exercise has at least one set so the active Workout screen can safely append sets.
    const weRows = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order || (a.id ?? 0) - (b.id ?? 0));
    for (const we of weRows) {
      if (we.id === undefined) continue;
      const setCount = await db.sets.where('workoutExerciseId').equals(we.id).count();
      if (setCount === 0) {
        await db.sets.add({
          workoutExerciseId: we.id,
          workoutId,
          exerciseId: we.exerciseId,
          performedAt: Date.now(),
          order: 0,
          weightKg: 0,
          reps: 0,
        });
      }
    }

    const resumed: Workout = { ...workout, endedAt: 0 };
    await db.workouts.put(resumed);
    return resumed;
  });
}

export interface ActiveWorkoutSetCounts {
  totalSets: number;
  completedSets: number;
}

/** Count total and completed (reps > 0) sets across exercises in an active workout. */
export function countWorkoutSets(
  exercises: ReadonlyArray<{ sets: ReadonlyArray<{ reps: number }> }>,
): ActiveWorkoutSetCounts {
  let totalSets = 0;
  let completedSets = 0;
  for (const exercise of exercises) {
    totalSets += exercise.sets.length;
    for (const set of exercise.sets) {
      if (set.reps > 0) completedSets += 1;
    }
  }
  return { totalSets, completedSets };
}

/** Format the live set counter shown at the top of an active workout. */
export function formatActiveWorkoutSets(counts: ActiveWorkoutSetCounts): string {
  const { totalSets, completedSets } = counts;
  const unit = totalSets === 1 ? 'set' : 'sets';
  if (completedSets < totalSets) {
    return `${completedSets} / ${totalSets} ${unit}`;
  }
  return `${totalSets} ${unit}`;
}

/** Return a new array with the item at `index` swapped with `index + offset`, or unchanged when out of bounds. */
export function moveExerciseInList<T>(items: ReadonlyArray<T>, index: number, offset: -1 | 1): T[] {
  const targetIndex = index + offset;
  if (index < 0 || index >= items.length || targetIndex < 0 || targetIndex >= items.length) {
    return items.slice();
  }
  const result = items.slice();
  [result[index], result[targetIndex]] = [result[targetIndex], result[index]];
  return result;
}

export const PERSONAL_BEST_DEFAULT_REPS = 8;

/** Build the single-set payload loaded by the Workout screen's PB button (PB weight × 8 reps). */
export function buildPersonalBestSet(weightKg: number): [{ weightKg: number; reps: number }] {
  return [{ weightKg: normalizeWeight(weightKg), reps: PERSONAL_BEST_DEFAULT_REPS }];
}
