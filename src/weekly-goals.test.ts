import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { GROUPS } from './exercise-options';
import { db } from './gainz-db';
import { stockholmDateTimeToEpoch } from './workouts';
import {
  buildMuscleHistorySeries,
  buildWeekGoalsSnapshot,
  buildWeekTrendWindow,
  classifyVolumeZone,
  computeSwipeWeekDelta,
  ensureWeekInWindow,
  formatSetCount,
  formatWeekRange,
  getIndirectMuscleGroups,
  getWeekStartDate,
  loadWeeklyGoalsDataset,
  MUSCLE_VOLUME_TARGETS,
  panWeekWindow,
  TARGET_BY_GROUP,
  weekStartKey,
} from './weekly-goals';

beforeEach(async () => {
  db.close();
  await db.delete();
  await db.open();
});

async function seedExercise(
  name: string,
  group: (typeof GROUPS)[number],
  flags?: { archived?: boolean; hidden?: boolean },
): Promise<number> {
  return db.exercises.add({
    name,
    group,
    equipment: 'barbell',
    perHand: false,
    custom: false,
    favorite: false,
    hidden: flags?.hidden ?? false,
    archived: flags?.archived ?? false,
  });
}

async function seedWorkout(
  dateStr: string,
  timeStr: string,
  entries: Array<{ exerciseId: number; sets: Array<{ weightKg: number; reps: number }> }>,
  options?: { active?: boolean },
): Promise<number> {
  const startedAt = stockholmDateTimeToEpoch(dateStr, timeStr);
  const endedAt = options?.active ? 0 : startedAt + 45 * 60_000;
  const workoutId = await db.workouts.add({ startedAt, endedAt });
  let seq = 0;
  for (const [exerciseOrder, entry] of entries.entries()) {
    const workoutExerciseId = await db.workoutExercises.add({
      workoutId,
      exerciseId: entry.exerciseId,
      order: exerciseOrder,
    });
    await db.sets.bulkAdd(entry.sets.map((set, setOrder) => ({
      workoutExerciseId,
      workoutId,
      exerciseId: entry.exerciseId,
      performedAt: startedAt + seq++,
      order: setOrder,
      weightKg: set.weightKg,
      reps: set.reps,
    })));
  }
  return workoutId;
}

