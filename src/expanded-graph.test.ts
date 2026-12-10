import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildCandles, isoWeek, type Session } from './gainz-candles';
import { buildVolumePeriods } from './gainz-volume';
import ChartDetails from './components/ChartDetails';
import {
  buildBodyweightDetail,
  buildCandleDetail,
  buildMonthlyDayDetail,
  buildMonthlyDaySeries,
  buildVolumeDetail,
  clampViewport,
  clientToLocal,
  formatBodyweightAxisLabel,
  formatBodyweightPointLabel,
  formatChartDetailNotes,
  formatMonthlyDayAxisLabel,
  formatMonthlyDayPointLabel,
  formatPeriodAxisLabel,
  formatPeriodPointLabel,
  formatPeriodSubtitle,
  indexFromLocalX,
  initialViewport,
  isoWeekDateRange,
  panViewport,
  rangeScale,
  selectTimelineTicks,
  visibleIndexRange,
  zeroBasedScale,
  zoomViewportAt,
} from './expanded-graph-math';
import type { BodyweightEntry, ChartSetRow, Workout } from './gainz-db';
import { formatWorkoutTime } from './training-day';

describe('expanded graph viewport zoom and pan', () => {
  it('initializes to full range for small datasets and caps initial window for huge series', () => {
    expect(initialViewport(12)).toEqual({ start: 0, span: 12 });
    expect(initialViewport(140, 90)).toEqual({ start: 50, span: 90 });
    expect(initialViewport(0)).toEqual({ start: 0, span: 1 });
  });

  it('preserves the timeline index under the pinch/wheel anchor while zooming in and out', () => {
    const count = 40;
    const startVp = { start: 0, span: 40 };
    const anchorRatio = 0.25; // index 10
    const zoomedIn = zoomViewportAt(startVp, count, 2, anchorRatio);
    expect(zoomedIn.span).toBeCloseTo(20, 6);
    expect(zoomedIn.start + anchorRatio * zoomedIn.span).toBeCloseTo(10, 6);

    // Zooming back out by 0.5x restores the full range cleanly
    const zoomedOut = zoomViewportAt(zoomedIn, count, 0.5, anchorRatio);
    expect(zoomedOut.span).toBeCloseTo(40, 6);
    expect(zoomedOut.start).toBeCloseTo(0, 6);
  });

  it('clamps zoom span to minSpan and total count and clamps pan to timeline bounds', () => {
    const count = 20;
    const tooZoomed = zoomViewportAt({ start: 5, span: 10 }, count, 100, 0.5, 3);
    expect(tooZoomed.span).toBe(3);

    const pannedPastRight = panViewport({ start: 10, span: 8 }, count, 5);
    expect(pannedPastRight).toEqual({ start: 12, span: 8 });

    const pannedPastLeft = panViewport({ start: 2, span: 8 }, count, -5);
    expect(pannedPastLeft).toEqual({ start: 0, span: 8 });

    expect(clampViewport({ start: -4, span: 99 }, 5)).toEqual({ start: 0, span: 5 });
  });

  it('maps local X coordinates to exact slot indices and computes visible index ranges', () => {
    const vp = { start: 10, span: 5 };
    expect(visibleIndexRange(vp, 30)).toEqual({ first: 10, last: 14 });
    expect(visibleIndexRange({ start: 10.2, span: 5 }, 30)).toEqual({ first: 10, last: 15 });

    // plotLeft=50, plotWidth=500 => each slot is 100px
    expect(indexFromLocalX(49, 50, 500, vp, 30)).toBeNull();
    expect(indexFromLocalX(51, 50, 500, vp, 30)).toBe(10);
    expect(indexFromLocalX(299, 50, 500, vp, 30)).toBe(12);
    expect(indexFromLocalX(549, 50, 500, vp, 30)).toBe(14);
    expect(indexFromLocalX(551, 50, 500, vp, 30)).toBeNull();
  });
});

