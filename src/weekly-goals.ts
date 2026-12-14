import { isoWeek } from './gainz-candles';
import { db, type Exercise, type MuscleGroup } from './gainz-db';
import { calendarDateKey, getTrainingDate } from './training-day';

export type TrackedMuscleGroup = Exclude<MuscleGroup, 'Full body'>;

export type MuscleCategory = 'Upper Body' | 'Arms' | 'Lower Body' | 'Core';

export type VolumeZone =
  | 'untrained'
  | 'maintenance'
  | 'building'
  | 'optimal'
  | 'high'
  | 'over-mrv';

export interface MuscleVolumeTarget {
  group: TrackedMuscleGroup;
  category: MuscleCategory;
  /** Minimum Effective Volume: weekly direct sets where measurable hypertrophy starts. */
  mev: number;
  /** Lower bound of Maximum Adaptive Volume (optimal hypertrophy target). */
  targetMin: number;
  /** Upper bound of Maximum Adaptive Volume (optimal range before diminishing returns). */
  targetMax: number;
  /** Maximum Recoverable Volume: typical upper ceiling before fatigue outpaces recovery. */
  mrv: number;
  /** Concise evidence-based note explaining this muscle group's target range. */
  rationale: string;
}

/**
 * Evidence-based weekly direct working-set targets per muscle group.
 *
 * Synthesized from:
 * - Schoenfeld, Ogborn & Krieger (2017): graded dose-response with >=10 weekly sets
 *   outperforming lower volumes for muscle hypertrophy.
 * - Baz-Valle et al. (2022): 12-20 weekly sets as optimal standard range in trained lifters,
 *   with diminishing returns above 20 sets for quads and biceps.
 * - Pelland et al. (2025/2026, 67 studies, 2,058 participants): non-linear dose-response
 *   showing diminishing returns and stronger model fit when accounting for fractional (0.5x)
 *   indirect sets from compound lifts.
 * - Israetel / Renaissance Periodization (2023-2024 updated volume landmarks): MEV / MAV / MRV
 *   per muscle group calibrated for direct working sets (0-4 RIR).
 */