describe('research-backed volume targets & fractional mapping', () => {
  it('defines ordered evidence-based landmarks for the 11 tracked muscle groups (excluding Glutes and Full body)', () => {
    const trackedGroups = GROUPS.filter(group => group !== 'Full body' && group !== 'Glutes');
    expect(MUSCLE_VOLUME_TARGETS).toHaveLength(11);
    expect(MUSCLE_VOLUME_TARGETS.map(t => t.group).sort()).toEqual([...trackedGroups].sort());
    expect(MUSCLE_VOLUME_TARGETS.some(t => (t.group as string) === 'Glutes')).toBe(false);

    for (const target of MUSCLE_VOLUME_TARGETS) {
      expect(target.mev).toBeGreaterThan(0);
      expect(target.targetMin).toBeGreaterThan(target.mev);
      expect(target.targetMax).toBeGreaterThan(target.targetMin);
      expect(target.mrv).toBeGreaterThanOrEqual(target.targetMax);
      expect(target.rationale.trim().length).toBeGreaterThan(20);
    }
  });

  it('classifies every boundary fractional set count cleanly across all 6 zones', () => {
    const chest = TARGET_BY_GROUP.Chest; // mev 8, targetMin 12, targetMax 18, mrv 22
    expect(classifyVolumeZone(0, chest)).toBe('untrained');
    expect(classifyVolumeZone(0.5, chest)).toBe('maintenance');
    expect(classifyVolumeZone(7.5, chest)).toBe('maintenance');
    expect(classifyVolumeZone(8, chest)).toBe('building');
    expect(classifyVolumeZone(11.5, chest)).toBe('building');
    expect(classifyVolumeZone(12, chest)).toBe('optimal');
    expect(classifyVolumeZone(18, chest)).toBe('optimal');
    expect(classifyVolumeZone(18.5, chest)).toBe('high');
    expect(classifyVolumeZone(22, chest)).toBe('high');
    expect(classifyVolumeZone(22.5, chest)).toBe('over-mrv');
  });

  it('maps indirect synergists accurately for compounds, isolations, leg press, and custom exercises', () => {
    // Compound presses credit triceps + shoulders; flyes do not
    expect(getIndirectMuscleGroups('Barbell Bench Press', 'Chest')).toEqual(['Triceps', 'Shoulders']);
    expect(getIndirectMuscleGroups('Incline Dumbbell Press', 'Chest')).toEqual(['Triceps', 'Shoulders']);
    expect(getIndirectMuscleGroups('Cable Fly', 'Chest')).toEqual([]);
    expect(getIndirectMuscleGroups('Machine Fly', 'Chest')).toEqual([]);

    // Rows credit biceps + rear delts + traps; pulldowns credit biceps; straight-arm pulldown does not
    expect(getIndirectMuscleGroups('Seated Cable Row', 'Back')).toEqual(['Biceps', 'Shoulders', 'Traps']);
    expect(getIndirectMuscleGroups('Wide-Grip Lat Pulldown', 'Back')).toEqual(['Biceps']);
    expect(getIndirectMuscleGroups('Straight-Arm Pulldown', 'Back')).toEqual([]);
    expect(getIndirectMuscleGroups('Deadlift', 'Back')).toEqual(['Hamstrings', 'Traps', 'Forearms']);

    // Leg press & squats do NOT credit hamstrings
    expect(getIndirectMuscleGroups('Leg Press', 'Quadriceps')).toEqual([]);
    expect(getIndirectMuscleGroups('Back Squat', 'Quadriceps')).toEqual([]);

    // Overhead presses credit triceps; lateral raises do not
    expect(getIndirectMuscleGroups('Shoulder Press Machine', 'Shoulders')).toEqual(['Triceps']);
    expect(getIndirectMuscleGroups('Lateral Raise Cable', 'Shoulders')).toEqual([]);

    // Custom exercise name inference works cleanly and never duplicates primary group
    expect(getIndirectMuscleGroups('Custom Pendulum Row', 'Back')).toEqual(['Biceps', 'Shoulders', 'Traps']);
    expect(getIndirectMuscleGroups('Custom Incline Press', 'Chest')).toEqual(['Triceps', 'Shoulders']);
    expect(getIndirectMuscleGroups('Custom Overhead Press', 'Shoulders')).toEqual(['Triceps']);
    expect(getIndirectMuscleGroups('Custom Hammer Rope Curl', 'Biceps')).toEqual(['Forearms']);
  });

  it('formats whole and fractional set counts and week ranges cleanly', () => {
    expect(formatSetCount(12)).toBe('12');
    expect(formatSetCount(10.5)).toBe('10.5');
    expect(formatSetCount(0)).toBe('0');

    expect(formatWeekRange(new Date('2026-12-14T00:00:00Z'), 2026)).toBe('Dec 14 – 20');
    expect(formatWeekRange(new Date('2026-11-30T00:00:00Z'), 2026)).toBe('Nov 30 – Dec 6');
    expect(formatWeekRange(new Date('2025-12-08T00:00:00Z'), 2026)).toBe('Dec 8 – 14, 2025');
    expect(formatWeekRange(new Date('2026-12-28T00:00:00Z'), 2026)).toBe('Dec 28, 2026 – Jan 3, 2027');
  });
});

