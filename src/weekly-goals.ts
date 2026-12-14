import { isoWeek } from './gainz-candles';
import { db, type Exercise, type MuscleGroup } from './gainz-db';
import { calendarDateKey, getTrainingDate } from './training-day';

export type TrackedMuscleGroup = Exclude<MuscleGroup, 'Full body' | 'Glutes'>;

export type MuscleCategory = 'Upper Body' | 'Arms' | 'Lower Body' | 'Core';

export type VolumeZone =
  | 'untrained'
  | 'maintenance'
  | 'building'
  | 'optimal'
  | 'high'
  | 'over-mrv';

/** Research-backed multiplier for secondary synergist muscles (Pelland et al. 2025/2026). */
export const INDIRECT_SET_WEIGHT = 0.5;

export interface MuscleVolumeTarget {
  group: TrackedMuscleGroup;
  category: MuscleCategory;
  /** Minimum Effective Volume: weekly fractional sets where measurable hypertrophy starts. */
  mev: number;
  /** Lower bound of Maximum Adaptive Volume (optimal hypertrophy target). */
  targetMin: number;
  /** Upper bound of Maximum Adaptive Volume (optimal range before diminishing returns). */
  targetMax: number;
  /** Maximum Recoverable Volume: typical upper ceiling before fatigue outpaces recovery. */
  mrv: number;
  /** Concise evidence-based note explaining this muscle group's target range & indirect overlap. */
  rationale: string;
}

/**
 * Evidence-based weekly fractional working-set targets per muscle group.
 * Direct exercises count as 1.0 set; dynamic secondary synergists count as 0.5 sets.
 *
 * Synthesized from:
 * - Schoenfeld, Ogborn & Krieger (2017): graded dose-response with >=10 weekly sets
 *   outperforming lower volumes for muscle hypertrophy.
 * - Baz-Valle et al. (2022): 12-20 weekly sets as optimal standard range in trained lifters,
 *   with diminishing returns above 20 sets for quads and biceps.
 * - Pelland, Remmert, Robinson et al. (2025/2026, 67 studies, 2,058 participants): non-linear
 *   dose-response with diminishing returns; fractional counting (direct 1.0 + indirect 0.5)
 *   had the strongest statistical fit across hypertrophy studies.
 * - Israetel / Renaissance Periodization (2024 updated volume landmarks): MEV / MAV / MRV
 *   per muscle group calibrated for hard working sets (0-4 RIR).
 */
