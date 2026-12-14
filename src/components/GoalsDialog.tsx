import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import {
  buildMuscleHistorySeries,
  buildWeekGoalsSnapshot,
  buildWeekTrendWindow,
  classifyVolumeZone,
  computeSwipeWeekDelta,
  ensureWeekInWindow,
  formatSetCount,
  loadWeeklyGoalsDataset,
  MUSCLE_CATEGORIES,
  panWeekWindow,
  RESEARCH_REFERENCES,
  volumeZoneLabel,
  type MuscleHistoryPoint,
  type MuscleWeekProgress,
  type TrackedMuscleGroup,
  type WeeklyGoalsDataset,
} from '../weekly-goals';
import './GoalsDialog.css';

type MuscleFilter = 'all' | 'trained' | 'below';

const WINDOW_WEEKS = 8;

interface GoalsDialogProps {
  todayKey: string;
  onClose: () => void;
}

interface HorizontalSwipeOptions {
  mode: 'single' | 'columns';
  canGoForward: boolean;
  onSwipeWeeks: (deltaWeeks: number) => void;
}

interface SwipeSession {
  pointerId: number;
  startX: number;
  startY: number;
  locked: 'x' | 'y' | null;
  dx: number;
}

/**
 * Natural horizontal swipe gesture for week navigation & week-column charts.
 * Preserves vertical scroll (`touch-action: pan-y`) and native button taps;
 * suppresses the trailing click event when a horizontal drag took place.
 */
function useHorizontalSwipe({ mode, canGoForward, onSwipeWeeks }: HorizontalSwipeOptions) {
  const [dragX, setDragX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const sessionRef = useRef<SwipeSession | null>(null);
  const suppressClickUntilRef = useRef(0);

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    sessionRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      locked: null,
      dx: 0,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const dx = event.clientX - session.startX;
    const dy = event.clientY - session.startY;

    if (session.locked === null) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        session.locked = 'y';
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        session.locked = 'x';
        setIsDragging(true);
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic pointer events in tests may not support capture.
        }
      } else {
        return;
      }
    }

    if (session.locked !== 'x') return;
    session.dx = dx;

    // Gentle resistance when already at This Week and dragging left (future weeks).
    const maxShift = mode === 'single' ? 42 : 72;
    const damped = dx < 0 && !canGoForward
      ? Math.max(-18, dx * 0.22)
      : Math.max(-maxShift, Math.min(maxShift, dx * 0.6));
    setDragX(damped);
  };

  const finishSwipe = (event: PointerEvent<HTMLElement>, commit: boolean) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const wasHorizontal = session.locked === 'x';
    const finalDx = wasHorizontal ? event.clientX - session.startX : 0;
    const width = event.currentTarget.clientWidth || 320;

    sessionRef.current = null;
    setDragX(0);
    setIsDragging(false);

    if (wasHorizontal) {
      suppressClickUntilRef.current = Date.now() + 300;
      try {
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore release errors when pointer was not captured.
      }
      if (commit) {
        const delta = computeSwipeWeekDelta(finalDx, width, mode, WINDOW_WEEKS);
        if (delta !== 0) onSwipeWeeks(delta);
      }
    }
  };

  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (Date.now() < suppressClickUntilRef.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return {
    dragX,
    isDragging,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: PointerEvent<HTMLElement>) => finishSwipe(event, true),
      onPointerCancel: (event: PointerEvent<HTMLElement>) => finishSwipe(event, false),
      onClickCapture,
    },
  };
}

