/* ============================================================
   GAINZ — data layer (Dexie / IndexedDB)
   Build this BEFORE any UI. Every screen reads from here.

   Decisions baked in:

   1. `endedAt: 0` means "this workout is still running".
      IndexedDB cannot index null or undefined: a row whose indexed
      key is null does not appear in that index. Use 0 as the sentinel.

   2. Active-workout sets are written to disk when entered, never
      batched until Finish. A staged, not-yet-started workout is also
      persisted in IndexedDB under the `draftWorkout` setting.

   3. Boolean values are not valid IndexedDB keys. `custom`, `favorite`,
      `hidden`, `archived` and `perHand` are deliberately NOT indexes.
      Filter those flags in memory.
   ============================================================ */

import Dexie, { type Table } from 'dexie';
import seed from './gainz-exercises.json';

export const CURRENT_SCHEMA_VERSION = 1;

export type MuscleGroup =
  | 'Chest' | 'Back' | 'Shoulders' | 'Biceps' | 'Triceps' | 'Forearms'
  | 'Quadriceps' | 'Hamstrings' | 'Glutes' | 'Calves' | 'Abdominals'
  | 'Traps' | 'Full body';

export type Equipment =
  | 'barbell' | 'dumbbell' | 'cable' | 'machine'
  | 'smith' | 'plate' | 'bodyweight' | 'other';

export interface Exercise {
  id?: number;
  name: string;
  group: MuscleGroup;
  equipment: Equipment;
  /** true = the logged weight is ONE dumbbell. Label only; never a multiplier. */
  perHand: boolean;
  /** false for everything seeded from gainz-exercises.json */
  custom: boolean;
  /** user preference shown near the top of the exercise picker */
  favorite: boolean;
  /** reversible: omitted from normal pickers, still available in management */
  hidden: boolean;
  /** historical references exist, so the exercise cannot be hard-deleted */
  archived: boolean;
}

export interface Workout {
  id?: number;
  startedAt: number;
  /** 0 while the workout is running. Never null. */
  endedAt: number;
  /** Optional short note about how the workout went. Omitted when empty. */
  note?: string;
}

export interface WorkoutExercise {
  id?: number;
  workoutId: number;
  exerciseId: number;
  /** display order within the workout; supports Reorder Exercises */
  order: number;
}

export interface SetEntry {
  id?: number;
  workoutExerciseId: number;
  /** denormalised so a whole workout can be read without a join */
  workoutId: number;
  /** denormalised so the progress chart can hit one compound index */
  exerciseId: number;
  performedAt: number;
  order: number;
  /** exactly the number shown in the UI. Always a multiple of 0.25. */
  weightKg: number;
  reps: number;
}

export interface BodyweightEntry {
  id?: number;
  at: number;
  kg: number;
}

export interface Template {
  id?: number;
  name: string;
  exerciseIds: number[];
  /** JSON-serialized DraftWorkout — stores weights and reps per exercise */
  draftJson: string;
  lastUsedAt: number | null;
}

export interface DraftSet {
  weightKg: number;
  reps: number;
}

export interface DraftExercise {
  exerciseId: number;
  sets: DraftSet[];
}

/** A not-yet-started workout. Loading a template/history row writes this only. */
export interface DraftWorkout {
  exercises: DraftExercise[];
  /** Optional short note written before pressing Start. */
  note?: string;
  updatedAt: number;
}

/** Known keys include theme, profile fields, backup time, draftWorkout and routineSplits. */
export interface Setting {
  key: string;
  value: unknown;
}

const STORES_V1 = {
  // Do not index Boolean flags: Boolean is not a valid IndexedDB key.
  exercises:        '++id, name, group, equipment',
  workouts:         '++id, startedAt, endedAt',
  workoutExercises: '++id, workoutId, exerciseId, [workoutId+order]',
  sets:             '++id, workoutExerciseId, workoutId, exerciseId, [exerciseId+performedAt]',
  bodyweight:       '++id, at',
  templates:        '++id, name',
  settings:         'key',
};

class GainzDB extends Dexie {
  exercises!: Table<Exercise, number>;
  workouts!: Table<Workout, number>;
  workoutExercises!: Table<WorkoutExercise, number>;
  sets!: Table<SetEntry, number>;
  bodyweight!: Table<BodyweightEntry, number>;
  templates!: Table<Template, number>;
  settings!: Table<Setting, string>;

  constructor() {
    super('gainz');
    this.version(1).stores(STORES_V1);
    this.version(2).stores(STORES_V1).upgrade(tx =>
      repairOrderInTables(
        tx.table<WorkoutExercise, number>('workoutExercises'),
        tx.table<SetEntry, number>('sets'),
      ),
    );
  }
}