export const MUSCLE_VOLUME_TARGETS: readonly MuscleVolumeTarget[] = [
  {
    group: 'Chest',
    category: 'Upper Body',
    mev: 8,
    targetMin: 12,
    targetMax: 18,
    mrv: 22,
    rationale: 'Strong dose-response at 12–18 sets/wk across presses and flyes. Compound presses also count as 0.5× sets for triceps and shoulders; dips & close-grip bench add 0.5× back to chest.',
  },
  {
    group: 'Back',
    category: 'Upper Body',
    mev: 10,
    targetMin: 14,
    targetMax: 20,
    mrv: 25,
    rationale: 'Large multi-angle musculature (lats, rhomboids, mid-back, erectors) handles 14–20 sets/wk of vertical and horizontal pulls. Hip hinges (RDLs, good mornings) also add 0.5× sets.',
  },
  {
    group: 'Shoulders',
    category: 'Upper Body',
    mev: 8,
    targetMin: 12,
    targetMax: 20,
    mrv: 24,
    rationale: 'Combines direct overhead, lateral, and rear delt work with 0.5× indirect sets from chest presses (front delts) and rows (rear delts). Prioritize side and rear delts directly.',
  },
  {
    group: 'Traps',
    category: 'Upper Body',
    mev: 6,
    targetMin: 10,
    targetMax: 16,
    mrv: 20,
    rationale: 'Counts direct shrugs plus 0.5× indirect sets from rows, deadlifts, face pulls, and upright rows. Most lifters hit optimal range with minimal extra direct isolation.',
  },
  {
    group: 'Biceps',
    category: 'Arms',
    mev: 8,
    targetMin: 12,
    targetMax: 18,
    mrv: 22,
    rationale: 'Counts direct curls (1×) plus 0.5× indirect sets from rows, lat pulldowns, pull-ups, and chin-ups (Pelland et al. 2025). Total fractional volume peaks around 12–18 sets/wk.',
  },
  {
    group: 'Triceps',
    category: 'Arms',
    mev: 8,
    targetMin: 12,
    targetMax: 18,
    mrv: 22,
    rationale: 'Counts direct extensions/pushdowns (1×) plus 0.5× indirect sets from chest and overhead presses. Baz-Valle (2022) found direct isolation—especially overhead—still drives extra growth.',
  },
  {
    group: 'Forearms',
    category: 'Arms',
    mev: 4,
    targetMin: 8,
    targetMax: 14,
    mrv: 20,
    rationale: 'Counts direct wrist and reverse curls (1×) plus 0.5× indirect sets from hammer curls and heavy barbell deadlifts/RDLs.',
  },
  {
    group: 'Quadriceps',
    category: 'Lower Body',
    mev: 8,
    targetMin: 12,
    targetMax: 18,
    mrv: 20,
    rationale: 'Meta-analyses (Baz-Valle 2022; Pelland 2025) point to 12–18 hard sets/wk with steep systemic fatigue past ~20. Combining leg press/squats with leg extensions covers all four quad heads.',
  },
  {
    group: 'Hamstrings',
    category: 'Lower Body',
    mev: 6,
    targetMin: 10,
    targetMax: 16,
    mrv: 20,
    rationale: 'Counts direct leg curls and RDLs (1×) plus 0.5× from deadlifts and back extensions. Leg presses and squats count as 0× here because biarticular hamstrings barely change length or grow during them.',
  },
  {
    group: 'Calves',
    category: 'Lower Body',
    mev: 6,
    targetMin: 10,
    targetMax: 16,
    mrv: 20,
    rationale: 'Fatigue-resistant with minimal indirect hypertrophy from squats or leg presses; respond best to 10–16 direct full-ROM sets/wk split across 2+ sessions.',
  },
  {
    group: 'Abdominals',
    category: 'Core',
    mev: 4,
    targetMin: 8,
    targetMax: 16,
    mrv: 20,
    rationale: 'Compound bracing maintains baseline strength, while 8–16 direct loaded flexion and rotation sets/wk drive measurable abdominal hypertrophy.',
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
    authors: 'Pelland, Remmert, Robinson et al.',
    year: '2025',
    takeaway: 'Meta-regression of 67 studies (2,058 participants) proving fractional counting (1× direct + 0.5× indirect synergist sets) predicts hypertrophy best, with non-linear diminishing returns as volume rises.',
  },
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
    authors: 'Kubo et al. (2019) & Ribeiro et al. (2021)',
    year: '2019–21',
    takeaway: 'MRI and functional-stress studies showing squats and 45° leg presses grow quads and glutes well but produce negligible hamstring hypertrophy—so leg press counts 0× for hamstrings.',
  },
  {
    authors: 'RP Volume Landmarks (Israetel)',
    year: '2024',
    takeaway: 'Maps each muscle from MEV (minimum growth) through MAV (optimal target zone) to MRV (recovery ceiling) based on muscle size, recovery rate, and exercise demand.',
  },
];