export default function GoalsDialog({ todayKey, onClose }: GoalsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [dataset, setDataset] = useState<WeeklyGoalsDataset | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [weekOffset, setWeekOffset] = useState(0);
  const [windowEndOffset, setWindowEndOffset] = useState(0);
  const [filter, setFilter] = useState<MuscleFilter>('all');
  const [expandedGroup, setExpandedGroup] = useState<TrackedMuscleGroup | null>(null);

  const load = async () => {
    setLoadError(false);
    try {
      setDataset(await loadWeeklyGoalsDataset());
    } catch {
      setLoadError(true);
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    void load();
    return () => dialog.close();
  }, []);

  const close = () => {
    dialogRef.current?.close();
    onClose();
  };

  const stepWeek = (delta: number) => {
    const nextWeek = Math.min(0, weekOffset + delta);
    setWeekOffset(nextWeek);
    setWindowEndOffset(currentEnd => ensureWeekInWindow(nextWeek, currentEnd, WINDOW_WEEKS));
  };

  const selectWeek = (targetOffset: number) => {
    const nextWeek = Math.min(0, targetOffset);
    setWeekOffset(nextWeek);
    setWindowEndOffset(currentEnd => ensureWeekInWindow(nextWeek, currentEnd, WINDOW_WEEKS));
  };

  const panWeeks = (delta: number) => {
    const next = panWeekWindow(weekOffset, windowEndOffset, delta, WINDOW_WEEKS);
    setWeekOffset(next.weekOffset);
    setWindowEndOffset(next.windowEndOffset);
  };

  const jumpToCurrentWeek = () => {
    setWeekOffset(0);
    setWindowEndOffset(0);
  };

  const weekNavSwipe = useHorizontalSwipe({
    mode: 'single',
    canGoForward: weekOffset < 0,
    onSwipeWeeks: stepWeek,
  });

  const trendSwipe = useHorizontalSwipe({
    mode: 'columns',
    canGoForward: windowEndOffset < 0 || weekOffset < 0,
    onSwipeWeeks: panWeeks,
  });

  const snapshot = useMemo(
    () => (dataset ? buildWeekGoalsSnapshot(dataset, todayKey, weekOffset) : null),
    [dataset, todayKey, weekOffset],
  );

  const trendWindow = useMemo(
    () => (dataset ? buildWeekTrendWindow(dataset, todayKey, windowEndOffset, WINDOW_WEEKS) : []),
    [dataset, todayKey, windowEndOffset],
  );

  const maxTrendSets = useMemo(
    () => trendWindow.reduce((max, point) => Math.max(max, point.totalSets), 0),
    [trendWindow],
  );

  // Shared horizontal scale across all muscle meters so bars & optimal bands are visually comparable.
  const meterScaleMax = useMemo(() => {
    if (!snapshot) return 26;
    const maxSets = snapshot.muscles.reduce((max, item) => Math.max(max, item.sets), 0);
    return Math.max(26, Math.ceil(maxSets) + 2);
  }, [snapshot]);

  const filteredMuscles = useMemo(() => {
    if (!snapshot) return [];
    if (filter === 'trained') return snapshot.muscles.filter(m => m.sets > 0);
    if (filter === 'below') return snapshot.muscles.filter(m => m.sets < m.target.targetMin);
    return snapshot.muscles;
  }, [snapshot, filter]);

  const belowTargetCount = snapshot
    ? snapshot.muscles.filter(m => m.sets < m.target.targetMin).length
    : 0;

  return (
    <dialog
      ref={dialogRef}
      className="goals-dialog"
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault();
        close();
      }}
    >
      <div className="goals-layout">
        <header className="goals-header">
          <div>
            <h2 id={titleId}>Weekly Goals</h2>
            <div className="goals-header-sub">Fractional sets per muscle group · 1× direct, 0.5× indirect</div>
          </div>
          <button
            type="button"
            className="goals-close-btn"
            aria-label="Close goals"
            autoFocus
            onClick={close}
          >
            ✕
          </button>
        </header>

        <div className="goals-scroll">
          {loadError ? (
            <div className="goals-status-msg" role="alert">
              Could not load workout volume.
              <button type="button" onClick={() => void load()}>Retry</button>
            </div>
          ) : !snapshot || !dataset ? (
            <p className="goals-status-msg" role="status">Loading weekly goals…</p>
          ) : (
            <>
              {/* Week Navigator (tap arrows or swipe left/right) */}
              <div
                className={`goals-week-nav goals-swipe-area${weekNavSwipe.isDragging ? ' goals-swipe-area--dragging' : ''}`}
                role="region"
                aria-label="Select week"
                {...weekNavSwipe.handlers}
              >
                <div
                  className="goals-week-nav-inner goals-swipe-track"
                  style={weekNavSwipe.dragX !== 0 ? { transform: `translateX(${weekNavSwipe.dragX}px)` } : undefined}
                >
                  <button
                    type="button"
                    className="goals-nav-arrow"
                    aria-label="Previous week"
                    onClick={() => stepWeek(-1)}
                  >
                    ‹
                  </button>
                  <div className="goals-week-center">
                    <div className="goals-week-heading">{snapshot.heading}</div>
                    <div className="goals-week-range">{snapshot.dateRange}</div>
                    {(weekOffset < 0 || windowEndOffset < 0) && (
                      <button
                        type="button"
                        className="goals-today-btn"
                        onClick={jumpToCurrentWeek}
                      >
                        Back to This Week
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    className="goals-nav-arrow"
                    aria-label="Next week"
                    disabled={weekOffset === 0}
                    onClick={() => stepWeek(1)}
                  >
                    ›
                  </button>
                </div>
              </div>

              {/* Weekly Summary + Swipeable 8-Week History Timeline */}
              <section className="goals-summary-card" aria-label="Weekly summary">
                <div className="goals-kpi-grid">
                  <div className="goals-kpi">
                    <div className="goals-kpi-val num">
                      {snapshot.totalSets}
                      <span className="goals-kpi-denom"> {snapshot.totalSets === 1 ? 'set' : 'sets'}</span>
                    </div>
                    <div className="goals-kpi-label">
                      {snapshot.workoutCount === 1 ? '1 workout' : `${snapshot.workoutCount} workouts`}
                    </div>
                  </div>
                  <div className="goals-kpi">
                    <div className={`goals-kpi-val num${snapshot.optimalMuscleCount > 0 ? ' goals-kpi-val--gain' : ''}`}>
                      {snapshot.optimalMuscleCount}
                      <span className="goals-kpi-denom">/{snapshot.muscles.length}</span>
                    </div>
                    <div className="goals-kpi-label">Optimal</div>
                  </div>
                  <div className="goals-kpi">
                    <div className={`goals-kpi-val num${snapshot.trainedMuscleCount > 0 ? ' goals-kpi-val--accent' : ''}`}>
                      {snapshot.trainedMuscleCount}
                      <span className="goals-kpi-denom">/{snapshot.muscles.length}</span>
                    </div>
                    <div className="goals-kpi-label">Trained</div>
                  </div>
                </div>

                <div className="goals-trend-section">
                  <div className="goals-trend-header">
                    <span className="goals-trend-title">Weekly Set History</span>
                    <span className="goals-trend-hint">Tap or swipe weeks</span>
                  </div>
                  <div
                    className={`goals-swipe-area${trendSwipe.isDragging ? ' goals-swipe-area--dragging' : ''}`}
                    {...trendSwipe.handlers}
                  >
                    <div
                      className="goals-trend-bars goals-swipe-track"
                      role="group"
                      aria-label="Jump to week or swipe to browse earlier weeks"
                      style={trendSwipe.dragX !== 0 ? { transform: `translateX(${trendSwipe.dragX}px)` } : undefined}
                    >
                      {trendWindow.map(point => {
                        const active = point.weekOffset === weekOffset;
                        const barHeight = point.totalSets > 0 && maxTrendSets > 0
                          ? Math.max(8, Math.round((point.totalSets / maxTrendSets) * 44))
                          : 4;
                        const barClass = [
                          'goals-trend-bar',
                          point.totalSets > 0
                            ? (point.optimalMuscleCount >= 4 ? 'goals-trend-bar--optimal' : 'goals-trend-bar--has-data')
                            : '',
                        ].filter(Boolean).join(' ');

                        return (
                          <button
                            key={point.weekKey}
                            type="button"
                            aria-pressed={active}
                            aria-label={`${point.dateRange}: ${point.totalSets} sets, ${point.optimalMuscleCount} muscles in optimal zone`}
                            className={`goals-trend-col${active ? ' goals-trend-col--active' : ''}`}
                            onClick={() => selectWeek(point.weekOffset)}
                          >
                            <span className="goals-trend-count num">
                              {point.totalSets > 0 ? point.totalSets : '–'}
                            </span>
                            <span className="goals-trend-bar-wrap">
                              <span className={barClass} style={{ height: barHeight }} />
                            </span>
                            <span className="goals-trend-label">{point.shortLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>

              {/* Filter Tabs */}
              <div className="goals-filter-row" role="group" aria-label="Filter muscle groups">
                <button
                  type="button"
                  aria-pressed={filter === 'all'}
                  className={`goals-filter-btn${filter === 'all' ? ' goals-filter-btn--active' : ''}`}
                  onClick={() => setFilter('all')}
                >
                  All ({snapshot.muscles.length})
                </button>
                <button
                  type="button"
                  aria-pressed={filter === 'trained'}
                  className={`goals-filter-btn${filter === 'trained' ? ' goals-filter-btn--active' : ''}`}
                  onClick={() => setFilter('trained')}
                >
                  Trained ({snapshot.trainedMuscleCount})
                </button>
                <button
                  type="button"
                  aria-pressed={filter === 'below'}
                  className={`goals-filter-btn${filter === 'below' ? ' goals-filter-btn--active' : ''}`}
                  onClick={() => setFilter('below')}
                >
                  Below Goal ({belowTargetCount})
                </button>
              </div>

              {/* Compact Zone Key */}
              <div className="goals-legend" aria-hidden="true">
                <span className="goals-legend-item">
                  <span className="goals-legend-band" />
                  Optimal zone
                </span>
                <span className="goals-legend-item">
                  <span className="goals-legend-indirect" />
                  Indirect (0.5×)
                </span>
                <span className="goals-legend-item">
                  <span className="goals-legend-dot" style={{ background: 'var(--accent)' }} />
                  Building
                </span>
                <span className="goals-legend-item">
                  <span className="goals-legend-dot" style={{ background: 'var(--gain)' }} />
                  Optimal
                </span>
                <span className="goals-legend-item">
                  <span className="goals-legend-dot" style={{ background: 'var(--warn)' }} />
                  High vol
                </span>
                <span className="goals-legend-item">
                  <span className="goals-legend-dot" style={{ background: 'var(--loss)' }} />
                  Over MRV
                </span>
              </div>

              {snapshot.totalSets === 0 && (
                <div className="goals-empty-banner">
                  No finished workouts logged for {snapshot.heading.toLowerCase()}. Targets below show your optimal weekly fractional set ranges.
                </div>
              )}

              {/* Muscle Group Progress Cards */}
              {filteredMuscles.length === 0 ? (
                <div className="goals-empty-banner">
                  {filter === 'trained'
                    ? 'No muscle groups trained this week yet.'
                    : 'Every muscle group hit its optimal target this week!'}
                </div>
              ) : filter === 'all' ? (
                MUSCLE_CATEGORIES.map(category => {
                  const items = filteredMuscles.filter(m => m.target.category === category);
                  if (items.length === 0) return null;
                  return (
                    <section key={category} className="goals-category" aria-label={category}>
                      <h3 className="goals-category-title">{category}</h3>
                      <div className="goals-card-list">
                        {items.map(item => (
                          <MuscleGoalRow
                            key={item.target.group}
                            item={item}
                            scaleMax={meterScaleMax}
                            expanded={expandedGroup === item.target.group}
                            onToggle={() => setExpandedGroup(current =>
                              current === item.target.group ? null : item.target.group,
                            )}
                            dataset={dataset}
                            todayKey={todayKey}
                            weekOffset={weekOffset}
                            windowEndOffset={windowEndOffset}
                            onSelectWeek={selectWeek}
                            onSwipeWeeks={panWeeks}
                          />
                        ))}
                      </div>
                    </section>
                  );
                })
              ) : (
                <section className="goals-category" aria-label="Filtered muscle groups">
                  <div className="goals-card-list">
                    {filteredMuscles.map(item => (
                      <MuscleGoalRow
                        key={item.target.group}
                        item={item}
                        scaleMax={meterScaleMax}
                        expanded={expandedGroup === item.target.group}
                        onToggle={() => setExpandedGroup(current =>
                          current === item.target.group ? null : item.target.group,
                        )}
                        dataset={dataset}
                        todayKey={todayKey}
                        weekOffset={weekOffset}
                        windowEndOffset={windowEndOffset}
                        onSelectWeek={selectWeek}
                        onSwipeWeeks={panWeeks}
                      />
                    ))}
                  </div>
                </section>
              )}

              {/* Other logged sets (e.g. Full body or Glutes exercises) */}
              {snapshot.otherLogged.sets > 0 && (
                <section className="goals-fullbody-card" aria-label="Other logged sets">
                  <div className="goals-fullbody-head">
                    <span className="goals-fullbody-title">Other logged sets</span>
                    <span className="num" style={{ fontSize: 18, fontWeight: 700, color: 'var(--accent)' }}>
                      {snapshot.otherLogged.sets} {snapshot.otherLogged.sets === 1 ? 'set' : 'sets'}
                    </span>
                  </div>
                  <p className="goals-fullbody-note">
                    Included in your weekly total and any compound synergist overlap (0.5×) above.
                  </p>
                  <div className="goals-exercise-list">
                    {snapshot.otherLogged.exercises.map(ex => (
                      <div key={ex.exerciseId} className="goals-exercise-row">
                        <span>{ex.name}</span>
                        <span className="goals-exercise-sets num">
                          {ex.rawSets} {ex.rawSets === 1 ? 'set' : 'sets'}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Evidence & Research Basis */}
              <details className="goals-research">
                <summary>Research &amp; Target Science</summary>
                <div className="goals-research-body">
                  <p>
                    Targets use <strong>fractional weekly sets</strong> from finished workouts: each set counts{' '}
                    <strong>1.0</strong> for its primary muscle and <strong>0.5</strong> for dynamic secondary
                    synergists (e.g., rows and pulldowns count 0.5× toward biceps; chest and overhead presses count
                    0.5× toward triceps; deadlifts count 0.5× toward hamstrings, traps, and forearms).
                  </p>
                  <p>
                    In a 67-study meta-regression, Pelland et al. (2025) found fractional counting predicted muscle
                    hypertrophy better than direct-only or 1:1 counting. Exercises where a muscle acts only as a minor
                    stabilizer—such as hamstrings during leg presses or squats—count <strong>0×</strong>.
                  </p>
                  <ul className="goals-ref-list">
                    {RESEARCH_REFERENCES.map(ref => (
                      <li key={`${ref.authors}-${ref.year}`} className="goals-ref-item">
                        <div className="goals-ref-cite">{ref.authors} ({ref.year})</div>
                        <div>{ref.takeaway}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              </details>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}

interface MuscleGoalRowProps {
  item: MuscleWeekProgress;
  scaleMax: number;
  expanded: boolean;
  onToggle: () => void;
  dataset: WeeklyGoalsDataset;
  todayKey: string;
  weekOffset: number;
  windowEndOffset: number;
  onSelectWeek: (offset: number) => void;
  onSwipeWeeks: (delta: number) => void;
}

function formatStatusHint(item: MuscleWeekProgress): string {
  const { target, sets, directSets, indirectSets, zone, setsToOptimal } = item;
  if (zone === 'over-mrv') {
    return `${formatSetCount(sets - target.mrv)} past MRV (${target.mrv}) — monitor recovery`;
  }
  if (indirectSets > 0) {
    const split = directSets > 0
      ? `${formatSetCount(directSets)} direct + ${formatSetCount(indirectSets)} indirect`
      : `${formatSetCount(indirectSets)} indirect (0.5×)`;
    if (setsToOptimal > 0) return `${split} · ${formatSetCount(setsToOptimal)} to optimal`;
    return `${split} · MRV ${target.mrv}`;
  }
  switch (zone) {
    case 'untrained':
      return `Target ${target.targetMin}–${target.targetMax} sets · MEV ${target.mev}`;
    case 'maintenance':
      return `${formatSetCount(setsToOptimal)} more to optimal · MEV ${target.mev}`;
    case 'building':
      return `${formatSetCount(setsToOptimal)} more to optimal · MEV ${target.mev} hit`;
    case 'optimal':
      return `In optimal range (${target.targetMin}–${target.targetMax}) · MRV ${target.mrv}`;
    case 'high':
      return `+${formatSetCount(sets - target.targetMax)} above optimal · MRV ${target.mrv}`;
  }
}

function MuscleGoalRow({
  item,
  scaleMax,
  expanded,
  onToggle,
  dataset,
  todayKey,
  weekOffset,
  windowEndOffset,
  onSelectWeek,
  onSwipeWeeks,
}: MuscleGoalRowProps) {
  const { target, sets, directSets, indirectSets, zone, deltaFromPrevious, previousWeekSets } = item;

  const totalFillPct = Math.min(100, (sets / scaleMax) * 100);
  const directSharePct = sets > 0 ? (directSets / sets) * 100 : 0;
  const indirectSharePct = sets > 0 ? (indirectSets / sets) * 100 : 0;
  const mevPct = (target.mev / scaleMax) * 100;
  const optStartPct = (target.targetMin / scaleMax) * 100;
  const optWidthPct = ((target.targetMax - target.targetMin) / scaleMax) * 100;
  const mrvPct = Math.min(99, (target.mrv / scaleMax) * 100);

  const history = useMemo(
    () => (expanded ? buildMuscleHistorySeries(dataset, todayKey, target.group, windowEndOffset, WINDOW_WEEKS) : []),
    [expanded, dataset, todayKey, target.group, windowEndOffset],
  );

  const showDelta = sets > 0 || previousWeekSets > 0;
  const formattedSets = formatSetCount(sets);

  return (
    <div className="goals-muscle-item">
      <button
        type="button"
        className="goals-muscle-btn"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <div className="goals-muscle-top">
          <div className="goals-muscle-name-wrap">
            <span className="goals-muscle-name">{target.group}</span>
            <span className={`goals-zone-pill goals-zone-pill--${zone}`}>
              {volumeZoneLabel(zone)}
            </span>
          </div>
          <div className="goals-muscle-numbers">
            <span className={`goals-current-sets goals-current-sets--${zone} num`}>{formattedSets}</span>
            <span className="goals-target-sets num">/ {target.targetMin}–{target.targetMax}</span>
            <span className={`goals-chevron${expanded ? ' goals-chevron--open' : ''}`} aria-hidden="true">▾</span>
          </div>
        </div>

        <div
          className="goals-meter"
          role="progressbar"
          aria-label={`${target.group} weekly sets`}
          aria-valuenow={sets}
          aria-valuemin={0}
          aria-valuemax={target.targetMax}
          aria-valuetext={`${formattedSets} of ${target.targetMin} to ${target.targetMax} optimal sets`}
        >
          <div
            className="goals-meter-optimal-band"
            style={{ left: `${optStartPct}%`, width: `${optWidthPct}%` }}
          />
          <div className="goals-meter-tick goals-meter-tick--mev" style={{ left: `${mevPct}%` }} />
          <div className="goals-meter-tick goals-meter-tick--mrv" style={{ left: `${mrvPct}%` }} />
          {sets > 0 && (
            <div
              className={`goals-meter-fill-group goals-meter-fill-group--${zone}`}
              style={{ width: `${totalFillPct}%` }}
            >
              {directSets > 0 && (
                <div className="goals-meter-direct" style={{ width: `${directSharePct}%` }} />
              )}
              {indirectSets > 0 && (
                <div className="goals-meter-indirect" style={{ width: `${indirectSharePct}%` }} />
              )}
            </div>
          )}
        </div>

        <div className="goals-muscle-meta">
          <span>{formatStatusHint(item)}</span>
          {showDelta && (
            <span className={`goals-delta ${deltaFromPrevious > 0 ? 'goals-delta--up' : 'goals-delta--down'}`}>
              {deltaFromPrevious > 0
                ? `+${formatSetCount(deltaFromPrevious)} vs prev wk`
                : deltaFromPrevious < 0
                  ? `${formatSetCount(deltaFromPrevious)} vs prev wk`
                  : '= prev wk'}
            </span>
          )}
        </div>
      </button>

      {expanded && (
        <div className="goals-detail">
          <div className="goals-detail-landmarks">
            <span className="goals-landmark-chip">
              MEV <strong className="num">{target.mev}</strong>
            </span>
            <span className="goals-landmark-chip goals-landmark-chip--optimal">
              Optimal <strong className="num">{target.targetMin}–{target.targetMax}</strong>
            </span>
            <span className="goals-landmark-chip">
              MRV <strong className="num">{target.mrv}</strong>
            </span>
          </div>

          <div className="goals-detail-section-label">Direct exercises (1×)</div>
          {item.directExercises.length === 0 ? (
            <div className="goals-detail-empty">No direct {target.group.toLowerCase()} exercises logged this week.</div>
          ) : (
            <div className="goals-exercise-list">
              {item.directExercises.map(ex => (
                <div key={ex.exerciseId} className="goals-exercise-row">
                  <span>{ex.name}</span>
                  <span>
                    <span className="goals-exercise-sets num">
                      {ex.rawSets} {ex.rawSets === 1 ? 'set' : 'sets'}
                    </span>
                    {ex.sessions > 1 && (
                      <span className="goals-exercise-sessions">· {ex.sessions}d</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}

          {item.indirectExercises.length > 0 && (
            <>
              <div className="goals-detail-section-label">Indirect compound overlap (0.5×)</div>
              <div className="goals-exercise-list">
                {item.indirectExercises.map(ex => (
                  <div key={ex.exerciseId} className="goals-exercise-row">
                    <span>{ex.name}</span>
                    <span className="goals-exercise-sets--indirect num">
                      {ex.rawSets} × 0.5 = <strong>+{formatSetCount(ex.effectiveSets)}</strong>
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="goals-detail-section-head">
            <span className="goals-detail-section-label">8-week trend ({target.group})</span>
            <span className="goals-trend-hint">Tap column or swipe</span>
          </div>
          <MuscleSparkline
            series={history}
            target={target}
            selectedOffset={weekOffset}
            windowEndOffset={windowEndOffset}
            onSelectWeek={onSelectWeek}
            onSwipeWeeks={onSwipeWeeks}
          />

          <p className="goals-rationale">{target.rationale}</p>
        </div>
      )}
    </div>
  );
}

interface MuscleSparklineProps {
  series: MuscleHistoryPoint[];
  target: MuscleWeekProgress['target'];
  selectedOffset: number;
  windowEndOffset: number;
  onSelectWeek: (offset: number) => void;
  onSwipeWeeks: (delta: number) => void;
}

const SPARKLINE_BAR_HEIGHT_PX = 64;

function MuscleSparkline({
  series,
  target,
  selectedOffset,
  windowEndOffset,
  onSelectWeek,
  onSwipeWeeks,
}: MuscleSparklineProps) {
  const swipe = useHorizontalSwipe({
    mode: 'columns',
    canGoForward: windowEndOffset < 0 || selectedOffset < 0,
    onSwipeWeeks,
  });

  const maxY = Math.max(
    target.targetMax + 4,
    target.mrv,
    series.reduce((max, pt) => Math.max(max, pt.sets), 0) + 2,
  );

  // Align the optimal dashed green band precisely with the 64px bar slot inside each column button (4px top padding).
  const bandTopPx = 4 + SPARKLINE_BAR_HEIGHT_PX - (target.targetMax / maxY) * SPARKLINE_BAR_HEIGHT_PX;
  const bandHeightPx = Math.max(4, ((target.targetMax - target.targetMin) / maxY) * SPARKLINE_BAR_HEIGHT_PX);

  return (
    <div
      className={`goals-sparkline-wrap goals-swipe-area${swipe.isDragging ? ' goals-swipe-area--dragging' : ''}`}
      {...swipe.handlers}
    >
      <div
        className="goals-sparkline-stage goals-swipe-track"
        style={swipe.dragX !== 0 ? { transform: `translateX(${swipe.dragX}px)` } : undefined}
      >
        <div
          className="goals-sparkline-band"
          aria-hidden="true"
          style={{ top: `${bandTopPx}px`, height: `${bandHeightPx}px` }}
        />

        <div className="goals-sparkline-grid" role="group" aria-label={`${target.group} 8-week trend`}>
          {series.map(pt => {
            const active = pt.weekOffset === selectedOffset;
            const zone = classifyVolumeZone(pt.sets, target);
            const barH = pt.sets > 0
              ? Math.max(5, Math.round((pt.sets / maxY) * SPARKLINE_BAR_HEIGHT_PX))
              : 2;
            const directPct = pt.sets > 0 ? (pt.directSets / pt.sets) * 100 : 0;
            const indirectPct = pt.sets > 0 ? (pt.indirectSets / pt.sets) * 100 : 0;
            const formatted = formatSetCount(pt.sets);

            return (
              <button
                key={pt.weekKey}
                type="button"
                className={`goals-sparkline-col${active ? ' goals-sparkline-col--active' : ''}`}
                aria-label={`${pt.dateRange} (${pt.shortLabel}): ${formatted} ${target.group} sets`}
                aria-pressed={active}
                onClick={() => onSelectWeek(pt.weekOffset)}
              >
                <span className="goals-sparkline-bar-slot">
                  <span
                    className={`goals-sparkline-bar${pt.sets > 0 ? ` goals-sparkline-bar--${zone}` : ''}`}
                    style={{ height: barH }}
                  >
                    {pt.indirectSets > 0 && (
                      <span className="goals-sparkline-seg-indirect" style={{ height: `${indirectPct}%` }} />
                    )}
                    {pt.directSets > 0 && (
                      <span className="goals-sparkline-seg-direct" style={{ height: `${directPct}%` }} />
                    )}
                  </span>
                </span>
                <span className="goals-sparkline-val num">{formatted}</span>
                <span className="goals-sparkline-wk">{pt.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