export const db = new GainzDB();

/* ---------- exercise editing ---------- */

export type ExerciseDetails = Pick<Exercise, 'name' | 'group' | 'equipment' | 'perHand' | 'favorite'>;

/** Keep the ID and all workout/history references intact; only edit metadata. */
export async function updateExercise(id: number, details: ExerciseDetails): Promise<Exercise> {
  const name = details.name.trim();
  if (!name) throw new Error('Enter an exercise name');

  return db.transaction('rw', db.exercises, async () => {
    const exercise = await db.exercises.get(id);
    if (!exercise) throw new Error('Exercise no longer exists');
    const changes: ExerciseDetails = {
      name,
      group: details.group,
      equipment: details.equipment,
      perHand: details.perHand,
      favorite: details.favorite,
    };
    await db.exercises.update(id, changes);
    return { ...exercise, ...changes };
  });
}

/** Remove an exercise; when wiping history, re-index affected workouts' exercise order. */
export async function deleteExercise(exerciseId: number, wipeHistory: boolean): Promise<void> {
  await db.transaction('rw', db.exercises, db.workoutExercises, db.sets, async () => {
    if (wipeHistory) {
      await db.sets.where('exerciseId').equals(exerciseId).delete();
      const weRows = await db.workoutExercises.where('exerciseId').equals(exerciseId).toArray();
      const affectedWorkoutIds = [...new Set(weRows.map(row => row.workoutId))];
      const weIds = weRows
        .map(row => row.id)
        .filter((id): id is number => id !== undefined);
      if (weIds.length) await db.workoutExercises.bulkDelete(weIds);
      for (const workoutId of affectedWorkoutIds) {
        await reindexWorkoutExercisesForWorkout(workoutId);
      }
      await db.exercises.delete(exerciseId);
    } else {
      const setCount = await db.sets.where('exerciseId').equals(exerciseId).count();
      if (setCount > 0) {
        await db.exercises.update(exerciseId, { archived: true, hidden: true });
      } else {
        await db.exercises.delete(exerciseId);
      }
    }
  });
}

/** Restore an archived or hidden exercise back into the active library. */
export async function restoreExercise(exerciseId: number): Promise<void> {
  await db.exercises.update(exerciseId, { archived: false, hidden: false });
}

type SeedExercise = Omit<Exercise, 'id' | 'custom' | 'favorite' | 'hidden' | 'archived'>;

/**
 * Re-add deleted factory exercises and unarchive any archived/hidden factory
 * exercises without touching custom exercises or workout history.
 */
export async function restoreFactoryExercises(): Promise<{ added: number; unarchived: number }> {
  return db.transaction('rw', db.exercises, async () => {
    const existing = await db.exercises.toArray();
    const byName = new Map<string, Exercise[]>();
    for (const ex of existing) {
      const key = ex.name.trim().toLowerCase();
      const list = byName.get(key);
      if (list) list.push(ex);
      else byName.set(key, [ex]);
    }

    const toAdd: Exercise[] = [];
    let unarchived = 0;

    for (const factory of seed.exercises as SeedExercise[]) {
      const key = factory.name.trim().toLowerCase();
      const matches = byName.get(key);
      if (!matches || matches.length === 0) {
        toAdd.push({
          ...factory,
          custom: false,
          favorite: false,
          hidden: false,
          archived: false,
        });
        continue;
      }
      const hasVisible = matches.some(ex => !ex.archived && !ex.hidden);
      if (!hasVisible) {
        const target = matches.find(ex => !ex.custom) ?? matches[0];
        if (target.id !== undefined) {
          await db.exercises.update(target.id, { archived: false, hidden: false });
          unarchived += 1;
        }
      }
    }

    if (toAdd.length > 0) {
      await db.exercises.bulkAdd(toAdd);
    }

    return { added: toAdd.length, unarchived };
  });
}

/* ---------- order integrity & repair ---------- */

function finiteOrder(value: unknown, fallback = Infinity): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function compareByOrderThenId(
  a: { order: number; id?: number },
  b: { order: number; id?: number },
): number {
  return finiteOrder(a.order) - finiteOrder(b.order)
    || finiteOrder(a.id) - finiteOrder(b.id);
}

function compareByPerformedAtThenId(
  a: { performedAt: number; id?: number },
  b: { performedAt: number; id?: number },
): number {
  return finiteOrder(a.performedAt) - finiteOrder(b.performedAt)
    || finiteOrder(a.id) - finiteOrder(b.id);
}

function nextOrder(existing: ReadonlyArray<{ order: number }>): number {
  return existing.length > 0
    ? existing.reduce((max, item) => Math.max(max, finiteOrder(item.order, -1)), -1) + 1
    : 0;
}

