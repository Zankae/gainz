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
  formatWeekRange,
  getWeekStartDate,
  loadWeeklyGoalsDataset,
  MUSCLE_VOLUME_TARGETS,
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

describe('research-backed volume targets & zone classification', () => {
  it('defines ordered evidence-based landmarks for every anatomical muscle group', () => {
    const anatomicalGroups = GROUPS.filter(group => group !== 'Full body');
    expect(MUSCLE_VOLUME_TARGETS.map(t => t.group).sort()).toEqual([...anatomicalGroups].sort());

    for (const target of MUSCLE_VOLUME_TARGETS) {
      expect(target.mev).toBeGreaterThan(0);
      expect(target.targetMin).toBeGreaterThan(target.mev);
      expect(target.targetMax).toBeGreaterThan(target.targetMin);
      expect(target.mrv).toBeGreaterThanOrEqual(target.targetMax);
      expect(target.rationale.trim().length).toBeGreaterThan(20);
    }
  });

  it('classifies every boundary set count cleanly across all 6 zones', () => {
    const chest = TARGET_BY_GROUP.Chest; // mev 8, targetMin 12, targetMax 18, mrv 22
    expect(classifyVolumeZone(0, chest)).toBe('untrained');
    expect(classifyVolumeZone(1, chest)).toBe('maintenance');
    expect(classifyVolumeZone(7, chest)).toBe('maintenance');
    expect(classifyVolumeZone(8, chest)).toBe('building');
    expect(classifyVolumeZone(11, chest)).toBe('building');
    expect(classifyVolumeZone(12, chest)).toBe('optimal');
    expect(classifyVolumeZone(18, chest)).toBe('optimal');
    expect(classifyVolumeZone(19, chest)).toBe('high');
    expect(classifyVolumeZone(22, chest)).toBe('high');
    expect(classifyVolumeZone(23, chest)).toBe('over-mrv');
  });

  it('formats Monday-Sunday week ranges cleanly within month, across months, and across years', () => {
    expect(formatWeekRange(new Date('2026-12-14T00:00:00Z'), 2026)).toBe('Dec 14 – 20');
    expect(formatWeekRange(new Date('2026-11-30T00:00:00Z'), 2026)).toBe('Nov 30 – Dec 6');
    expect(formatWeekRange(new Date('2025-12-08T00:00:00Z'), 2026)).toBe('Dec 8 – 14, 2025');
    expect(formatWeekRange(new Date('2026-12-28T00:00:00Z'), 2026)).toBe('Dec 28, 2026 – Jan 3, 2027');
  });
});

describe('weekly goals calculation and historical navigation', () => {
  it('respects the 06:00 Sweden training-day boundary when assigning workouts to weeks', async () => {
    const benchId = await seedExercise('Barbell Bench Press', 'Chest');

    // Monday 2026-12-14 at 03:30 Stockholm time is still Sunday 2026-12-13 (previous week!)
    await seedWorkout('2026-12-14', '03:30', [
      { exerciseId: benchId, sets: Array.from({ length: 4 }, () => ({ weightKg: 80, reps: 8 })) },
    ]);

    // Monday 2026-12-14 at 06:00 Stockholm time starts the new training week (Dec 14 – 20)
    await seedWorkout('2026-12-14', '06:00', [
      { exerciseId: benchId, sets: Array.from({ length: 6 }, () => ({ weightKg: 82.5, reps: 8 })) },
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

  it('excludes active workouts and zero-rep sets, preserves archived exercises, and tracks full body separately', async () => {
    const benchId = await seedExercise('Barbell Bench Press', 'Chest');
    const flyId = await seedExercise('Old Pec Fly', 'Chest', { archived: true, hidden: true });
    const swingId = await seedExercise('Kettlebell Swing', 'Full body');

    // Finished workout with valid + placeholder sets, archived exercise, and full-body sets
    await seedWorkout('2026-12-15', '18:00', [
      {
        exerciseId: benchId,
        sets: [
          { weightKg: 80, reps: 10 },
          { weightKg: 80, reps: 8 },
          { weightKg: 80, reps: 0 }, // placeholder — must be ignored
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

    // Second finished workout in same week repeating Bench Press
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
    expect(chest.exercises).toEqual([
      { exerciseId: flyId, name: 'Old Pec Fly', sets: 10, sessions: 1 },
      { exerciseId: benchId, name: 'Barbell Bench Press', sets: 6, sessions: 2 },
    ]);

    expect(snapshot.fullBody.sets).toBe(3);
    expect(snapshot.trackedSets).toBe(16);
    expect(snapshot.totalSets).toBe(19);
    expect(snapshot.optimalMuscleCount).toBe(1);
    expect(snapshot.trainedMuscleCount).toBe(1);
  });

  it('builds rolling 8-week trend windows and per-muscle history across older weeks', async () => {
    const squatId = await seedExercise('Back Squat', 'Quadriceps');

    // Current week (Dec 14) -> 12 sets (optimal)
    await seedWorkout('2026-12-15', '18:00', [
      { exerciseId: squatId, sets: Array.from({ length: 12 }, () => ({ weightKg: 100, reps: 5 })) },
    ]);
    // 2 weeks ago (Nov 30) -> 8 sets
    await seedWorkout('2026-12-01', '18:00', [
      { exerciseId: squatId, sets: Array.from({ length: 8 }, () => ({ weightKg: 95, reps: 5 })) },
    ]);
    // 10 weeks ago (Oct 5) -> 15 sets
    await seedWorkout('2026-10-06', '18:00', [
      { exerciseId: squatId, sets: Array.from({ length: 15 }, () => ({ weightKg: 90, reps: 5 })) },
    ]);

    const dataset = await loadWeeklyGoalsDataset();
    expect(dataset.earliestWeekStart).toEqual(getWeekStartDate(new Date('2026-10-06T00:00:00Z')));

    // Recent window stays anchored at offset 0 while viewing recent week (-2)
    const recentTrend = buildWeekTrendWindow(dataset, '2026-12-16', -2, 8);
    expect(recentTrend).toHaveLength(8);
    expect(recentTrend[0].weekOffset).toBe(-7);
    expect(recentTrend[7].weekOffset).toBe(0);
    expect(recentTrend[7].totalSets).toBe(12);
    expect(recentTrend[7].optimalMuscleCount).toBe(1);
    expect(recentTrend[5].totalSets).toBe(8);

    // Viewing 10 weeks back slides the 8-week trend window into history
    const olderTrend = buildWeekTrendWindow(dataset, '2026-12-16', -10, 8);
    expect(olderTrend).toHaveLength(8);
    const week10Back = olderTrend.find(p => p.weekOffset === -10);
    expect(week10Back?.totalSets).toBe(15);
    expect(week10Back?.optimalMuscleCount).toBe(1);

    // Per-muscle 8-week history ends at the selected week
    const quadSeries = buildMuscleHistorySeries(dataset, '2026-12-16', 'Quadriceps', 0, 8);
    expect(quadSeries).toHaveLength(8);
    expect(quadSeries[7]).toMatchObject({ weekOffset: 0, shortLabel: 'Now', sets: 12 });
    expect(quadSeries[5]).toMatchObject({ weekOffset: -2, sets: 8 });

    const oldSnapshot = buildWeekGoalsSnapshot(dataset, '2026-12-16', -10);
    expect(oldSnapshot.heading).toBe('Week 41, 2026');
    expect(oldSnapshot.muscles.find(m => m.target.group === 'Quadriceps')?.sets).toBe(15);
  });
});
