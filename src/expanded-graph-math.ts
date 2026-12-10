import {
  niceStep,
  type Candle,
  type CandleMetric,
  type Period,
  type Session,
  type WorkoutNoteEntry,
} from './gainz-candles';
import {
  normalizeWorkoutNote,
  type BodyweightEntry,
  type ChartSetRow,
  type Exercise,
  type Workout,
} from './gainz-db';
import type { VolumePeriod } from './gainz-volume';
import { calendarDateKey, formatWorkoutTime, getTrainingDate, getTrainingDayKey } from './training-day';

export type ExpandedGraphRequest =
  | {
      kind: 'strength';
      exercise: Exercise;
      initialPeriod: Period;
      initialMetric: CandleMetric;
      sessions: Session[];
    }
  | {
      kind: 'volume';
      scope: 'all' | number;
      title: string;
      subtitle?: string;
      initialPeriod: Period;
      rows: ChartSetRow[];
    }
  | {
      kind: 'bodyweight';
      entries: BodyweightEntry[];
    }
  | {
      kind: 'monthly-workouts';
      todayKey: string;
      workouts: Workout[];
    };

export interface Viewport {
  /** Left edge of the visible window in fractional item-slot coordinates [0, count]. */
  start: number;
  /** Number of item slots spanning the visible plot width. */
  span: number;
}

export interface ChartDetailStat {
  label: string;
  value: string | number;
  color?: string;
}

export interface ChartDetailNote {
  label?: string;
  text: string;
}

export interface ChartDetailData {
  title: string;
  subtitle?: string;
  stats: ChartDetailStat[];
  notes?: ChartDetailNote[];
}

export interface TimelineTickLabel {
  primary: string;
  secondary?: string;
}

export interface MonthlyDayDatum {
  key: string;
  day: number;
  date: Date;
  count: number;
  isToday: boolean;
  totalMinutes: number;
  startTimes: string[];
  notes?: WorkoutNoteEntry[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

const volumeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });

/* ---------- viewport zoom / pan math ---------- */

export const DEFAULT_MIN_SPAN = 3;
export const DEFAULT_MAX_INITIAL_SPAN = 90;

export function getMinSpan(count: number, minSpan = DEFAULT_MIN_SPAN): number {
  if (count <= 1) return 1;
  return Math.min(count, Math.max(1, minSpan));
}

export function clampViewport(vp: Viewport, count: number, minSpan = DEFAULT_MIN_SPAN): Viewport {
  if (count <= 0) return { start: 0, span: 1 };
  const loSpan = getMinSpan(count, minSpan);
  const span = Math.min(count, Math.max(loSpan, Number.isFinite(vp.span) ? vp.span : count));
  const maxStart = Math.max(0, count - span);
  const start = Math.min(maxStart, Math.max(0, Number.isFinite(vp.start) ? vp.start : maxStart));
  return { start, span };
}

export function initialViewport(count: number, maxInitialSpan = DEFAULT_MAX_INITIAL_SPAN): Viewport {
  if (count <= 0) return { start: 0, span: 1 };
  const span = Math.min(count, Math.max(1, maxInitialSpan));
  return { start: Math.max(0, count - span), span };
}

/**
 * Zoom around a horizontal anchor position `anchorRatio` in [0, 1] across the plot.
 * `scaleFactor > 1` zooms IN (smaller span); `scaleFactor < 1` zooms OUT (larger span).
 */
export function zoomViewportAt(
  vp: Viewport,
  count: number,
  scaleFactor: number,
  anchorRatio: number,
  minSpan = DEFAULT_MIN_SPAN,
): Viewport {
  if (count <= 0 || !Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    return clampViewport(vp, count, minSpan);
  }
  const current = clampViewport(vp, count, minSpan);
  const ratio = Math.min(1, Math.max(0, anchorRatio));
  const anchorIndex = current.start + ratio * current.span;
  const nextSpan = Math.min(count, Math.max(getMinSpan(count, minSpan), current.span / scaleFactor));
  const nextStart = anchorIndex - ratio * nextSpan;
  return clampViewport({ start: nextStart, span: nextSpan }, count, minSpan);
}