/** Exact secondary synergist map (0.5× fractional sets) for seeded & starter-template exercises. */
const EXACT_INDIRECT_MAP: Readonly<Record<string, readonly TrackedMuscleGroup[]>> = {
  // Chest compounds -> Triceps + Shoulders (front delts)
  'barbell bench press': ['Triceps', 'Shoulders'],
  'incline barbell bench press': ['Triceps', 'Shoulders'],
  'decline barbell bench press': ['Triceps', 'Shoulders'],
  'dumbbell bench press': ['Triceps', 'Shoulders'],
  'incline dumbbell press': ['Triceps', 'Shoulders'],
  'chest press machine': ['Triceps', 'Shoulders'],
  'smith machine bench press': ['Triceps', 'Shoulders'],
  'push-up': ['Triceps', 'Shoulders'],
  'dip (chest)': ['Triceps', 'Shoulders'],
  // Chest isolations -> none
  'dumbbell fly': [],
  'incline dumbbell fly': [],
  'cable fly': [],
  'low-to-high cable fly': [],
  'pec deck': [],
  'machine fly': [],

  // Back horizontal rows -> Biceps + Shoulders (rear delts) + Traps
  'barbell row': ['Biceps', 'Shoulders', 'Traps'],
  'pendlay row': ['Biceps', 'Shoulders', 'Traps'],
  't-bar row': ['Biceps', 'Shoulders', 'Traps'],
  'dumbbell row': ['Biceps', 'Shoulders', 'Traps'],
  'chest-supported dumbbell row': ['Biceps', 'Shoulders', 'Traps'],
  'seated cable row': ['Biceps', 'Shoulders', 'Traps'],
  'machine row': ['Biceps', 'Shoulders', 'Traps'],
  // Back vertical pulls -> Biceps
  'lat pulldown': ['Biceps'],
  'wide-grip lat pulldown': ['Biceps'],
  'close-grip lat pulldown': ['Biceps'],
  'pull-up': ['Biceps'],
  'chin-up': ['Biceps'],
  // Back hinges / isolations
  'deadlift': ['Hamstrings', 'Traps', 'Forearms'],
  'back extension': ['Hamstrings'],
  'straight-arm pulldown': [],

  // Shoulders compounds
  'barbell overhead press': ['Triceps'],
  'seated barbell press': ['Triceps'],
  'push press': ['Triceps'],
  'dumbbell shoulder press': ['Triceps'],
  'arnold press': ['Triceps'],
  'shoulder press machine': ['Triceps'],
  'upright row': ['Traps', 'Biceps'],
  'face pull': ['Traps'],
  // Shoulders isolations
  'lateral raise': [],
  'cable lateral raise': [],
  'lateral raise cable': [],
  'rear delt fly': [],
  'reverse pec deck': [],
  'front raise': [],

  // Biceps
  'hammer curl': ['Forearms'],

  // Triceps compounds
  'close-grip bench press': ['Chest', 'Shoulders'],
  'dip (triceps)': ['Chest', 'Shoulders'],

  // Forearms compounds
  'reverse curl': ['Biceps'],
  "farmer's walk": ['Traps'],

  // Hamstrings hinges
  'romanian deadlift': ['Back', 'Forearms'],
  'stiff-leg deadlift': ['Back', 'Forearms'],
  'good morning': ['Back'],

  // Glutes compounds (if logged in history)
  'sumo deadlift': ['Quadriceps', 'Hamstrings', 'Back', 'Traps', 'Forearms'],

  // Full body compounds
  'clean and press': ['Quadriceps', 'Shoulders', 'Triceps'],
  'thruster': ['Quadriceps', 'Shoulders', 'Triceps'],
  'power clean': ['Quadriceps', 'Hamstrings', 'Traps'],
  'snatch': ['Quadriceps', 'Hamstrings', 'Traps'],
  'kettlebell swing': ['Hamstrings', 'Back'],
  'burpee': ['Chest', 'Quadriceps'],
};

/**
 * Determine secondary synergist muscles (0.5× fractional sets) for any seeded or custom exercise.
 * Always excludes the exercise's own primary group to prevent double-counting.
 */