export const MUSCLE_VOLUME_TARGETS: readonly MuscleVolumeTarget[] = [
  {
    group: 'Chest',
    category: 'Upper Body',
    mev: 8,
    targetMin: 12,
    targetMax: 18,
    mrv: 22,
    rationale: 'Strong dose-response at 12–18 direct sets/wk across presses and flyes; pressing also adds indirect triceps and front delt volume.',
  },
  {
    group: 'Back',
    category: 'Upper Body',
    mev: 10,
    targetMin: 14,
    targetMax: 20,
    mrv: 25,
    rationale: 'Large multi-angle musculature (lats, rhomboids, mid-back, erectors) handles and responds well to 14–20 sets/wk of vertical and horizontal pulls.',
  },
  {
    group: 'Shoulders',
    category: 'Upper Body',
    mev: 8,
    targetMin: 12,
    targetMax: 18,
    mrv: 22,
    rationale: 'Covers overhead pressing plus side and rear delt isolation. Front delts get indirect pressing work, so prioritize lateral and rear delt volume.',
  },
  {
    group: 'Traps',
    category: 'Upper Body',
    mev: 4,
    targetMin: 6,
    targetMax: 12,
    mrv: 18,
    rationale: 'Heavily stimulated indirectly by deadlifts, rows, and lateral raises; 6–12 direct sets/wk is usually optimal without excess fatigue.',
  },
  {
    group: 'Biceps',
    category: 'Arms',
    mev: 6,
    targetMin: 10,
    targetMax: 16,
    mrv: 22,
    rationale: 'Recover quickly and receive ~0.5 fractional sets per row or pulldown (Pelland et al.); 10–16 direct curl sets/wk hits the hypertrophy sweet spot.',
  },
  {
    group: 'Triceps',
    category: 'Arms',
    mev: 6,
    targetMin: 10,
    targetMax: 14,
    mrv: 18,
    rationale: 'Presses contribute indirect volume, but Baz-Valle (2022) showed direct isolation (especially overhead) drives extra growth at 10–14 direct sets/wk.',
  },
  {
    group: 'Forearms',
    category: 'Arms',
    mev: 4,
    targetMin: 6,
    targetMax: 12,
    mrv: 18,
    rationale: 'Get heavy isometric work during deadlifts, rows, and curls; 6–12 direct flexion/extension sets/wk builds dedicated forearm mass.',
  },
  {
    group: 'Quadriceps',
    category: 'Lower Body',
    mev: 8,
    targetMin: 12,
    targetMax: 18,
    mrv: 20,
    rationale: 'Meta-analyses (Baz-Valle 2022; Pelland 2025) point to 12–18 hard sets/wk, with steep diminishing returns and systemic fatigue past ~20 sets.',
  },
  {
    group: 'Hamstrings',
    category: 'Lower Body',
    mev: 6,
    targetMin: 10,
    targetMax: 16,
    mrv: 20,
    rationale: 'High eccentric demand from hinges and leg curls slows recovery; 10–16 direct sets/wk maximizes hypertrophy while staying recoverable.',
  },
  {
    group: 'Glutes',
    category: 'Lower Body',
    mev: 4,
    targetMin: 8,
    targetMax: 16,
    mrv: 20,
    rationale: 'Receive substantial indirect stimulus from squats, lunges, leg press, and deadlifts; 8–16 direct glute sets/wk accelerates targeted growth.',
  },
  {
    group: 'Calves',
    category: 'Lower Body',
    mev: 6,
    targetMin: 10,
    targetMax: 16,
    mrv: 20,
    rationale: 'Fatigue-resistant with little indirect stimulus from squats or hinges; respond best to 10–16 full-ROM direct sets/wk split across 2+ days.',
  },
  {
    group: 'Abdominals',
    category: 'Core',
    mev: 4,
    targetMin: 8,
    targetMax: 16,
    mrv: 20,
    rationale: 'Compound bracing maintains baseline strength, while 8–16 direct loaded flexion and rotation sets/wk drive measurable hypertrophy.',
  },
];

export const MUSCLE_CATEGORIES: readonly MuscleCategory[] = [
  'Upper Body',
  'Arms',
  'Lower Body',
  'Core',
];

export const TARGET_BY_GROUP: Record<TrackedMuscleGroup, MuscleVolumeTarget> = Object.fromEntries(
  MUSCLE_VOLUME_TARGETS.map(target => [target.group, target]),
) as Record<TrackedMuscleGroup, MuscleVolumeTarget>;

export interface ResearchReference {
  authors: string;
  year: string;
  takeaway: string;
}

export const RESEARCH_REFERENCES: readonly ResearchReference[] = [
  {
    authors: 'Schoenfeld, Ogborn & Krieger',
    year: '2017',
    takeaway: 'Meta-analysis of 15 studies showing a graded dose-response where 10+ weekly sets per muscle significantly outperformed lower volumes.',
  },
  {
    authors: 'Baz-Valle et al.',
    year: '2022',
    takeaway: 'Systematic review in trained lifters concluding 12–20 weekly sets is the optimal hypertrophy standard, with little extra gain past 20 sets for quads and biceps.',
  },
  {
    authors: 'Pelland, Remmert, Robinson et al.',
    year: '2025',
    takeaway: 'Meta-regression of 67 studies (2,058 participants) confirming non-linear diminishing returns as volume rises, and showing indirect synergist sets count roughly half (~0.5×).',
  },
  {
    authors: 'RP Volume Landmarks (Israetel)',
    year: '2024',
    takeaway: 'Maps each muscle from MEV (minimum growth) through MAV (optimal target zone) to MRV (recovery ceiling) based on muscle size, fatigue, and compound overlap.',
  },
];

export interface LoggedSetForGoals {
  workoutId: number;
  workoutStartedAt: number;
  exerciseId: number;
  exerciseName: string;
  group: MuscleGroup;
}

export interface ExerciseSetBreakdown {
  exerciseId: number;
  name: string;
  sets: number;
  sessions: number;
}