/**
 * Pan along the timeline by `deltaRatio` of the current visible plot width.
 * Positive `deltaRatio` moves the window forward in time (dragging finger to the left).
 */
export function panViewport(
  vp: Viewport,
  count: number,
  deltaRatio: number,
  minSpan = DEFAULT_MIN_SPAN,
): Viewport {
  const current = clampViewport(vp, count, minSpan);
  if (!Number.isFinite(deltaRatio)) return current;
  return clampViewport(
    { start: current.start + deltaRatio * current.span, span: current.span },
    count,
    minSpan,
  );
}

export function visibleIndexRange(vp: Viewport, count: number): { first: number; last: number } {
  if (count <= 0) return { first: 0, last: -1 };
  const first = Math.max(0, Math.floor(vp.start));
  const last = Math.min(count - 1, Math.ceil(vp.start + vp.span) - 1);
  return { first, last: Math.max(first, last) };
}

export function indexFromLocalX(
  localX: number,
  plotLeft: number,
  plotWidth: number,
  vp: Viewport,
  count: number,
): number | null {
  if (count <= 0 || plotWidth <= 0) return null;
  if (localX < plotLeft || localX > plotLeft + plotWidth) return null;
  const fractional = vp.start + ((localX - plotLeft) / plotWidth) * vp.span;
  const idx = Math.floor(fractional);
  if (idx < 0 || idx >= count) return null;
  return idx;
}

/**
 * Convert viewport client coordinates into local element coordinates, handling both
 * native landscape and the 90deg clockwise CSS-rotated fallback container.
 */
export function clientToLocal(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; right: number; bottom: number },
  rotated90Cw: boolean,
): { x: number; y: number } {
  if (!rotated90Cw) {
    return { x: clientX - rect.left, y: clientY - rect.top };
  }
  return {
    x: clientY - rect.top,
    y: rect.right - clientX,
  };
}

/* ---------- exact ISO week & detailed date formatting ---------- */

/** Exact UTC Monday..Sunday date range for an ISO-8601 week (`isoYear`, `isoWeekNum`). */
export function isoWeekDateRange(isoYear: number, isoWeekNum: number): { start: Date; end: Date } {
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Dow = jan4.getUTCDay() || 7; // Mon=1..Sun=7
  const week1MondayMs = Date.UTC(isoYear, 0, 4 - (jan4Dow - 1));
  const startMs = week1MondayMs + (isoWeekNum - 1) * 86_400_000 * 7;
  return {
    start: new Date(startMs),
    end: new Date(startMs + 6 * 86_400_000),
  };
}

export function formatUtcDayMonth(d: Date): string {
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export function formatUtcDateRange(start: Date, end: Date): string {
  if (start.getUTCFullYear() !== end.getUTCFullYear()) {
    return `${formatUtcDayMonth(start)} ${start.getUTCFullYear()} – ${formatUtcDayMonth(end)} ${end.getUTCFullYear()}`;
  }
  if (start.getUTCMonth() === end.getUTCMonth()) {
    return `${start.getUTCDate()}–${end.getUTCDate()} ${MONTHS[start.getUTCMonth()]} ${start.getUTCFullYear()}`;
  }
  return `${formatUtcDayMonth(start)} – ${formatUtcDayMonth(end)} ${end.getUTCFullYear()}`;
}

export function parsePeriodKeyYear(key: string, period: Period): number | null {
  if (period === 'Week') {
    const match = /^(\d{4})-W(\d{2})$/.exec(key);
    if (!match) return null;
    return isoWeekDateRange(Number(match[1]), Number(match[2])).start.getUTCFullYear();
  }
  const year = Number(key.slice(0, 4));
  return Number.isFinite(year) ? year : null;
}

export function formatPeriodSubtitle(key: string, period: Period): string | undefined {
  if (period === 'Day') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!match) return undefined;
    const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return DAYS_LONG[d.getUTCDay()];
  }
  if (period === 'Week') {
    const match = /^(\d{4})-W(\d{2})$/.exec(key);
    if (!match) return undefined;
    const { start, end } = isoWeekDateRange(Number(match[1]), Number(match[2]));
    return formatUtcDateRange(start, end);
  }
  return undefined;
}