export function getIndirectMuscleGroups(
  exerciseName: string,
  primaryGroup: MuscleGroup,
): TrackedMuscleGroup[] {
  const normalized = exerciseName.trim().toLocaleLowerCase('en');
  const exact = EXACT_INDIRECT_MAP[normalized];
  const candidates: readonly TrackedMuscleGroup[] = exact !== undefined
    ? exact
    : inferIndirectMuscleGroups(normalized, primaryGroup);

  return candidates.filter(group => group !== primaryGroup);
}

function inferIndirectMuscleGroups(
  name: string,
  primaryGroup: MuscleGroup,
): TrackedMuscleGroup[] {
  switch (primaryGroup) {
    case 'Chest':
      if (/\b(fly|flye|pec deck|crossover)\b/.test(name)) return [];
      if (/\b(press|push-?up|dip)\b/.test(name)) return ['Triceps', 'Shoulders'];
      return [];
    case 'Back':
      if (/\bstraight[- ]?arm\b/.test(name)) return [];
      if (/\bdeadlift\b/.test(name)) return ['Hamstrings', 'Traps', 'Forearms'];
      if (/\b(row|t-bar)\b/.test(name)) return ['Biceps', 'Shoulders', 'Traps'];
      if (/\b(pull-?down|pull-?up|chin-?up)\b/.test(name)) return ['Biceps'];
      if (/\bextension\b/.test(name)) return ['Hamstrings'];
      return [];
    case 'Shoulders':
      if (/\bface pull\b/.test(name)) return ['Traps'];
      if (/\bupright row\b/.test(name)) return ['Traps', 'Biceps'];
      if (/\bpress\b/.test(name)) return ['Triceps'];
      return [];
    case 'Biceps':
      if (/\bhammer\b/.test(name)) return ['Forearms'];
      return [];
    case 'Triceps':
      if (/\b(close[- ]?grip|bench|dip)\b/.test(name)) return ['Chest', 'Shoulders'];
      return [];
    case 'Forearms':
      if (/\breverse curl\b/.test(name)) return ['Biceps'];
      if (/\bfarmer\b/.test(name)) return ['Traps'];
      return [];
    case 'Hamstrings':
      if (/\b(deadlift|rdl)\b/.test(name)) return ['Back', 'Forearms'];
      if (/\bgood morning\b/.test(name)) return ['Back'];
      return [];
    case 'Glutes':
      if (/\bdeadlift\b/.test(name)) return ['Quadriceps', 'Hamstrings', 'Back', 'Traps', 'Forearms'];
      return [];
    case 'Full body':
      if (/\b(clean and press|thruster)\b/.test(name)) return ['Quadriceps', 'Shoulders', 'Triceps'];
      if (/\b(clean|snatch)\b/.test(name)) return ['Quadriceps', 'Hamstrings', 'Traps'];
      if (/\bswing\b/.test(name)) return ['Hamstrings', 'Back'];
      if (/\bburpee\b/.test(name)) return ['Chest', 'Quadriceps'];
      return [];
    default:
      return [];
  }
}

export function isTrackedMuscleGroup(group: MuscleGroup): group is TrackedMuscleGroup {
  return group !== 'Full body' && group !== 'Glutes';
}