describe('clientToLocal coordinate mapping (native landscape & 90deg CSS fallback)', () => {
  const rect = { left: 20, top: 10, right: 410, bottom: 854 }; // width=390 (local height), height=844 (local width)

  it('subtracts rect origin when not CSS-rotated', () => {
    expect(clientToLocal(120, 60, rect, false)).toEqual({ x: 100, y: 50 });
  });

  it('maps all four corners accurately under 90deg clockwise rotation', () => {
    // Local top-left (0, 0) sits at viewport (rect.right, rect.top)
    expect(clientToLocal(rect.right, rect.top, rect, true)).toEqual({ x: 0, y: 0 });
    // Local top-right (844, 0) sits at viewport (rect.right, rect.bottom)
    expect(clientToLocal(rect.right, rect.bottom, rect, true)).toEqual({ x: 844, y: 0 });
    // Local bottom-left (0, 390) sits at viewport (rect.left, rect.top)
    expect(clientToLocal(rect.left, rect.top, rect, true)).toEqual({ x: 0, y: 390 });
    // Local bottom-right (844, 390) sits at viewport (rect.left, rect.bottom)
    expect(clientToLocal(rect.left, rect.bottom, rect, true)).toEqual({ x: 844, y: 390 });
  });
});

describe('ISO week date ranges and detailed timeline date formatting', () => {
  it('round-trips isoWeekDateRange with isoWeek across year boundaries and 53-week years', () => {
    const cases: [number, number, string, string][] = [
      [2026, 1, '2025-12-29', '2026-01-04'],
      [2026, 46, '2026-11-09', '2026-11-15'],
      [2026, 53, '2026-12-28', '2027-01-03'],
      [2028, 9, '2028-02-28', '2028-03-05'], // leap year week crossing Feb 29
    ];

    for (const [year, week, expectedStart, expectedEnd] of cases) {
      const { start, end } = isoWeekDateRange(year, week);
      expect(start.toISOString().slice(0, 10)).toBe(expectedStart);
      expect(end.toISOString().slice(0, 10)).toBe(expectedEnd);
      expect(start.getUTCDay()).toBe(1); // Monday
      expect(end.getUTCDay()).toBe(0); // Sunday
      expect(isoWeek(start)).toEqual([year, week]);
      expect(isoWeek(end)).toEqual([year, week]);
    }
  });

  it('produces progressively more detailed dates as zoom increases', () => {
    // Day labels include weekday when zoomed in wide
    expect(formatPeriodAxisLabel('2026-11-09', 'Day', 30, true)).toEqual({
      primary: '9 Nov',
      secondary: '2026',
    });
    expect(formatPeriodAxisLabel('2026-11-09', 'Day', 72, false)).toEqual({
      primary: 'Mon 9 Nov',
      secondary: undefined,
    });

    // Week labels include exact calendar dates
    expect(formatPeriodAxisLabel('2026-W46', 'Week', 40, true)).toEqual({
      primary: 'W46 (9 Nov)',
      secondary: '2026',
    });
    expect(formatPeriodAxisLabel('2026-W46', 'Week', 96, true)).toEqual({
      primary: 'W46 · 9–15 Nov',
      secondary: '2026',
    });

    // Month and Year labels
    expect(formatPeriodAxisLabel('2026-11', 'Month', 50, true)).toEqual({
      primary: 'Nov',
      secondary: '2026',
    });
    expect(formatPeriodAxisLabel('2026', 'Year', 50, false)).toEqual({
      primary: '2026',
    });

    // Detailed subtitles for details sidebar
    expect(formatPeriodSubtitle('2026-11-09', 'Day')).toBe('Monday');
    expect(formatPeriodSubtitle('2026-W46', 'Week')).toBe('9–15 Nov 2026');
    expect(formatPeriodSubtitle('2026-W53', 'Week')).toBe('28 Dec 2026 – 3 Jan 2027');
  });

  it('shows exact times on bodyweight axis when multiple same-day entries are visible', () => {
    const morning = new Date(2026, 10, 9, 8, 15).getTime();
    expect(formatBodyweightAxisLabel(morning, 40, false, true)).toEqual({
      primary: '9 Nov',
      secondary: '2026',
    });
    expect(formatBodyweightAxisLabel(morning, 80, true, false)).toEqual({
      primary: 'Mon 9 Nov',
      secondary: '08:15',
    });
    expect(formatBodyweightAxisLabel(morning, 40, true, true)).toEqual({
      primary: '9 Nov',
      secondary: '08:15 · 2026',
    });
  });

  it('selects non-overlapping timeline ticks and increases density when zoomed in', () => {
    const zoomedOut = selectTimelineTicks(0, 59, 10, 75); // step = 8
    expect(zoomedOut).toEqual([0, 8, 16, 24, 32, 40, 48, 56]);

    const zoomedIn = selectTimelineTicks(10, 15, 100, 75); // step = 1 => every day labeled!
    expect(zoomedIn).toEqual([10, 11, 12, 13, 14, 15]);

    // Never returns empty for a non-empty visible window
    expect(selectTimelineTicks(5, 5, 20, 80)).toEqual([5]);
  });
});