export function formatPeriodPointLabel(key: string, label: string, period: Period): string {
  const subtitle = formatPeriodSubtitle(key, period);
  return subtitle ? `${label} (${subtitle})` : label;
}

export function formatBodyweightPointLabel(entry: BodyweightEntry): string {
  const d = new Date(entry.at);
  const dateLabel = `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  const weekday = DAYS_LONG[d.getDay()];
  return `${dateLabel} (${weekday}) · ${entry.kg.toFixed(2)} kg`;
}

export function formatMonthlyDayPointLabel(day: MonthlyDayDatum): string {
  const dateLabel = `${day.day} ${MONTHS[day.date.getUTCMonth()]} ${day.date.getUTCFullYear()}`;
  const weekday = DAYS_LONG[day.date.getUTCDay()];
  return `${dateLabel} (${weekday}) · ${day.count} workout${day.count !== 1 ? 's' : ''}`;
}

export function formatPeriodAxisLabel(
  key: string,
  period: Period,
  slotPx: number,
  showYear: boolean,
): TimelineTickLabel {
  if (period === 'Day') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!match) return { primary: key };
    const year = Number(match[1]);
    const monthIdx = Number(match[2]) - 1;
    const day = Number(match[3]);
    const d = new Date(Date.UTC(year, monthIdx, day));
    const primary = slotPx >= 64
      ? `${DAYS_SHORT[d.getUTCDay()]} ${day} ${MONTHS[monthIdx]}`
      : `${day} ${MONTHS[monthIdx]}`;
    return { primary, secondary: showYear ? String(year) : undefined };
  }

  if (period === 'Week') {
    const match = /^(\d{4})-W(\d{2})$/.exec(key);
    if (!match) return { primary: key };
    const isoYear = Number(match[1]);
    const weekNum = Number(match[2]);
    const { start, end } = isoWeekDateRange(isoYear, weekNum);
    if (slotPx >= 86) {
      const spanText = start.getUTCMonth() === end.getUTCMonth()
        ? `${start.getUTCDate()}–${end.getUTCDate()} ${MONTHS[start.getUTCMonth()]}`
        : `${formatUtcDayMonth(start)}–${formatUtcDayMonth(end)}`;
      return {
        primary: `W${weekNum} · ${spanText}`,
        secondary: showYear ? String(isoYear) : undefined,
      };
    }
    return {
      primary: `W${weekNum} (${formatUtcDayMonth(start)})`,
      secondary: showYear ? String(isoYear) : undefined,
    };
  }

  if (period === 'Month') {
    const match = /^(\d{4})-(\d{2})$/.exec(key);
    if (!match) return { primary: key };
    const year = Number(match[1]);
    const monthIdx = Number(match[2]) - 1;
    return {
      primary: MONTHS[monthIdx] ?? key,
      secondary: showYear ? String(year) : undefined,
    };
  }

  return { primary: key };
}

export function formatBodyweightAxisLabel(
  at: number,
  slotPx: number,
  sameDayVisible: boolean,
  showYear: boolean,
): TimelineTickLabel {
  const d = new Date(at);
  const day = d.getDate();
  const month = MONTHS[d.getMonth()];
  const year = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');

  const primary = slotPx >= 72
    ? `${DAYS_SHORT[d.getDay()]} ${day} ${month}`
    : `${day} ${month}`;

  if (sameDayVisible) {
    return {
      primary,
      secondary: showYear ? `${hh}:${mm} · ${year}` : `${hh}:${mm}`,
    };
  }
  return {
    primary,
    secondary: showYear ? String(year) : undefined,
  };
}

export function formatMonthlyDayAxisLabel(
  day: MonthlyDayDatum,
  slotPx: number,
  showMonthYear: boolean,
): TimelineTickLabel {
  const wd = DAYS_SHORT[day.date.getUTCDay()];
  const month = MONTHS[day.date.getUTCMonth()];
  const year = day.date.getUTCFullYear();
  if (slotPx >= 56) {
    return {
      primary: `${wd} ${day.day} ${month}`,
      secondary: showMonthYear ? String(year) : undefined,
    };
  }
  return {
    primary: `${day.day} ${month}`,
    secondary: showMonthYear ? String(year) : wd,
  };
}

/**
 * Pick evenly-spaced, non-overlapping tick indices within `[firstIdx, lastIdx]`.
 * Aligning on multiples of `step` keeps ticks steady while panning smoothly.
 */
export function selectTimelineTicks(
  firstIdx: number,
  lastIdx: number,
  slotPx: number,
  minSpacingPx: number,
): number[] {
  if (lastIdx < firstIdx || slotPx <= 0) return [];
  const step = Math.max(1, Math.ceil(minSpacingPx / slotPx));
  const ticks: number[] = [];
  const alignedStart = Math.ceil(firstIdx / step) * step;
  for (let i = alignedStart; i <= lastIdx; i += step) {
    ticks.push(i);
  }
  if (ticks.length === 0) {
    ticks.push(firstIdx);
  }
  return ticks;
}

/* ---------- Y-axis scales ---------- */

export function zeroBasedScale(maxVal: number, height: number, targetLines = 4) {
  const safeMax = Number.isFinite(maxVal) && maxVal > 0 ? maxVal : 1;
  const step = niceStep(safeMax, targetLines);
  const hi = Math.max(step, Math.ceil(safeMax / step) * step);
  const lines: number[] = [];
  for (let v = 0; v <= hi + step * 1e-6; v += step) {
    lines.push(Math.round(v * 1000) / 1000);
  }
  return {
    hi,
    lines,
    y: (v: number) => height - (v / hi) * height,
  };
}

export function rangeScale(values: number[], height: number, minPad = 0.5, targetLines = 4) {
  if (values.length === 0) {
    return { lo: 0, hi: 1, lines: [0, 1], y: () => height };
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (hi === lo) {
    hi += minPad;
    lo -= minPad;
  } else {
    const pad = Math.max(minPad * 0.25, (hi - lo) * 0.12);
    hi += pad;
    lo -= pad;
  }
  const step = niceStep(hi - lo, targetLines);
  const lines: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) {
    lines.push(Math.round(v * 1000) / 1000);
  }
  return {
    lo,
    hi,
    lines,
    y: (v: number) => height - ((v - lo) / (hi - lo)) * height,
  };
}

/* ---------- detail panel stat builders ---------- */

function formatSigned(delta: number, decimals: number, unit: string): string {
  const sign = delta > 0 ? '+' : '';
  return `${sign}${delta.toFixed(decimals)}${unit ? ` ${unit}` : ''}`;
}

export function formatChartDetailNotes(
  notes: WorkoutNoteEntry[] | undefined,
  period: Period,
  totalWorkoutsInBucket = notes?.length ?? 0,
): ChartDetailNote[] | undefined {
  if (!notes || notes.length === 0) return undefined;
  const sorted = notes.slice().sort((a, b) => a.at - b.at);

  if (period === 'Day') {
    if (totalWorkoutsInBucket <= 1 && sorted.length === 1) {
      return [{ text: sorted[0].note }];
    }
    return sorted.map(entry => ({
      label: formatWorkoutTime(entry.at),
      text: entry.note,
    }));
  }

  const dayCounts = new Map<string, number>();
  for (const entry of sorted) {
    const dayKey = getTrainingDayKey(entry.at);
    dayCounts.set(dayKey, (dayCounts.get(dayKey) ?? 0) + 1);
  }

  return sorted.map(entry => {
    const d = getTrainingDate(entry.at);
    const dayKey = calendarDateKey(d);
    const dateLabel = `${DAYS_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
    const label = (dayCounts.get(dayKey) ?? 0) > 1
      ? `${dateLabel} · ${formatWorkoutTime(entry.at)}`
      : dateLabel;
    return { label, text: entry.note };
  });
}