export interface MuscleWeekProgress {
  target: MuscleVolumeTarget;
  sets: number;
  previousWeekSets: number;
  deltaFromPrevious: number;
  zone: VolumeZone;
  exercises: ExerciseSetBreakdown[];
  /** Sets remaining to reach targetMin (0 if already >= targetMin). */
  setsToOptimal: number;
}

export interface FullBodyWeekSummary {
  sets: number;
  exercises: ExerciseSetBreakdown[];
}

export interface WeekGoalsSnapshot {
  /** UTC Date at Monday 00:00:00Z of the selected training week. */
  weekStart: Date;
  /** ISO-8601 week key, e.g. "2026-W51". */
  weekKey: string;
  /** Offset in weeks relative to current week (0 = current, -1 = last week, ...). */
  weekOffset: number;
  heading: string;
  dateRange: string;
  totalSets: number;
  trackedSets: number;
  workoutCount: number;
  trainedMuscleCount: number;
  optimalMuscleCount: number;
  buildingMuscleCount: number;
  highOrOverCount: number;
  muscles: MuscleWeekProgress[];
  fullBody: FullBodyWeekSummary;
}

export interface WeekTrendPoint {
  weekStart: Date;
  weekKey: string;
  weekOffset: number;
  shortLabel: string;
  dateRange: string;
  totalSets: number;
  workoutCount: number;
  optimalMuscleCount: number;
}