describe('scales and detail sidebar builders', () => {
  it('handles flat and zero datasets cleanly without NaN or division by zero', () => {
    const zScale = zeroBasedScale(0, 200);
    expect(zScale.lines[0]).toBe(0);
    expect(Number.isFinite(zScale.y(0))).toBe(true);

    const flatScale = rangeScale([75, 75, 75], 200);
    expect(flatScale.hi).toBeGreaterThan(75);
    expect(flatScale.lo).toBeLessThan(75);
    expect(flatScale.lines.length).toBeGreaterThan(0);
  });

  it('builds strength candle, volume, bodyweight, and monthly workout detail stats accurately', () => {
    const sessions: Session[] = [
      { at: Date.parse('2026-11-09T10:00:00+01:00'), topWeightKg: 80, repsAtTopWeight: 8, sets: 3, volumeKg: 1920 },
      { at: Date.parse('2026-11-12T10:00:00+01:00'), topWeightKg: 85, repsAtTopWeight: 6, sets: 4, volumeKg: 2040 },
    ];
    const [weekCandle] = buildCandles(sessions, 'Week', 'weight');
    const candleDetail = buildCandleDetail(weekCandle, 'weight', 'Week');
    expect(candleDetail.title).toBe('Week 46, 2026');
    expect(candleDetail.subtitle).toBe('9–15 Nov 2026');
    expect(candleDetail.stats.find(s => s.label === 'Open')?.value).toBe('80.00 kg');
    expect(candleDetail.stats.find(s => s.label === 'Close')?.value).toBe('85.00 kg');
    expect(candleDetail.stats.find(s => s.label === 'Change')?.value).toBe('+5.00 kg');
    expect(candleDetail.stats.find(s => s.label === 'Top set')?.value).toBe('85.00 kg × 6');
    expect(candleDetail.stats.find(s => s.label === 'Sessions')?.value).toBe('2');

    const rows: ChartSetRow[] = [
      { id: 1, workoutId: 1, workoutExerciseId: 1, exerciseId: 10, order: 0, weightKg: 80, reps: 10, performedAt: sessions[0].at, workoutStartedAt: sessions[0].at },
      { id: 2, workoutId: 2, workoutExerciseId: 2, exerciseId: 11, order: 0, weightKg: 100, reps: 10, performedAt: Date.parse('2026-11-16T10:00:00+01:00'), workoutStartedAt: Date.parse('2026-11-16T10:00:00+01:00') },
    ];
    const vol = buildVolumePeriods(rows, 'Week');
    const volDetail = buildVolumeDetail(vol[1], vol[0], 'Week', true);
    expect(volDetail.title).toBe('Week 47, 2026');
    expect(volDetail.stats.find(s => s.label === 'vs Prev')?.value).toContain('+200 kg (+25%)');
    expect(volDetail.stats.find(s => s.label === 'Exercises')?.value).toBe('1');

    const bwEntries: BodyweightEntry[] = [
      { id: 1, at: new Date(2026, 10, 1, 8, 0).getTime(), kg: 78.5 },
      { id: 2, at: new Date(2026, 10, 9, 8, 30).getTime(), kg: 79.25 },
    ];
    const bwDetail = buildBodyweightDetail(bwEntries, 1);
    expect(bwDetail.title).toBe('9 Nov 2026');
    expect(bwDetail.subtitle).toBe('Monday · 08:30');
    expect(bwDetail.stats.find(s => s.label === 'Bodyweight')?.value).toBe('79.25 kg');
    expect(bwDetail.stats.find(s => s.label === 'vs Prev')?.value).toBe('+0.75 kg');
    expect(bwDetail.stats.find(s => s.label === 'Entry')?.value).toBe('#2 of 2');

    const monthWorkouts: Workout[] = [
      {
        id: 1,
        startedAt: Date.parse('2026-12-03T18:00:00+01:00'),
        endedAt: Date.parse('2026-12-03T19:15:00+01:00'),
      },
    ];
    const monthSeries = buildMonthlyDaySeries('2026-12-03', monthWorkouts);
    expect(monthSeries).toHaveLength(31);
    const dec3 = monthSeries[2];
    expect(dec3.count).toBe(1);
    expect(dec3.isToday).toBe(true);
    expect(formatMonthlyDayAxisLabel(dec3, 60, true)).toEqual({ primary: 'Thu 3 Dec', secondary: '2026' });
    const dayDetail = buildMonthlyDayDetail(dec3, 1);
    expect(dayDetail.title).toBe('3 Dec 2026');
    expect(dayDetail.subtitle).toBe('Thursday');
    expect(dayDetail.stats.find(s => s.label === 'Duration')?.value).toBe('1h 15m');
    expect(dayDetail.notes).toBeUndefined();
  });

  it('includes formatted workout notes in strength, volume, and monthly workout detail views when present', () => {
    const mon = Date.parse('2026-11-09T10:00:00+01:00');
    const thuMorning = Date.parse('2026-11-12T08:30:00+01:00');
    const thuEvening = Date.parse('2026-11-12T18:15:00+01:00');

    // Day with single workout omits redundant timestamp label
    expect(formatChartDetailNotes([{ at: mon, note: 'Strong bench' }], 'Day', 1)).toEqual([
      { text: 'Strong bench' },
    ]);

    // Day with multiple workouts labels notes by start time
    expect(
      formatChartDetailNotes(
        [
          { at: thuEvening, note: 'Evening accessories' },
          { at: thuMorning, note: 'Morning squats' },
        ],
        'Day',
        2,
      ),
    ).toEqual([
      { label: formatWorkoutTime(thuMorning), text: 'Morning squats' },
      { label: formatWorkoutTime(thuEvening), text: 'Evening accessories' },
    ]);

    // Week candles label notes with weekday + date (and time when two notes share a day)
    const sessions: Session[] = [
      { at: mon, topWeightKg: 80, repsAtTopWeight: 8, sets: 3, volumeKg: 1920, note: 'Solid opener' },
      { at: thuMorning, topWeightKg: 85, repsAtTopWeight: 6, sets: 4, volumeKg: 2040, note: 'Morning PR' },
      { at: thuEvening, topWeightKg: 82.5, repsAtTopWeight: 8, sets: 3, volumeKg: 1980, note: 'Backoff volume' },
    ];
    const [weekCandle] = buildCandles(sessions, 'Week', 'weight');
    const weekCandleDetail = buildCandleDetail(weekCandle, 'weight', 'Week');
    expect(weekCandleDetail.notes).toEqual([
      { label: 'Mon 9 Nov', text: 'Solid opener' },
      { label: `Thu 12 Nov · ${formatWorkoutTime(thuMorning)}`, text: 'Morning PR' },
      { label: `Thu 12 Nov · ${formatWorkoutTime(thuEvening)}`, text: 'Backoff volume' },
    ]);

    // Volume details include workout notes for Day and Month periods
    const rows: ChartSetRow[] = [
      {
        id: 1, workoutId: 1, workoutExerciseId: 1, exerciseId: 10, order: 0,
        weightKg: 80, reps: 10, performedAt: mon, workoutStartedAt: mon,
        workoutNote: 'Felt dialed in',
      },
      {
        id: 2, workoutId: 1, workoutExerciseId: 1, exerciseId: 10, order: 1,
        weightKg: 80, reps: 8, performedAt: mon + 1000, workoutStartedAt: mon,
        workoutNote: 'Felt dialed in',
      },
    ];
    const [dayVol] = buildVolumePeriods(rows, 'Day');
    expect(buildVolumeDetail(dayVol, null, 'Day', false).notes).toEqual([
      { text: 'Felt dialed in' },
    ]);
    const [monthVol] = buildVolumePeriods(rows, 'Month');
    expect(buildVolumeDetail(monthVol, null, 'Month', true).notes).toEqual([
      { label: 'Mon 9 Nov', text: 'Felt dialed in' },
    ]);
    const [yearVol] = buildVolumePeriods(rows, 'Year');
    expect(buildVolumeDetail(yearVol, null, 'Year', true).notes).toEqual([
      { label: 'Mon 9 Nov', text: 'Felt dialed in' },
    ]);

    // Monthly workout chart details include single and multi-session workout notes
    const dec3Morning = Date.parse('2026-12-03T08:00:00+01:00');
    const monthWorkouts: Workout[] = [
      {
        id: 1,
        startedAt: dec3Morning,
        endedAt: Date.parse('2026-12-03T09:00:00+01:00'),
        note: 'Quick morning upper',
      },
      {
        id: 2,
        startedAt: Date.parse('2026-12-03T18:30:00+01:00'),
        endedAt: Date.parse('2026-12-03T19:30:00+01:00'),
      },
      {
        id: 3,
        startedAt: Date.parse('2026-12-05T14:00:00+01:00'),
        endedAt: Date.parse('2026-12-05T15:10:00+01:00'),
        note: 'Great leg pump',
      },
    ];
    const series = buildMonthlyDaySeries('2026-12-05', monthWorkouts);
    expect(buildMonthlyDayDetail(series[2], 3).notes).toEqual([
      { label: formatWorkoutTime(dec3Morning), text: 'Quick morning upper' },
    ]);
    expect(buildMonthlyDayDetail(series[4], 3).notes).toEqual([
      { text: 'Great leg pump' },
    ]);
    expect(buildMonthlyDayDetail(series[0], 3).notes).toBeUndefined();
  });

  it('includes weekdays in point labels and renders subtitles in ChartDetails', () => {
    expect(formatPeriodSubtitle('2026-12-05', 'Day')).toBe('Saturday');
    expect(formatPeriodSubtitle('2026-12-08', 'Day')).toBe('Tuesday');
    expect(formatPeriodSubtitle('2026-12', 'Month')).toBeUndefined();
    expect(formatPeriodSubtitle('2026', 'Year')).toBeUndefined();

    expect(formatPeriodPointLabel('2026-12-05', '5 Dec 2026', 'Day')).toBe('5 Dec 2026 (Saturday)');
    expect(formatPeriodPointLabel('2026-W46', 'Week 46, 2026', 'Week')).toBe('Week 46, 2026 (9–15 Nov 2026)');
    expect(formatPeriodPointLabel('2026-12', 'Dec 2026', 'Month')).toBe('Dec 2026');

    const bwEntry: BodyweightEntry = { id: 1, at: new Date(2026, 11, 5, 8, 30).getTime(), kg: 79.25 };
    expect(formatBodyweightPointLabel(bwEntry)).toBe('5 Dec 2026 (Saturday) · 79.25 kg');

    const series = buildMonthlyDaySeries('2026-12-05', [
      {
        id: 1,
        startedAt: Date.parse('2026-12-05T14:00:00+01:00'),
        endedAt: Date.parse('2026-12-05T15:00:00+01:00'),
      },
    ]);
    expect(formatMonthlyDayPointLabel(series[4])).toBe('5 Dec 2026 (Saturday) · 1 workout');
    expect(formatMonthlyDayPointLabel(series[0])).toBe('1 Dec 2026 (Tuesday) · 0 workouts');

    const htmlWithSubtitle = renderToStaticMarkup(
      createElement(ChartDetails, {
        title: '5 Dec 2026',
        subtitle: 'Saturday',
        stats: [{ label: 'Total volume', value: '4,200 kg' }],
        onClose: () => {},
      }),
    );
    expect(htmlWithSubtitle).toContain('5 Dec 2026');
    expect(htmlWithSubtitle).toContain('Saturday');
    expect(htmlWithSubtitle).toContain('aria-label="5 Dec 2026 (Saturday) details"');

    const htmlWithoutSubtitle = renderToStaticMarkup(
      createElement(ChartDetails, {
        title: 'Dec 2026',
        stats: [{ label: 'Total volume', value: '12,000 kg' }],
        onClose: () => {},
      }),
    );
    expect(htmlWithoutSubtitle).toContain('aria-label="Dec 2026 details"');
  });
});