export function buildCandleDetail(candle: Candle, metric: CandleMetric, period: Period): ChartDetailData {
  const decimals = metric === 'weight' ? 2 : 0;
  const unit = metric === 'weight' ? 'kg' : 'reps';
  const delta = candle.c - candle.o;
  const stats: ChartDetailStat[] = [
    { label: 'Open', value: `${candle.o.toFixed(decimals)} ${unit}` },
    { label: 'High', value: `${candle.h.toFixed(decimals)} ${unit}`, color: 'var(--gain)' },
    { label: 'Low', value: `${candle.l.toFixed(decimals)} ${unit}`, color: 'var(--loss)' },
    { label: 'Close', value: `${candle.c.toFixed(decimals)} ${unit}` },
    {
      label: 'Change',
      value: formatSigned(delta, decimals, unit),
      color: delta >= 0 ? 'var(--gain)' : 'var(--loss)',
    },
    {
      label: 'Top set',
      value: `${candle.topWeightKg.toFixed(2)} kg × ${candle.repsAtTopWeight}`,
    },
    { label: 'Volume', value: `${Math.round(candle.volumeKg).toLocaleString()} kg` },
    { label: 'Sets', value: candle.sets.toLocaleString() },
  ];
  if (period !== 'Day' || candle.sessions > 1) {
    stats.push({ label: 'Sessions', value: candle.sessions.toLocaleString() });
  }
  const notes = formatChartDetailNotes(candle.notes, period, candle.sessions);
  return {
    title: candle.full,
    subtitle: formatPeriodSubtitle(candle.key, period),
    stats,
    ...(notes ? { notes } : {}),
  };
}