/** Format fractional set counts cleanly (`12` -> "12", `10.5` -> "10.5"). */
export function formatSetCount(sets: number): string {
  const rounded = Math.round(sets * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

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
  /** Physical sets performed on this exercise. */
  rawSets: number;
  /** Effective sets contributed to this muscle group (`rawSets` if direct, `rawSets * 0.5` if indirect). */
  effectiveSets: number;
  sessions: number;
  kind: 'direct' | 'indirect';
}

export interface MuscleWeekProgress {
  target: MuscleVolumeTarget;
  /** Total effective fractional sets (`directSets + indirectSets`). */
  sets: number;
  directSets: number;
  indirectSets: number;
  previousWeekSets: number;
  deltaFromPrevious: number;
  zone: VolumeZone;
  directExercises: ExerciseSetBreakdown[];
  indirectExercises: ExerciseSetBreakdown[];
  /** Effective sets remaining to reach targetMin (0 if already >= targetMin). */
  setsToOptimal: number;
}

export interface UncategorizedWeekSummary {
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
  /** Physical completed working sets logged across all exercises this week (never double-counted). */
  totalSets: number;
  workoutCount: number;
  trainedMuscleCount: number;
  optimalMuscleCount: number;
  buildingMuscleCount: number;
  highOrOverCount: number;
  muscles: MuscleWeekProgress[];
  /** Logged sets whose primary group is untracked (Full body or Glutes). */
  otherLogged: UncategorizedWeekSummary;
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

export interface MuscleHistoryPoint {
  weekOffset: number;
  weekKey: string;
  shortLabel: string;
  dateRange: string;
  sets: number;
  directSets: number;
  indirectSets: number;
}

export interface WeeklyGoalsDataset {
  /** Logged completed sets (`reps > 0`, finished workouts only), keyed by ISO weekKey. */
  setsByWeek: Map<string, LoggedSetForGoals[]>;
  /** Finished workout IDs per ISO weekKey. */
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

/** Classify a weekly fractional set count against a muscle group's evidence-based landmarks. */
export function classifyVolumeZone(
  sets: number,
  target: Pick<MuscleVolumeTarget, 'mev' | 'targetMin' | 'targetMax' | 'mrv'>,
): VolumeZone {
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

/**
 * Compute how many weeks a horizontal swipe should shift (`negative` = older weeks, `positive` = more recent).
 * Natural scroll direction: swiping right (`dx > 0`) pulls older weeks from the left into view.
 */
export function computeSwipeWeekDelta(
  dx: number,
  containerWidth: number,
  mode: 'single' | 'columns',
  columnCount = 8,
  minSwipePx = 28,
): number {
  if (Math.abs(dx) < minSwipePx) return 0;
  const direction = dx > 0 ? -1 : 1;
  if (mode === 'single') return direction;
  const colWidth = Math.max(32, containerWidth / Math.max(1, columnCount));
  const steps = Math.max(1, Math.min(columnCount, Math.round(Math.abs(dx) / colWidth)));
  return direction * steps;
}

/**
 * Apply a horizontal pan delta to `(weekOffset, windowEndOffset)` while keeping both <= 0.
 * Shifting right (`delta < 0`) immediately reveals older weeks in the 8-week chart AND moves selection.
 * Shifting left (`delta > 0`) slides forward toward This Week (`0`).
 */
export function panWeekWindow(
  weekOffset: number,
  windowEndOffset: number,
  deltaWeeks: number,
  windowSize = 8,
): { weekOffset: number; windowEndOffset: number } {
  if (deltaWeeks === 0) return { weekOffset, windowEndOffset };
  const nextWindowEnd = Math.min(0, windowEndOffset + deltaWeeks);
  let nextWeekOffset = Math.min(0, weekOffset + deltaWeeks);
  const windowStart = nextWindowEnd - (windowSize - 1);
  if (nextWeekOffset < windowStart) nextWeekOffset = windowStart;
  if (nextWeekOffset > nextWindowEnd) nextWeekOffset = nextWindowEnd;
  return { weekOffset: nextWeekOffset, windowEndOffset: nextWindowEnd };
}

/** Keep `windowEndOffset` containing `targetWeekOffset` without jumping if already visible. */
export function ensureWeekInWindow(
  targetWeekOffset: number,
  windowEndOffset: number,
  windowSize = 8,
): number {
  const safeTarget = Math.min(0, Math.trunc(targetWeekOffset));
  let nextEnd = Math.min(0, Math.trunc(windowEndOffset));
  const start = nextEnd - (windowSize - 1);
  if (safeTarget < start) {
    nextEnd = Math.min(0, safeTarget + (windowSize - 1));
  } else if (safeTarget > nextEnd) {
    nextEnd = safeTarget;
  }
  return nextEnd;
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

interface GroupAccumulator {
  directRows: LoggedSetForGoals[];
  indirectRows: LoggedSetForGoals[];
}

function accumulateWeekByMuscle(rows: ReadonlyArray<LoggedSetForGoals>): {
  byMuscle: Map<TrackedMuscleGroup, GroupAccumulator>;
  otherRows: LoggedSetForGoals[];
} {
  const byMuscle = new Map<TrackedMuscleGroup, GroupAccumulator>();
  for (const target of MUSCLE_VOLUME_TARGETS) {
    byMuscle.set(target.group, { directRows: [], indirectRows: [] });
  }
  const otherRows: LoggedSetForGoals[] = [];

  for (const row of rows) {
    if (isTrackedMuscleGroup(row.group)) {
      byMuscle.get(row.group)!.directRows.push(row);
    } else {
      otherRows.push(row);
    }

    const secondaryGroups = getIndirectMuscleGroups(row.exerciseName, row.group);
    for (const secondary of secondaryGroups) {
      byMuscle.get(secondary)?.indirectRows.push(row);
    }
  }

  return { byMuscle, otherRows };
}

function summarizeExercises(
  rows: ReadonlyArray<LoggedSetForGoals>,
  kind: 'direct' | 'indirect',
): ExerciseSetBreakdown[] {
  const weight = kind === 'direct' ? 1 : INDIRECT_SET_WEIGHT;
  const byExercise = new Map<number, { name: string; rawSets: number; workouts: Set<number> }>();
  for (const row of rows) {
    let entry = byExercise.get(row.exerciseId);
    if (!entry) {
      entry = { name: row.exerciseName, rawSets: 0, workouts: new Set() };
      byExercise.set(row.exerciseId, entry);
    }
    entry.rawSets += 1;
    entry.workouts.add(row.workoutId);
  }
  return [...byExercise.entries()]
    .map(([exerciseId, info]) => ({
      exerciseId,
      name: info.name,
      rawSets: info.rawSets,
      effectiveSets: info.rawSets * weight,
      sessions: info.workouts.size,
      kind,
    }))
    .sort((a, b) => b.effectiveSets - a.effectiveSets || a.name.localeCompare(b.name));
}

function effectiveSetsFromAccumulator(acc: GroupAccumulator): {
  directSets: number;
  indirectSets: number;
  sets: number;
} {
  const directSets = acc.directRows.length;
  const indirectSets = acc.indirectRows.length * INDIRECT_SET_WEIGHT;
  return {
    directSets,
    indirectSets,
    sets: directSets + indirectSets,
  };
}

/** Build the complete fractional goals breakdown for a single week offset (`0` = current week, `-1` = last week, ...). */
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
  const { byMuscle, otherRows } = accumulateWeekByMuscle(weekRows);
  const { byMuscle: prevByMuscle } = accumulateWeekByMuscle(prevWeekRows);

  let trainedMuscleCount = 0;
  let optimalMuscleCount = 0;
  let buildingMuscleCount = 0;
  let highOrOverCount = 0;

  const muscles: MuscleWeekProgress[] = MUSCLE_VOLUME_TARGETS.map(target => {
    const acc = byMuscle.get(target.group)!;
    const prevAcc = prevByMuscle.get(target.group)!;
    const { directSets, indirectSets, sets } = effectiveSetsFromAccumulator(acc);
    const { sets: previousWeekSets } = effectiveSetsFromAccumulator(prevAcc);
    const zone = classifyVolumeZone(sets, target);

    if (sets > 0) trainedMuscleCount += 1;
    if (zone === 'optimal') optimalMuscleCount += 1;
    else if (zone === 'building' || zone === 'maintenance') buildingMuscleCount += 1;
    else if (zone === 'high' || zone === 'over-mrv') highOrOverCount += 1;

    return {
      target,
      sets,
      directSets,
      indirectSets,
      previousWeekSets,
      deltaFromPrevious: sets - previousWeekSets,
      zone,
      directExercises: summarizeExercises(acc.directRows, 'direct'),
      indirectExercises: summarizeExercises(acc.indirectRows, 'indirect'),
      setsToOptimal: Math.max(0, target.targetMin - sets),
    };
  });

  const otherLogged: UncategorizedWeekSummary = {
    sets: otherRows.length,
    exercises: summarizeExercises(otherRows, 'direct'),
  };

  return {
    weekStart,
    weekKey,
    weekOffset: safeOffset,
    heading: formatWeekHeading(weekStart, currentWeekStart),
    dateRange: formatWeekRange(weekStart, currentWeekStart.getUTCFullYear()),
    totalSets: weekRows.length,
    workoutCount: dataset.workoutsByWeek.get(weekKey)?.size ?? 0,
    trainedMuscleCount,
    optimalMuscleCount,
    buildingMuscleCount,
    highOrOverCount,
    muscles,
    otherLogged,
  };
}

/**
 * Build a `count`-week timeline window ending at `windowEndOffset` (`<= 0`).
 * Both the top summary bar chart and per-muscle sparklines share this exact window
 * so swiping left/right pans all week columns smoothly in sync.
 */
export function buildWeekTrendWindow(
  dataset: WeeklyGoalsDataset,
  todayKey: string,
  windowEndOffset: number,
  count = 8,
): WeekTrendPoint[] {
  const endOffset = Math.min(0, Math.trunc(windowEndOffset));
  const startOffset = endOffset - (count - 1);
  const currentDate = parseTrainingDayKey(todayKey);
  const currentWeekStart = getWeekStartDate(currentDate);

  const points: WeekTrendPoint[] = [];
  for (let offset = startOffset; offset <= endOffset; offset++) {
    const weekStart = shiftWeekStart(currentWeekStart, offset);
    const weekKey = getWeekKeyFromDate(weekStart);
    const rows = dataset.setsByWeek.get(weekKey) ?? [];
    const { byMuscle } = accumulateWeekByMuscle(rows);
    let optimalMuscleCount = 0;
    for (const target of MUSCLE_VOLUME_TARGETS) {
      const { sets } = effectiveSetsFromAccumulator(byMuscle.get(target.group)!);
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

/** Build a `count`-week per-muscle fractional history series ending at `windowEndOffset`. */
export function buildMuscleHistorySeries(
  dataset: WeeklyGoalsDataset,
  todayKey: string,
  group: TrackedMuscleGroup,
  windowEndOffset: number,
  count = 8,
): MuscleHistoryPoint[] {
  const endOffset = Math.min(0, Math.trunc(windowEndOffset));
  const startOffset = endOffset - (count - 1);
  const currentDate = parseTrainingDayKey(todayKey);
  const currentWeekStart = getWeekStartDate(currentDate);
  const result: MuscleHistoryPoint[] = [];

  for (let offset = startOffset; offset <= endOffset; offset++) {
    const weekStart = shiftWeekStart(currentWeekStart, offset);
    const weekKey = getWeekKeyFromDate(weekStart);
    const rows = dataset.setsByWeek.get(weekKey) ?? [];
    let directSets = 0;
    let indirectSets = 0;
    for (const row of rows) {
      if (row.group === group) {
        directSets += 1;
      } else if (getIndirectMuscleGroups(row.exerciseName, row.group).includes(group)) {
        indirectSets += INDIRECT_SET_WEIGHT;
      }
    }
    const [, weekNumber] = isoWeek(weekStart);
    result.push({
      weekOffset: offset,
      weekKey,
      shortLabel: offset === 0 ? 'Now' : `W${weekNumber}`,
      dateRange: formatWeekRange(weekStart, currentWeekStart.getUTCFullYear()),
      sets: directSets + indirectSets,
      directSets,
      indirectSets,
    });
  }
  return result;
}

/** Format a YYYY-MM-DD key from a week start date for diagnostic / test convenience. */
export function weekStartKey(weekStart: Date): string {
  return calendarDateKey(weekStart);
}