describe('fractional weekly set aggregation & historical navigation', () => {
  it('credits 0.5x indirect sets without double-counting physical weekly totalSets', async () => {
    const benchId = await seedExercise('Barbell Bench Press', 'Chest');
    const rowId = await seedExercise('Seated Cable Row', 'Back');
    const curlId = await seedExercise('Barbell Curl', 'Biceps');
    const legPressId = await seedExercise('Leg Press', 'Quadriceps');
    const deadliftId = await seedExercise('Deadlift', 'Back');

    await seedWorkout('2026-12-15', '18:00', [
      { exerciseId: benchId, sets: Array.from({ length: 4 }, () => ({ weightKg: 80, reps: 8 })) },
      { exerciseId: rowId, sets: Array.from({ length: 6 }, () => ({ weightKg: 70, reps: 10 })) },
      { exerciseId: curlId, sets: Array.from({ length: 6 }, () => ({ weightKg: 35, reps: 10 })) },
      { exerciseId: legPressId, sets: Array.from({ length: 5 }, () => ({ weightKg: 160, reps: 10 })) },
      { exerciseId: deadliftId, sets: Array.from({ length: 3 }, () => ({ weightKg: 140, reps: 5 })) },
    ]);

    const dataset = await loadWeeklyGoalsDataset();
    const snapshot = buildWeekGoalsSnapshot(dataset, '2026-12-16', 0);

    // Physical total sets = 4 + 6 + 6 + 5 + 3 = 24 (never inflated by fractional overlap)
    expect(snapshot.totalSets).toBe(24);

    const biceps = snapshot.muscles.find(m => m.target.group === 'Biceps')!;
    expect(biceps.directSets).toBe(6);
    expect(biceps.indirectSets).toBe(3); // 6 rows * 0.5
    expect(biceps.sets).toBe(9);
    expect(biceps.zone).toBe('building');
    expect(biceps.directExercises).toEqual([
      { exerciseId: curlId, name: 'Barbell Curl', rawSets: 6, effectiveSets: 6, sessions: 1, kind: 'direct' },
    ]);
    expect(biceps.indirectExercises).toEqual([
      { exerciseId: rowId, name: 'Seated Cable Row', rawSets: 6, effectiveSets: 3, sessions: 1, kind: 'indirect' },
    ]);

    const triceps = snapshot.muscles.find(m => m.target.group === 'Triceps')!;
    expect(triceps.directSets).toBe(0);
    expect(triceps.indirectSets).toBe(2); // 4 bench * 0.5
    expect(triceps.sets).toBe(2);

    const shoulders = snapshot.muscles.find(m => m.target.group === 'Shoulders')!;
    expect(shoulders.indirectSets).toBe(5); // 4 bench * 0.5 + 6 row * 0.5

    const hamstrings = snapshot.muscles.find(m => m.target.group === 'Hamstrings')!;
    expect(hamstrings.directSets).toBe(0);
    expect(hamstrings.indirectSets).toBe(1.5); // 3 deadlift * 0.5 (leg press adds 0!)
    expect(hamstrings.sets).toBe(1.5);
  });

  it('respects the 06:00 Sweden training-day boundary when assigning workouts to weeks', async () => {
    const flyId = await seedExercise('Cable Fly', 'Chest');

    // Monday 2026-12-14 at 03:30 Stockholm time is still Sunday 2026-12-13 (previous week!)
    await seedWorkout('2026-12-14', '03:30', [
      { exerciseId: flyId, sets: Array.from({ length: 4 }, () => ({ weightKg: 20, reps: 12 })) },
    ]);

    // Monday 2026-12-14 at 06:00 Stockholm time starts the new training week (Dec 14 – 20)
    await seedWorkout('2026-12-14', '06:00', [
      { exerciseId: flyId, sets: Array.from({ length: 6 }, () => ({ weightKg: 22.5, reps: 12 })) },
    ]);

    const dataset = await loadWeeklyGoalsDataset();
    const thisWeek = buildWeekGoalsSnapshot(dataset, '2026-12-16', 0);
    const lastWeek = buildWeekGoalsSnapshot(dataset, '2026-12-16', -1);

    expect(weekStartKey(thisWeek.weekStart)).toBe('2026-12-14');
    expect(thisWeek.heading).toBe('This Week');
    expect(thisWeek.muscles.find(m => m.target.group === 'Chest')?.sets).toBe(6);
    expect(thisWeek.muscles.find(m => m.target.group === 'Chest')?.previousWeekSets).toBe(4);
    expect(thisWeek.muscles.find(m => m.target.group === 'Chest')?.deltaFromPrevious).toBe(2);

    expect(weekStartKey(lastWeek.weekStart)).toBe('2026-12-07');
    expect(lastWeek.heading).toBe('Last Week');
    expect(lastWeek.muscles.find(m => m.target.group === 'Chest')?.sets).toBe(4);
  });

  it('excludes active workouts and zero-rep sets, preserves archived exercises, and tracks untracked primary groups separately', async () => {
    const benchId = await seedExercise('Barbell Bench Press', 'Chest');
    const flyId = await seedExercise('Old Pec Fly', 'Chest', { archived: true, hidden: true });
    const swingId = await seedExercise('Kettlebell Swing', 'Full body');

    await seedWorkout('2026-12-15', '18:00', [
      {
        exerciseId: benchId,
        sets: [
          { weightKg: 80, reps: 10 },
          { weightKg: 80, reps: 8 },
          { weightKg: 80, reps: 0 }, // placeholder — ignored
        ],
      },
      {
        exerciseId: flyId,
        sets: Array.from({ length: 10 }, () => ({ weightKg: 40, reps: 12 })),
      },
      {
        exerciseId: swingId,
        sets: Array.from({ length: 3 }, () => ({ weightKg: 24, reps: 15 })),
      },
    ]);

    await seedWorkout('2026-12-18', '17:30', [
      {
        exerciseId: benchId,
        sets: Array.from({ length: 4 }, () => ({ weightKg: 82.5, reps: 8 })),
      },
    ]);

    // Active (unfinished) workout must NOT be counted yet
    await seedWorkout('2026-12-19', '12:00', [
      {
        exerciseId: benchId,
        sets: Array.from({ length: 5 }, () => ({ weightKg: 85, reps: 6 })),
      },
    ], { active: true });

    const dataset = await loadWeeklyGoalsDataset();
    const snapshot = buildWeekGoalsSnapshot(dataset, '2026-12-19', 0);
    const chest = snapshot.muscles.find(m => m.target.group === 'Chest')!;

    expect(snapshot.workoutCount).toBe(2);
    expect(chest.sets).toBe(16); // 2 + 10 + 4
    expect(chest.zone).toBe('optimal');
    expect(chest.setsToOptimal).toBe(0);
    expect(chest.directExercises).toEqual([
      { exerciseId: flyId, name: 'Old Pec Fly', rawSets: 10, effectiveSets: 10, sessions: 1, kind: 'direct' },
      { exerciseId: benchId, name: 'Barbell Bench Press', rawSets: 6, effectiveSets: 6, sessions: 2, kind: 'direct' },
    ]);

    // Kettlebell Swing sits in otherLogged AND still gives 0.5x indirect to Hamstrings & Back
    expect(snapshot.otherLogged.sets).toBe(3);
    expect(snapshot.totalSets).toBe(19);
    expect(snapshot.muscles.find(m => m.target.group === 'Hamstrings')?.indirectSets).toBe(1.5);
  });

  it('builds aligned 8-week trend and per-muscle history windows across swiped offsets', async () => {
    const squatId = await seedExercise('Back Squat', 'Quadriceps');
    const rowId = await seedExercise('Seated Cable Row', 'Back');

    // Current week (Dec 14) -> 12 squat + 4 row
    await seedWorkout('2026-12-15', '18:00', [
      { exerciseId: squatId, sets: Array.from({ length: 12 }, () => ({ weightKg: 100, reps: 5 })) },
      { exerciseId: rowId, sets: Array.from({ length: 4 }, () => ({ weightKg: 70, reps: 10 })) },
    ]);
    // 2 weeks ago (Nov 30) -> 8 squat
    await seedWorkout('2026-12-01', '18:00', [
      { exerciseId: squatId, sets: Array.from({ length: 8 }, () => ({ weightKg: 95, reps: 5 })) },
    ]);
    // 10 weeks ago (Oct 5) -> 15 squat
    await seedWorkout('2026-10-06', '18:00', [
      { exerciseId: squatId, sets: Array.from({ length: 15 }, () => ({ weightKg: 90, reps: 5 })) },
    ]);

    const dataset = await loadWeeklyGoalsDataset();
    expect(dataset.earliestWeekStart).toEqual(getWeekStartDate(new Date('2026-10-06T00:00:00Z')));

    // Window ending at 0 spans [-7..0]
    const currentTrend = buildWeekTrendWindow(dataset, '2026-12-16', 0, 8);
    expect(currentTrend).toHaveLength(8);
    expect(currentTrend[0].weekOffset).toBe(-7);
    expect(currentTrend[7].weekOffset).toBe(0);
    expect(currentTrend[7].totalSets).toBe(16);
    expect(currentTrend[7].optimalMuscleCount).toBe(1);

    // Per-muscle Biceps history includes 0.5x indirect sets from rows
    const bicepsSeries = buildMuscleHistorySeries(dataset, '2026-12-16', 'Biceps', 0, 8);
    expect(bicepsSeries[7]).toMatchObject({ weekOffset: 0, shortLabel: 'Now', sets: 2, directSets: 0, indirectSets: 2 });

    // Swiped window ending at -8 spans [-15..-8], including week -10
    const olderTrend = buildWeekTrendWindow(dataset, '2026-12-16', -8, 8);
    expect(olderTrend.find(p => p.weekOffset === -10)?.totalSets).toBe(15);
    const olderQuadSeries = buildMuscleHistorySeries(dataset, '2026-12-16', 'Quadriceps', -8, 8);
    expect(olderQuadSeries.find(p => p.weekOffset === -10)?.sets).toBe(15);
  });

  it('computes natural swipe deltas and pans week windows consistently', () => {
    // Below threshold -> 0
    expect(computeSwipeWeekDelta(20, 320, 'columns')).toBe(0);
    expect(computeSwipeWeekDelta(-20, 320, 'single')).toBe(0);

    // Swiping right (dx > 0) pulls earlier weeks from the left (negative delta)
    expect(computeSwipeWeekDelta(50, 320, 'single')).toBe(-1);
    expect(computeSwipeWeekDelta(-50, 320, 'single')).toBe(1);
    expect(computeSwipeWeekDelta(40, 320, 'columns', 8)).toBe(-1);
    expect(computeSwipeWeekDelta(120, 320, 'columns', 8)).toBe(-3);
    expect(computeSwipeWeekDelta(-120, 320, 'columns', 8)).toBe(3);

    // Panning right from Now immediately reveals older weeks and updates selection
    expect(panWeekWindow(0, 0, -2, 8)).toEqual({ weekOffset: -2, windowEndOffset: -2 });
    // Panning left back toward Now clamps cleanly at 0
    expect(panWeekWindow(-2, -2, 5, 8)).toEqual({ weekOffset: 0, windowEndOffset: 0 });
    // Panning left while window is at 0 still advances selected week toward Now
    expect(panWeekWindow(-4, 0, 2, 8)).toEqual({ weekOffset: -2, windowEndOffset: 0 });

    // ensureWeekInWindow keeps visible selections stationary and shifts only when stepping outside
    expect(ensureWeekInWindow(-3, 0, 8)).toBe(0);
    expect(ensureWeekInWindow(-8, 0, 8)).toBe(-1);
    expect(ensureWeekInWindow(-1, -4, 8)).toBe(-1);
  });
});