export function buildVolumeDetail(
  item: VolumePeriod,
  prevItem: VolumePeriod | null,
  period: Period,
  showExerciseCount: boolean,
): ChartDetailData {
  const stats: ChartDetailStat[] = [
    { label: 'Total volume', value: `${volumeFormat.format(item.volumeKg)} kg`, color: 'var(--accent)' },
  ];
  if (prevItem) {
    const diff = item.volumeKg - prevItem.volumeKg;
    const pct = prevItem.volumeKg > 0 ? Math.round((diff / prevItem.volumeKg) * 100) : null;
    const sign = diff > 0 ? '+' : '';
    const diffText = `${sign}${volumeFormat.format(Math.round(diff * 100) / 100)} kg${pct !== null ? ` (${sign}${pct}%)` : ''}`;
    stats.push({
      label: 'vs Prev',
      value: diffText,
      color: diff >= 0 ? 'var(--gain)' : 'var(--loss)',
    });
  }
  stats.push(
    { label: 'Total reps', value: item.reps.toLocaleString() },
    { label: 'Sets', value: item.sets.toLocaleString() },
    { label: 'Workouts', value: item.workouts.toLocaleString() },
  );
  if (showExerciseCount) {
    stats.push({ label: 'Exercises', value: item.exercises.toLocaleString() });
  }
  if (item.sets > 0) {
    stats.push({ label: 'Avg / set', value: `${(item.volumeKg / item.sets).toFixed(1)} kg` });
  }
  const notes = formatChartDetailNotes(item.notes, period, item.workouts);
  return {
    title: item.label,
    subtitle: formatPeriodSubtitle(item.key, period),
    stats,
    ...(notes ? { notes } : {}),
  };
}