export interface WeeklyGoalsDataset {
  /** Logged completed sets (`reps > 0`, finished workouts only), keyed by ISO weekKey. */
  setsByWeek: Map<string, LoggedSetForGoals[]>;
  /** Finished workout counts per ISO weekKey (including any workout with completed sets). */
  workoutsByWeek: Map<string, Set<number>>;
  /** Earliest training-week Monday that has at least one finished workout, if any. */
  earliestWeekStart: Date | null;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Parse a YYYY-MM-DD training day key into a UTC midnight Date. */
export function parseTrainingDayKey(dayKey: string): Date {
  return new Date(`${dayKey}T00:00:00Z`);
}

/** Monday 00:00:00Z of the ISO training week containing `date`. */
export function getWeekStartDate(date: Date): Date {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const daysSinceMonday = (start.getUTCDay() + 6) % 7;
  start.setUTCDate(start.getUTCDate() - daysSinceMonday);
  return start;
}

/** Shift a week start Monday by `deltaWeeks` (negative goes back in time). */
export function shiftWeekStart(weekStart: Date, deltaWeeks: number): Date {
  const shifted = new Date(weekStart.getTime());
  shifted.setUTCDate(shifted.getUTCDate() + deltaWeeks * 7);
  return shifted;
}

/** ISO-8601 week key matching `gainz-candles.ts`, e.g. "2026-W51". */
export function getWeekKeyFromDate(date: Date): string {
  const [year, week] = isoWeek(date);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** Whole-week difference `(targetWeekStart - baseWeekStart) / 7 days`. */
export function diffWeeks(targetWeekStart: Date, baseWeekStart: Date): number {
  return Math.round((targetWeekStart.getTime() - baseWeekStart.getTime()) / (7 * 86_400_000));
}

/** Format Monday–Sunday range concisely, e.g. "Dec 14 – 20" or "Dec 28, 2026 – Jan 3, 2027". */
export function formatWeekRange(weekStart: Date, referenceYear?: number): string {
  const end = new Date(weekStart.getTime());
  end.setUTCDate(end.getUTCDate() + 6);

  const startMonth = MONTHS_SHORT[weekStart.getUTCMonth()];
  const endMonth = MONTHS_SHORT[end.getUTCMonth()];
  const startDay = weekStart.getUTCDate();
  const endDay = end.getUTCDate();
  const startYear = weekStart.getUTCFullYear();
  const endYear = end.getUTCFullYear();

  if (startYear !== endYear) {
    return `${startMonth} ${startDay}, ${startYear} – ${endMonth} ${endDay}, ${endYear}`;
  }
  const showYear = referenceYear !== undefined && endYear !== referenceYear;
  const yearSuffix = showYear ? `, ${endYear}` : '';
  if (weekStart.getUTCMonth() === end.getUTCMonth()) {
    return `${startMonth} ${startDay} – ${endDay}${yearSuffix}`;
  }
  return `${startMonth} ${startDay} – ${endMonth} ${endDay}${yearSuffix}`;
}

/** Human-friendly heading for the selected week. */
export function formatWeekHeading(weekStart: Date, currentWeekStart: Date): string {
  const offset = diffWeeks(weekStart, currentWeekStart);
  if (offset === 0) return 'This Week';
  if (offset === -1) return 'Last Week';
  const [year, week] = isoWeek(weekStart);
  return `Week ${week}, ${year}`;
}

/** Classify a weekly direct set count against a muscle group's evidence-based landmarks. */
export function classifyVolumeZone(sets: number, target: Pick<MuscleVolumeTarget, 'mev' | 'targetMin' | 'targetMax' | 'mrv'>): VolumeZone {
  if (sets <= 0) return 'untrained';
  if (sets < target.mev) return 'maintenance';
  if (sets < target.targetMin) return 'building';
  if (sets <= target.targetMax) return 'optimal';
  if (sets <= target.mrv) return 'high';
  return 'over-mrv';
}

export function volumeZoneLabel(zone: VolumeZone): string {
  switch (zone) {
    case 'untrained': return '0 sets';
    case 'maintenance': return 'Below MEV';
    case 'building': return 'Building';
    case 'optimal': return 'Optimal';
    case 'high': return 'High vol';
    case 'over-mrv': return 'Over MRV';
  }
}

/** Build an indexed weekly dataset from finished workouts and completed sets. */
export function buildWeeklyGoalsDataset(
  rows: ReadonlyArray<LoggedSetForGoals>,
): WeeklyGoalsDataset {
  const setsByWeek = new Map<string, LoggedSetForGoals[]>();
  const workoutsByWeek = new Map<string, Set<number>>();
  let earliestWeekStart: Date | null = null;

  for (const row of rows) {
    const trainingDate = getTrainingDate(row.workoutStartedAt);
    const weekStart = getWeekStartDate(trainingDate);
    const weekKey = getWeekKeyFromDate(weekStart);

    const bucket = setsByWeek.get(weekKey);
    if (bucket) bucket.push(row);
    else setsByWeek.set(weekKey, [row]);

    let workouts = workoutsByWeek.get(weekKey);
    if (!workouts) {
      workouts = new Set<number>();
      workoutsByWeek.set(weekKey, workouts);
    }
    workouts.add(row.workoutId);

    if (earliestWeekStart === null || weekStart.getTime() < earliestWeekStart.getTime()) {
      earliestWeekStart = weekStart;
    }
  }

  return { setsByWeek, workoutsByWeek, earliestWeekStart };
}

/** Load all completed sets from finished workouts (including archived/hidden exercises for history accuracy). */
export async function loadWeeklyGoalsDataset(): Promise<WeeklyGoalsDataset> {
  return db.transaction('r', db.sets, db.workouts, db.exercises, async () => {
    const [allSets, finishedWorkouts, allExercises] = await Promise.all([
      db.sets.toArray(),
      db.workouts.where('endedAt').above(0).toArray(),
      db.exercises.toArray(),
    ]);

    const workoutStartedById = new Map<number, number>();
    for (const workout of finishedWorkouts) {
      if (workout.id !== undefined) {
        workoutStartedById.set(workout.id, workout.startedAt);
      }
    }

    const exerciseById = new Map<number, Exercise>();
    for (const exercise of allExercises) {
      if (exercise.id !== undefined) {
        exerciseById.set(exercise.id, exercise);
      }
    }

    const rows: LoggedSetForGoals[] = [];
    for (const set of allSets) {
      if (set.reps <= 0) continue;
      const workoutStartedAt = workoutStartedById.get(set.workoutId);
      if (workoutStartedAt === undefined) continue;
      const exercise = exerciseById.get(set.exerciseId);
      if (!exercise) continue;
      rows.push({
        workoutId: set.workoutId,
        workoutStartedAt,
        exerciseId: set.exerciseId,
        exerciseName: exercise.name,
        group: exercise.group,
      });
    }

    return buildWeeklyGoalsDataset(rows);
  });
}

function summarizeGroupSets(rows: ReadonlyArray<LoggedSetForGoals>): {
  sets: number;
  exercises: ExerciseSetBreakdown[];
} {
  const byExercise = new Map<number, { name: string; sets: number; workouts: Set<number> }>();
  for (const row of rows) {
    let entry = byExercise.get(row.exerciseId);
    if (!entry) {
      entry = { name: row.exerciseName, sets: 0, workouts: new Set() };
      byExercise.set(row.exerciseId, entry);
    }
    entry.sets += 1;
    entry.workouts.add(row.workoutId);
  }
  const exercises: ExerciseSetBreakdown[] = [...byExercise.entries()]
    .map(([exerciseId, info]) => ({
      exerciseId,
      name: info.name,
      sets: info.sets,
      sessions: info.workouts.size,
    }))
    .sort((a, b) => b.sets - a.sets || a.name.localeCompare(b.name));

  return { sets: rows.length, exercises };
}

function groupRowsByMuscle(rows: ReadonlyArray<LoggedSetForGoals>): Map<MuscleGroup, LoggedSetForGoals[]> {
  const byGroup = new Map<MuscleGroup, LoggedSetForGoals[]>();
  for (const row of rows) {
    const list = byGroup.get(row.group);
    if (list) list.push(row);
    else byGroup.set(row.group, [row]);
  }
  return byGroup;
}

/** Build the complete goals breakdown for a single week offset (`0` = current week, `-1` = last week, ...). */
export function buildWeekGoalsSnapshot(
  dataset: WeeklyGoalsDataset,
  todayKey: string,
  weekOffset: number,
): WeekGoalsSnapshot {
  const safeOffset = Math.min(0, Math.trunc(weekOffset));
  const currentDate = parseTrainingDayKey(todayKey);
  const currentWeekStart = getWeekStartDate(currentDate);
  const weekStart = shiftWeekStart(currentWeekStart, safeOffset);
  const prevWeekStart = shiftWeekStart(weekStart, -1);

  const weekKey = getWeekKeyFromDate(weekStart);
  const prevWeekKey = getWeekKeyFromDate(prevWeekStart);

  const weekRows = dataset.setsByWeek.get(weekKey) ?? [];
  const prevWeekRows = dataset.setsByWeek.get(prevWeekKey) ?? [];
  const grouped = groupRowsByMuscle(weekRows);
  const prevGrouped = groupRowsByMuscle(prevWeekRows);

  let trackedSets = 0;
  let trainedMuscleCount = 0;
  let optimalMuscleCount = 0;
  let buildingMuscleCount = 0;
  let highOrOverCount = 0;

  const muscles: MuscleWeekProgress[] = MUSCLE_VOLUME_TARGETS.map(target => {
    const summary = summarizeGroupSets(grouped.get(target.group) ?? []);
    const previousWeekSets = prevGrouped.get(target.group)?.length ?? 0;
    const zone = classifyVolumeZone(summary.sets, target);

    trackedSets += summary.sets;
    if (summary.sets > 0) trainedMuscleCount += 1;
    if (zone === 'optimal') optimalMuscleCount += 1;
    else if (zone === 'building' || zone === 'maintenance') buildingMuscleCount += 1;
    else if (zone === 'high' || zone === 'over-mrv') highOrOverCount += 1;

    return {
      target,
      sets: summary.sets,
      previousWeekSets,
      deltaFromPrevious: summary.sets - previousWeekSets,
      zone,
      exercises: summary.exercises,
      setsToOptimal: Math.max(0, target.targetMin - summary.sets),
    };
  });

  const fullBody = summarizeGroupSets(grouped.get('Full body') ?? []);

  return {
    weekStart,
    weekKey,
    weekOffset: safeOffset,
    heading: formatWeekHeading(weekStart, currentWeekStart),
    dateRange: formatWeekRange(weekStart, currentWeekStart.getUTCFullYear()),
    totalSets: weekRows.length,
    trackedSets,
    workoutCount: dataset.workoutsByWeek.get(weekKey)?.size ?? 0,
    trainedMuscleCount,
    optimalMuscleCount,
    buildingMuscleCount,
    highOrOverCount,
    muscles,
    fullBody,
  };
}

/**
 * Build a rolling window of `count` weeks for the timeline bar chart.
 * Stays anchored to the latest `count` weeks while `selectedOffset` is inside that window,
 * then smoothly slides backward when browsing further into history.
 */
export function buildWeekTrendWindow(
  dataset: WeeklyGoalsDataset,
  todayKey: string,
  selectedOffset: number,
  count = 8,
): WeekTrendPoint[] {
  const safeOffset = Math.min(0, Math.trunc(selectedOffset));
  const currentDate = parseTrainingDayKey(todayKey);
  const currentWeekStart = getWeekStartDate(currentDate);

  // Anchor the right edge to 0 while viewing the most recent `count` weeks;
  // otherwise keep the selected week near the center-right of the window.
  const endOffset = safeOffset > -(count)
    ? 0
    : Math.min(0, safeOffset + Math.floor(count / 2));
  const startOffset = endOffset - (count - 1);

  const points: WeekTrendPoint[] = [];
  for (let offset = startOffset; offset <= endOffset; offset++) {
    const weekStart = shiftWeekStart(currentWeekStart, offset);
    const weekKey = getWeekKeyFromDate(weekStart);
    const rows = dataset.setsByWeek.get(weekKey) ?? [];
    const grouped = groupRowsByMuscle(rows);
    let optimalMuscleCount = 0;
    for (const target of MUSCLE_VOLUME_TARGETS) {
      const sets = grouped.get(target.group)?.length ?? 0;
      if (classifyVolumeZone(sets, target) === 'optimal') {
        optimalMuscleCount += 1;
      }
    }
    const [, weekNumber] = isoWeek(weekStart);
    points.push({
      weekStart,
      weekKey,
      weekOffset: offset,
      shortLabel: offset === 0 ? 'Now' : `W${weekNumber}`,
      dateRange: formatWeekRange(weekStart, currentWeekStart.getUTCFullYear()),
      totalSets: rows.length,
      workoutCount: dataset.workoutsByWeek.get(weekKey)?.size ?? 0,
      optimalMuscleCount,
    });
  }
  return points;
}

/** Build an 8-week per-muscle history series ending at the selected week (for expanded drill-down). */
export function buildMuscleHistorySeries(
  dataset: WeeklyGoalsDataset,
  todayKey: string,
  group: TrackedMuscleGroup,
  selectedOffset: number,
  count = 8,
): Array<{ weekOffset: number; shortLabel: string; sets: number }> {
  const safeOffset = Math.min(0, Math.trunc(selectedOffset));
  const currentDate = parseTrainingDayKey(todayKey);
  const currentWeekStart = getWeekStartDate(currentDate);
  const result: Array<{ weekOffset: number; shortLabel: string; sets: number }> = [];

  for (let i = count - 1; i >= 0; i--) {
    const offset = safeOffset - i;
    const weekStart = shiftWeekStart(currentWeekStart, offset);
    const weekKey = getWeekKeyFromDate(weekStart);
    const rows = dataset.setsByWeek.get(weekKey) ?? [];
    let sets = 0;
    for (const row of rows) {
      if (row.group === group) sets += 1;
    }
    const [, weekNumber] = isoWeek(weekStart);
    result.push({
      weekOffset: offset,
      shortLabel: offset === 0 ? 'Now' : `W${weekNumber}`,
      sets,
    });
  }
  return result;
}

/** Format a YYYY-MM-DD key from a week start date for diagnostic / test convenience. */
export function weekStartKey(weekStart: Date): string {
  return calendarDateKey(weekStart);
}