/** Re-normalize workoutExercise orders per workoutId (order ASC, id ASC -> 0..n-1). */
export function normalizeWorkoutExerciseOrders(rows: WorkoutExercise[]): WorkoutExercise[] {
  const byWorkout = new Map<number, Array<{ row: WorkoutExercise; index: number }>>();
  rows.forEach((row, index) => {
    const group = byWorkout.get(row.workoutId);
    if (group) group.push({ row, index });
    else byWorkout.set(row.workoutId, [{ row, index }]);
  });

  const result = rows.slice();
  for (const group of byWorkout.values()) {
    group.sort((a, b) => compareByOrderThenId(a.row, b.row) || a.index - b.index);
    group.forEach(({ row, index }, order) => {
      result[index] = row.order === order ? row : { ...row, order };
    });
  }
  return result;
}

/**
 * Re-normalize set orders per workoutExerciseId using performedAt ASC, id ASC -> 0..n-1.
 * Intentionally ignores existing `order` so historical inverted sets are repaired.
 */
export function normalizeSetOrders(rows: SetEntry[]): SetEntry[] {
  const byWorkoutExercise = new Map<number, Array<{ row: SetEntry; index: number }>>();
  rows.forEach((row, index) => {
    const group = byWorkoutExercise.get(row.workoutExerciseId);
    if (group) group.push({ row, index });
    else byWorkoutExercise.set(row.workoutExerciseId, [{ row, index }]);
  });

  const result = rows.slice();
  for (const group of byWorkoutExercise.values()) {
    group.sort((a, b) => compareByPerformedAtThenId(a.row, b.row) || a.index - b.index);
    group.forEach(({ row, index }, order) => {
      result[index] = row.order === order ? row : { ...row, order };
    });
  }
  return result;
}

async function repairOrderInTables(
  workoutExercisesTable: Table<WorkoutExercise, number>,
  setsTable: Table<SetEntry, number>,
): Promise<{ workoutExercisesUpdated: number; setsUpdated: number }> {
  const allWorkoutExercises = await workoutExercisesTable.toArray();
  const normalizedWorkoutExercises = normalizeWorkoutExerciseOrders(allWorkoutExercises);
  const changedWorkoutExercises = normalizedWorkoutExercises.filter(
    (row, index) => row !== allWorkoutExercises[index],
  );
  if (changedWorkoutExercises.length) {
    await workoutExercisesTable.bulkPut(changedWorkoutExercises);
  }

  const allSets = await setsTable.toArray();
  const normalizedSets = normalizeSetOrders(allSets);
  const changedSets = normalizedSets.filter(
    (row, index) => row !== allSets[index],
  );
  if (changedSets.length) {
    await setsTable.bulkPut(changedSets);
  }

  return {
    workoutExercisesUpdated: changedWorkoutExercises.length,
    setsUpdated: changedSets.length,
  };
}

/** Repair any duplicate, gapped, or chronologically inverted `order` values in-place. */
export async function repairOrderIndices(): Promise<{ workoutExercisesUpdated: number; setsUpdated: number }> {
  return db.transaction('rw', db.workoutExercises, db.sets, () =>
    repairOrderInTables(db.workoutExercises, db.sets),
  );
}

async function reindexWorkoutExercisesForWorkout(workoutId: number): Promise<void> {
  const siblings = await db.workoutExercises.where('workoutId').equals(workoutId).toArray();
  siblings.sort(compareByOrderThenId);
  const changed: WorkoutExercise[] = [];
  siblings.forEach((row, order) => {
    if (row.order !== order) changed.push({ ...row, order });
  });
  if (changed.length) await db.workoutExercises.bulkPut(changed);
}

async function reindexSetsForWorkoutExercise(workoutExerciseId: number): Promise<void> {
  const siblings = await db.sets.where('workoutExerciseId').equals(workoutExerciseId).toArray();
  siblings.sort(compareByOrderThenId);
  const changed: SetEntry[] = [];
  siblings.forEach((row, order) => {
    if (row.order !== order) changed.push({ ...row, order });
  });
  if (changed.length) await db.sets.bulkPut(changed);
}

/* ---------- validated numeric values ---------- */

/** Accept Android locale decimals ("12,5" or "12.5") and store quarter-kilo values. */
export function normalizeQuarterKg(value: number | string): number {
  const parsed = typeof value === 'number'
    ? value
    : Number(value.trim().replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error('Weight must be a finite, non-negative number');
  }
  return Math.round((parsed + Number.EPSILON) * 4) / 4;
}

/** Validate weight without rounding — for direct keyboard input. */
export function normalizeWeight(value: number | string): number {
  const parsed = typeof value === 'number'
    ? value
    : Number(value.toString().trim().replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error('Weight must be a finite, non-negative number');
  }
  return parsed;
}