export function buildBodyweightDetail(sorted: BodyweightEntry[], index: number): ChartDetailData {
  const entry = sorted[index];
  const d = new Date(entry.at);
  const title = `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const subtitle = `${DAYS_LONG[d.getDay()]} · ${hh}:${mm}`;

  const stats: ChartDetailStat[] = [
    { label: 'Bodyweight', value: `${entry.kg.toFixed(2)} kg`, color: 'var(--accent)' },
  ];

  if (index > 0) {
    const prev = sorted[index - 1];
    const diff = entry.kg - prev.kg;
    stats.push({ label: 'vs Prev', value: formatSigned(diff, 2, 'kg') });
  }
  if (index > 0) {
    const first = sorted[0];
    const diffStart = entry.kg - first.kg;
    stats.push({ label: 'vs First', value: formatSigned(diffStart, 2, 'kg') });
  }

  let minKg = Infinity;
  let maxKg = -Infinity;
  for (const item of sorted) {
    if (item.kg < minKg) minKg = item.kg;
    if (item.kg > maxKg) maxKg = item.kg;
  }
  stats.push(
    { label: 'Lowest', value: `${minKg.toFixed(2)} kg` },
    { label: 'Highest', value: `${maxKg.toFixed(2)} kg` },
    { label: 'Entry', value: `#${index + 1} of ${sorted.length}` },
  );

  return { title, subtitle, stats };
}

export function buildMonthlyDaySeries(todayKey: string, workouts: Workout[]): MonthlyDayDatum[] {
  const today = new Date(`${todayKey}T00:00:00Z`);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const todayDay = today.getUTCDate();

  const byDay = new Map<number, Workout[]>();
  for (const w of workouts) {
    const d = getTrainingDate(w.startedAt);
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month) continue;
    const dayNum = d.getUTCDate();
    const list = byDay.get(dayNum) ?? [];
    list.push(w);
    byDay.set(dayNum, list);
  }

  const out: MonthlyDayDatum[] = [];
  for (let day = 1; day <= days; day++) {
    const date = new Date(Date.UTC(year, month, day));
    const list = (byDay.get(day) ?? []).sort((a, b) => a.startedAt - b.startedAt);
    const totalMinutes = list.reduce((sum, w) => {
      if (!w.endedAt || w.endedAt <= w.startedAt) return sum;
      return sum + Math.round((w.endedAt - w.startedAt) / 60000);
    }, 0);
    const notes: WorkoutNoteEntry[] = [];
    for (const w of list) {
      const normalized = normalizeWorkoutNote(w.note);
      if (normalized) notes.push({ at: w.startedAt, note: normalized });
    }
    out.push({
      key: calendarDateKey(date),
      day,
      date,
      count: list.length,
      isToday: day === todayDay,
      totalMinutes,
      startTimes: list.map(w => formatWorkoutTime(w.startedAt)),
      ...(notes.length > 0 ? { notes } : {}),
    });
  }
  return out;
}

export function buildMonthlyDayDetail(day: MonthlyDayDatum, monthTotalWorkouts: number): ChartDetailData {
  const title = `${day.day} ${MONTHS[day.date.getUTCMonth()]} ${day.date.getUTCFullYear()}`;
  const subtitle = DAYS_LONG[day.date.getUTCDay()];
  const stats: ChartDetailStat[] = [
    { label: 'Workouts', value: day.count, color: day.count > 0 ? 'var(--accent)' : undefined },
  ];
  if (day.count > 0 && day.totalMinutes > 0) {
    const h = Math.floor(day.totalMinutes / 60);
    const m = day.totalMinutes % 60;
    stats.push({ label: 'Duration', value: h > 0 ? `${h}h ${m}m` : `${m}m` });
  }
  if (day.startTimes.length > 0) {
    stats.push({ label: 'Started', value: day.startTimes.join(', ') });
  }
  stats.push({ label: 'Month total', value: monthTotalWorkouts });
  const notes = formatChartDetailNotes(day.notes, 'Day', day.count);
  return { title, subtitle, stats, ...(notes ? { notes } : {}) };
}