export function normalizeReps(value: number | string): number {
  const parsed = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error('Repetitions must be a finite, non-negative number');
  }
  return Math.round(parsed);
}

/** Volume for one set is weightKg * reps. Nothing else, ever. */
export function setVolumeKg(weightKg: number, reps: number): number {
  return weightKg * reps;
}

/** Normalize a workout note by trimming outer whitespace; returns undefined when empty. */
export function normalizeWorkoutNote(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/* ---------- staged workout ---------- */

const DRAFT_KEY = 'draftWorkout';

export async function getDraftWorkout(): Promise<DraftWorkout | undefined> {
  const row = await db.settings.get(DRAFT_KEY);
  if (!row || !isRecord(row.value) || !Array.isArray(row.value.exercises)) return undefined;
  return row.value as unknown as DraftWorkout;
}

export async function saveDraftWorkout(
  draft: Omit<DraftWorkout, 'updatedAt'> | DraftWorkout,
): Promise<void> {
  const value: DraftWorkout = {
    exercises: draft.exercises.map(exercise => ({
      exerciseId: exercise.exerciseId,
      sets: (exercise.sets.length ? exercise.sets : [{ weightKg: 0, reps: 0 }]).map(set => ({
        weightKg: normalizeWeight(set.weightKg),
        reps: normalizeReps(set.reps),
      })),
    })),
    ...(typeof draft.note === 'string' && draft.note.trim().length > 0 ? { note: draft.note } : {}),
    updatedAt: Date.now(),
  };
  await db.settings.put({ key: DRAFT_KEY, value });
}

export async function clearDraftWorkout(): Promise<void> {
  await db.settings.delete(DRAFT_KEY);
}

/* ---------- the active workout ---------- */

export async function getActiveWorkout(): Promise<Workout | undefined> {
  return db.workouts.where('endedAt').equals(0).first();
}

/** Persist the note for an active (unfinished) workout without touching finished history. */
export async function updateActiveWorkoutNote(workoutId: number, note: string): Promise<void> {
  await db.transaction('rw', db.workouts, async () => {
    const workout = await db.workouts.get(workoutId);
    if (!workout || workout.endedAt !== 0) return;
    const updated: Workout = { ...workout };
    if (note.trim().length > 0) {
      updated.note = note;
    } else {
      delete updated.note;
    }
    await db.workouts.put(updated);
  });
}

/** Add an exercise (and its initial placeholder set) to an active workout. */
export async function addExerciseToWorkout(
  workoutId: number,
  exerciseId: number,
): Promise<{ workoutExercise: WorkoutExercise; initialSet: SetEntry }> {
  return db.transaction('rw', db.workouts, db.workoutExercises, db.sets, async () => {
    const workout = await db.workouts.get(workoutId);
    if (!workout || workout.endedAt !== 0) {
      throw new Error('Workout is no longer active');
    }
    const existing = await db.workoutExercises.where('workoutId').equals(workoutId).toArray();
    const workoutExercise: WorkoutExercise = {
      workoutId,
      exerciseId,
      order: nextOrder(existing),
    };
    workoutExercise.id = await db.workoutExercises.add(workoutExercise);

    const initialSet: SetEntry = {
      workoutExerciseId: workoutExercise.id,
      workoutId,
      exerciseId,
      performedAt: Date.now(),
      order: 0,
      weightKg: 0,
      reps: 0,
    };
    initialSet.id = await db.sets.add(initialSet);
    return { workoutExercise, initialSet };
  });
}

/** Delete an exercise and its sets from a workout, re-indexing remaining sibling exercises to 0..n-1. */
export async function removeExerciseFromWorkout(workoutExerciseId: number): Promise<void> {
  await db.transaction('rw', db.workoutExercises, db.sets, async () => {
    const target = await db.workoutExercises.get(workoutExerciseId);
    if (!target) return;
    await db.sets.where('workoutExerciseId').equals(workoutExerciseId).delete();
    await db.workoutExercises.delete(workoutExerciseId);
    await reindexWorkoutExercisesForWorkout(target.workoutId);
  });
}

/**
 * Persist a new display order for exercises in an active workout.
 * Assigns strictly contiguous `order` values (0..n-1) inside a single transaction,
 * preserving any exercises not listed in `orderedWorkoutExerciseIds` at the end
 * in their existing order. Never modifies finished workouts or other workouts.
 */
export async function reorderWorkoutExercises(
  workoutId: number,
  orderedWorkoutExerciseIds: ReadonlyArray<number>,
): Promise<WorkoutExercise[]> {
  return db.transaction('rw', db.workouts, db.workoutExercises, async () => {
    const workout = await db.workouts.get(workoutId);
    if (!workout || workout.endedAt !== 0) {
      throw new Error('Workout is no longer active');
    }

    const existing = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort(compareByOrderThenId);
    const byId = new Map<number, WorkoutExercise>();
    for (const row of existing) {
      if (row.id !== undefined) byId.set(row.id, row);
    }

    const ordered: WorkoutExercise[] = [];
    for (const id of orderedWorkoutExerciseIds) {
      const row = byId.get(id);
      if (!row) continue;
      ordered.push(row);
      byId.delete(id);
    }
    for (const row of existing) {
      if (row.id !== undefined && byId.has(row.id)) {
        ordered.push(row);
        byId.delete(row.id);
      }
    }

    const changed: WorkoutExercise[] = [];
    const normalized = ordered.map((row, order) => {
      if (row.order === order) return row;
      const updated = { ...row, order };
      changed.push(updated);
      return updated;
    });
    if (changed.length) {
      await db.workoutExercises.bulkPut(changed);
    }
    return normalized;
  });
}

/** Append a set to an active workout exercise using max(order)+1 and monotonic performedAt. */
export async function addSetToWorkoutExercise(
  workoutExerciseId: number,
  set: Pick<SetEntry, 'weightKg' | 'reps'>,
): Promise<SetEntry> {
  return db.transaction('rw', db.workouts, db.workoutExercises, db.sets, async () => {
    const target = await db.workoutExercises.get(workoutExerciseId);
    if (!target || (await db.workouts.get(target.workoutId))?.endedAt !== 0) {
      throw new Error('This exercise is no longer in an active workout');
    }
    const existing = await db.sets.where('workoutExerciseId').equals(workoutExerciseId).toArray();
    const maxPerformedAt = existing.reduce(
      (max, item) => Math.max(max, finiteOrder(item.performedAt, -Infinity)),
      -Infinity,
    );
    const performedAt = Number.isFinite(maxPerformedAt)
      ? Math.max(Date.now(), maxPerformedAt + 1)
      : Date.now();
    const entry: SetEntry = {
      workoutExerciseId,
      workoutId: target.workoutId,
      exerciseId: target.exerciseId,
      performedAt,
      order: nextOrder(existing),
      weightKg: normalizeWeight(set.weightKg),
      reps: normalizeReps(set.reps),
    };
    entry.id = await db.sets.add(entry);
    return entry;
  });
}

/** Delete a set from a workout exercise, re-indexing remaining sibling sets to 0..n-1. */
export async function deleteSetFromWorkout(setId: number): Promise<void> {
  await db.transaction('rw', db.sets, async () => {
    const target = await db.sets.get(setId);
    if (!target) return;
    await db.sets.delete(setId);
    await reindexSetsForWorkoutExercise(target.workoutExerciseId);
  });
}

/** Replace an active exercise's sets atomically while preserving editable row IDs. */
export async function replaceWorkoutExerciseSets(
  workoutExerciseId: number,
  nextSets: ReadonlyArray<Pick<SetEntry, 'weightKg' | 'reps'>>,
): Promise<SetEntry[]> {
  if (!nextSets.length) {
    throw new Error('At least one set is required');
  }
  const normalized = nextSets.map(set => ({
    weightKg: normalizeWeight(set.weightKg),
    reps: normalizeReps(set.reps),
  }));
  return db.transaction('rw', db.workouts, db.workoutExercises, db.sets, async () => {
    const target = await db.workoutExercises.get(workoutExerciseId);
    if (!target || (await db.workouts.get(target.workoutId))?.endedAt !== 0) {
      throw new Error('This exercise is no longer in an active workout');
    }
    const existing = (await db.sets.where('workoutExerciseId').equals(workoutExerciseId).toArray())
      .sort(compareByOrderThenId);
    const basePerformedAt = Date.now();
    const copies = normalized.map(({ weightKg, reps }, order) => ({
      id: existing[order]?.id,
      workoutExerciseId,
      workoutId: target.workoutId,
      exerciseId: target.exerciseId,
      performedAt: basePerformedAt + order,
      order,
      weightKg,
      reps,
    }));
    const ids = await db.sets.bulkPut(copies, { allKeys: true });
    const surplusIds = existing
      .slice(copies.length)
      .map(set => set.id)
      .filter((id): id is number => id !== undefined);
    if (surplusIds.length) {
      await db.sets.bulkDelete(surplusIds);
    }
    return copies.map((set, index) => ({ ...set, id: ids[index] }));
  });
}

/** Copy the displayed performance into the active exercise, keeping its editable row IDs. */
export async function copyLastTimeSets(
  workoutExerciseId: number,
  lastSets: ReadonlyArray<Pick<SetEntry, 'weightKg' | 'reps'>>,
): Promise<SetEntry[]> {
  return replaceWorkoutExerciseSets(workoutExerciseId, lastSets);
}

/**
 * A workout begins ONLY here. The transaction prevents a double-tap from
 * creating two active workouts and atomically converts the persisted draft
 * into real workout rows. Loading a template or old workout must never call
 * this function until the user explicitly presses Start.
 */
export async function startWorkout(draftOverride?: DraftWorkout): Promise<number> {
  return db.transaction(
    'rw',
    db.workouts,
    db.workoutExercises,
    db.sets,
    db.settings,
    async () => {
      const existing = await db.workouts.where('endedAt').equals(0).first();
      if (existing?.id) return existing.id;

      const draft = draftOverride ?? await getDraftWorkout();
      const startedAt = Date.now();
      const newWorkout: Workout = { startedAt, endedAt: 0 };
      if (typeof draft?.note === 'string' && draft.note.trim().length > 0) {
        newWorkout.note = draft.note;
      }
      const workoutId = await db.workouts.add(newWorkout);
      let sequence = 0;

      if (draft) {
        for (const [exerciseOrder, draftExercise] of draft.exercises.entries()) {
          const workoutExerciseId = await db.workoutExercises.add({
            workoutId,
            exerciseId: draftExercise.exerciseId,
            order: exerciseOrder,
          });
          const sourceSets = draftExercise.sets.length
            ? draftExercise.sets
            : [{ weightKg: 0, reps: 0 }];
          await db.sets.bulkAdd(sourceSets.map((set, setOrder) => ({
            workoutExerciseId,
            workoutId,
            exerciseId: draftExercise.exerciseId,
            performedAt: startedAt + sequence++,
            order: setOrder,
            weightKg: normalizeWeight(set.weightKg),
            reps: normalizeReps(set.reps),
          })));
        }
      }

      await db.settings.delete(DRAFT_KEY);
      return workoutId;
    },
  );
}

/**
 * Finish is the commit boundary for history. Every remaining row with reps > 0
 * is treated as performed; zero-rep placeholder rows are discarded. An empty
 * workout is kept active so the user can add a real set or explicitly abandon it.
 */
export async function finishWorkout(workoutId: number, noteOverride?: string): Promise<void> {
  await db.transaction('rw', db.workouts, db.workoutExercises, db.sets, async () => {
    const workout = await db.workouts.get(workoutId);
    if (!workout) throw new Error('Workout not found');
    if (workout.endedAt !== 0) throw new Error('Workout is already finished');

    const rows = await db.sets.where('workoutId').equals(workoutId).toArray();
    const completed = rows.filter(row => row.reps > 0);
    if (!completed.length) {
      throw new Error('Log at least one set before finishing the workout');
    }

    const placeholderIds = rows
      .filter(row => row.reps <= 0 && row.id !== undefined)
      .map(row => row.id as number);
    if (placeholderIds.length) await db.sets.bulkDelete(placeholderIds);

    const exerciseRows = await db.workoutExercises.where('workoutId').equals(workoutId).toArray();
    const usedWorkoutExerciseIds = new Set(completed.map(row => row.workoutExerciseId));
    const emptyExerciseIds = exerciseRows
      .filter(row => row.id !== undefined && !usedWorkoutExerciseIds.has(row.id))
      .map(row => row.id as number);
    if (emptyExerciseIds.length) await db.workoutExercises.bulkDelete(emptyExerciseIds);

    // Re-normalize remaining exercises and sets to contiguous 0..n-1 after pruning placeholders.
    await reindexWorkoutExercisesForWorkout(workoutId);
    for (const workoutExerciseId of usedWorkoutExerciseIds) {
      await reindexSetsForWorkoutExercise(workoutExerciseId);
    }

    const endedAt = Math.max(Date.now(), workout.startedAt + 1);
    const normalizedNote = normalizeWorkoutNote(
      noteOverride !== undefined ? noteOverride : workout.note,
    );
    const finished: Workout = { ...workout, endedAt };
    if (normalizedNote !== undefined) {
      finished.note = normalizedNote;
    } else {
      delete finished.note;
    }
    await db.workouts.put(finished);
  });
}

/** Discard an active (unfinished) workout and its rows; never deletes finished history. */
export async function abandonActiveWorkout(workoutId: number): Promise<void> {
  await db.transaction('rw', db.workouts, db.workoutExercises, db.sets, async () => {
    const workout = await db.workouts.get(workoutId);
    if (!workout || workout.endedAt !== 0) return;
    await db.sets.where('workoutId').equals(workoutId).delete();
    await db.workoutExercises.where('workoutId').equals(workoutId).delete();
    await db.workouts.delete(workoutId);
  });
}

/* ---------- progress chart feed ---------- */

export async function setsForExercise(exerciseId: number): Promise<SetEntry[]> {
  return db.sets
    .where('[exerciseId+performedAt]')
    .between([exerciseId, Dexie.minKey], [exerciseId, Dexie.maxKey])
    .toArray();
}

export type ChartSetRow = SetEntry & {
  workoutStartedAt: number;
  workoutNote?: string;
};

/**
 * Use this for sessionsFromSets(). Candles are bucketed by the workout's real
 * start time, not by whichever set happened to be entered first.
 */
export async function chartRowsForExercise(exerciseId: number): Promise<ChartSetRow[]> {
  return chartRows(exerciseId);
}

export async function chartRowsForAllExercises(): Promise<ChartSetRow[]> {
  return chartRows();
}

async function chartRows(exerciseId?: number): Promise<ChartSetRow[]> {
  return db.transaction('r', db.sets, db.workouts, async () => {
    const sets = exerciseId === undefined ? await db.sets.toArray() : await setsForExercise(exerciseId);
    const rows = sets.filter(row => row.reps > 0);
    const ids = [...new Set(rows.map(row => row.workoutId))];
    const workouts = await db.workouts.bulkGet(ids);
    const workoutMeta = new Map<number, { startedAt: number; note?: string }>();
    workouts.forEach((workout, index) => {
      // Sets enter progress charts once Finish commits the workout to history.
      if (workout && workout.endedAt > 0) {
        const note = normalizeWorkoutNote(workout.note);
        workoutMeta.set(ids[index], { startedAt: workout.startedAt, note });
      }
    });
    return rows.flatMap(row => {
      const meta = workoutMeta.get(row.workoutId);
      if (!meta) return [];
      return meta.note !== undefined
        ? [{ ...row, workoutStartedAt: meta.startedAt, workoutNote: meta.note }]
        : [{ ...row, workoutStartedAt: meta.startedAt }];
    });
  });
}

/* ---------- previous performance & personal bests ---------- */

/** The "Last time" strip on the workout screen, and the source for USE LAST TIME. */
export async function lastPerformance(
  exerciseId: number,
  excludeWorkoutId?: number,
): Promise<SetEntry[]> {
  const rows = (await setsForExercise(exerciseId))
    .filter(row => row.workoutId !== excludeWorkoutId && row.reps > 0);
  if (!rows.length) return [];

  const ids = [...new Set(rows.map(row => row.workoutId))];
  const workouts = await db.workouts.bulkGet(ids);
  let latestId: number | undefined;
  let latestStart = -Infinity;
  workouts.forEach((workout, index) => {
    if (workout && workout.endedAt > 0 && workout.startedAt > latestStart) {
      latestStart = workout.startedAt;
      latestId = ids[index];
    }
  });
  if (latestId === undefined) return [];
  return rows.filter(row => row.workoutId === latestId).sort(compareByOrderThenId);
}

/**
 * Heaviest single completed set ever logged in a finished workout for this exercise,
 * or null when the exercise has no finished history yet.
 */
export async function personalBestWeight(
  exerciseId: number,
  excludeWorkoutId?: number,
): Promise<number | null> {
  const rows = (await chartRowsForExercise(exerciseId))
    .filter(row => row.workoutId !== excludeWorkoutId);
  if (!rows.length) return null;
  return rows.reduce((max, row) => Math.max(max, row.weightKg), 0);
}

/** A personal best is the heaviest single set ever logged for the exercise. */
export async function bestWeightKg(exerciseId: number): Promise<number> {
  return (await personalBestWeight(exerciseId)) ?? 0;
}

/** Personal bests across all visible exercises, derived strictly from finished workouts. */
export async function personalBests(): Promise<Array<{ exercise: Exercise; weight: number }>> {
  return db.transaction('r', db.exercises, db.sets, db.workouts, async () => {
    const [allExercises, allSets, finishedWorkouts] = await Promise.all([
      db.exercises.toArray(),
      db.sets.toArray(),
      db.workouts.where('endedAt').above(0).toArray(),
    ]);
    const finishedIds = new Set(
      finishedWorkouts.map(w => w.id).filter((id): id is number => id !== undefined),
    );
    const maxWeightByEx = new Map<number, number>();
    for (const set of allSets) {
      if (set.reps <= 0 || !finishedIds.has(set.workoutId)) continue;
      const prev = maxWeightByEx.get(set.exerciseId);
      if (prev === undefined || set.weightKg > prev) {
        maxWeightByEx.set(set.exerciseId, set.weightKg);
      }
    }
    const result: Array<{ exercise: Exercise; weight: number }> = [];
    for (const ex of allExercises) {
      if (ex.id === undefined || ex.archived || ex.hidden) continue;
      const weight = maxWeightByEx.get(ex.id);
      if (weight !== undefined) result.push({ exercise: ex, weight });
    }
    result.sort((a, b) => b.weight - a.weight || a.exercise.name.localeCompare(b.exercise.name));
    return result;
  });
}

/* ---------- export / restore ---------- */

export interface Backup {
  app: 'gainz';
  schemaVersion: number;
  exportedAt: number;
  exercises: Exercise[];
  workouts: Workout[];
  workoutExercises: WorkoutExercise[];
  sets: SetEntry[];
  bodyweight: BodyweightEntry[];
  templates: Template[];
  settings: Setting[];
}

const BACKUP_ARRAY_KEYS = [
  'exercises', 'workouts', 'workoutExercises', 'sets',
  'bodyweight', 'templates', 'settings',
] as const;

export async function exportBackup(): Promise<Backup> {
  const exportedAt = Date.now();
  await db.settings.put({ key: 'lastBackupAt', value: exportedAt });
  const [exercises, workouts, workoutExercises, sets, bodyweight, templates, settings] =
    await Promise.all([
      db.exercises.toArray(), db.workouts.toArray(), db.workoutExercises.toArray(),
      db.sets.toArray(), db.bodyweight.toArray(), db.templates.toArray(), db.settings.toArray(),
    ]);
  return {
    app: 'gainz',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt,
    exercises,
    workouts,
    workoutExercises,
    sets,
    bodyweight,
    templates,
    settings,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBackup(value: unknown): Backup {
  if (!isRecord(value) || value.app !== 'gainz') {
    throw new Error('Not a GAINZ backup file');
  }
  if (!Number.isInteger(value.schemaVersion) || (value.schemaVersion as number) < 1) {
    throw new Error('Backup has an invalid schema version');
  }
  if ((value.schemaVersion as number) > CURRENT_SCHEMA_VERSION) {
    throw new Error('Backup is from a newer version of GAINZ');
  }
  for (const key of BACKUP_ARRAY_KEYS) {
    if (!Array.isArray(value[key])) throw new Error(`Backup is missing ${key}`);
  }

  const backup = value as unknown as Backup;
  // Normalize flags so early development backups created before these fields
  // existed can still be restored safely, and repair any corrupted order values.
  return {
    ...backup,
    exercises: backup.exercises.map(exercise => ({
      ...exercise,
      custom: Boolean(exercise.custom),
      favorite: Boolean(exercise.favorite),
      hidden: Boolean(exercise.hidden),
      archived: Boolean(exercise.archived),
    })),
    workouts: backup.workouts.map(workout => {
      const normalizedNote = normalizeWorkoutNote(workout.note);
      if (normalizedNote !== undefined) {
        return { ...workout, note: normalizedNote };
      }
      const { note: _ignored, ...rest } = workout;
      return rest;
    }),
    workoutExercises: normalizeWorkoutExerciseOrders(backup.workoutExercises),
    sets: normalizeSetOrders(backup.sets),
  };
}

/** Destructive. Download a fresh export and confirm in-app before calling this. */
export async function restoreBackup(value: unknown): Promise<void> {
  const backup = parseBackup(value); // validate fully before clearing anything
  await db.transaction(
    'rw',
    [
      db.exercises,
      db.workouts,
      db.workoutExercises,
      db.sets,
      db.bodyweight,
      db.templates,
      db.settings,
    ],
    async () => {
      await Promise.all([
        db.exercises.clear(), db.workouts.clear(), db.workoutExercises.clear(),
        db.sets.clear(), db.bodyweight.clear(), db.templates.clear(), db.settings.clear(),
      ]);
      await db.exercises.bulkAdd(backup.exercises);
      await db.workouts.bulkAdd(backup.workouts);
      await db.workoutExercises.bulkAdd(backup.workoutExercises);
      await db.sets.bulkAdd(backup.sets);
      await db.bodyweight.bulkAdd(backup.bodyweight);
      await db.templates.bulkAdd(backup.templates);
      await db.settings.bulkAdd(backup.settings);
    },
  );
}

/* ---------- first run ---------- */

export async function seedIfEmpty(): Promise<void> {
  if (await db.exercises.count()) return;
  type SeedExercise = Omit<Exercise, 'id' | 'custom' | 'favorite' | 'hidden' | 'archived'>;
  await db.exercises.bulkAdd(
    (seed.exercises as SeedExercise[]).map(exercise => ({
      ...exercise,
      custom: false,
      favorite: false,
      hidden: false,
      archived: false,
    })),
  );
}
