import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  buildMuscleHistorySeries,
  buildWeekGoalsSnapshot,
  buildWeekTrendWindow,
  loadWeeklyGoalsDataset,
  MUSCLE_CATEGORIES,
  RESEARCH_REFERENCES,
  volumeZoneLabel,
  type MuscleWeekProgress,
  type TrackedMuscleGroup,
  type VolumeZone,
  type WeeklyGoalsDataset,
} from '../weekly-goals';
import './GoalsDialog.css';

type MuscleFilter = 'all' | 'trained' | 'below';

interface GoalsDialogProps {
  todayKey: string;
  onClose: () => void;
}

export default function GoalsDialog({ todayKey, onClose }: GoalsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [dataset, setDataset] = useState<WeeklyGoalsDataset | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [weekOffset, setWeekOffset] = useState(0);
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

  const snapshot = useMemo(
    () => (dataset ? buildWeekGoalsSnapshot(dataset, todayKey, weekOffset) : null),
    [dataset, todayKey, weekOffset],
  );

  const trendWindow = useMemo(
    () => (dataset ? buildWeekTrendWindow(dataset, todayKey, weekOffset, 8) : []),
    [dataset, todayKey, weekOffset],
  );

  const maxTrendSets = useMemo(
    () => trendWindow.reduce((max, point) => Math.max(max, point.totalSets), 0),
    [trendWindow],
  );

  // Shared horizontal scale across all 12 muscle meters so bars & optimal bands are visually comparable.
  const meterScaleMax = useMemo(() => {
    if (!snapshot) return 26;
    const maxSets = snapshot.muscles.reduce((max, item) => Math.max(max, item.sets), 0);
    return Math.max(26, maxSets + 2);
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
            <div className="goals-header-sub">Evidence-based sets per muscle group · Mon–Sun</div>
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
              {/* Week Navigator */}
              <div className="goals-week-nav" role="region" aria-label="Select week">
                <button
                  type="button"
                  className="goals-nav-arrow"
                  aria-label="Previous week"
                  onClick={() => setWeekOffset(offset => offset - 1)}
                >
                  ‹
                </button>
                <div className="goals-week-center">
                  <div className="goals-week-heading">{snapshot.heading}</div>
                  <div className="goals-week-range">{snapshot.dateRange}</div>
                  {weekOffset < 0 && (
                    <button
                      type="button"
                      className="goals-today-btn"
                      onClick={() => setWeekOffset(0)}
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
                  onClick={() => setWeekOffset(offset => Math.min(0, offset + 1))}
                >
                  ›
                </button>
              </div>

              {/* Weekly Summary + 8-Week History Timeline */}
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
                    <span className="goals-trend-hint">Tap any week</span>
                  </div>
                  <div className="goals-trend-bars" role="group" aria-label="Jump to week">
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
                          onClick={() => setWeekOffset(point.weekOffset)}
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
                  No finished workouts logged for {snapshot.heading.toLowerCase()}. Targets below show your optimal weekly set ranges.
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
                            onSelectWeek={setWeekOffset}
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
                        onSelectWeek={setWeekOffset}
                      />
                    ))}
                  </div>
                </section>
              )}

              {/* Full body conditioning sets (if any logged this week) */}
              {snapshot.fullBody.sets > 0 && (
                <section className="goals-fullbody-card" aria-label="Full body sets">
                  <div className="goals-fullbody-head">
                    <span className="goals-fullbody-title">Full body</span>
                    <span className="num" style={{ fontSize: 18, fontWeight: 700, color: 'var(--accent)' }}>
                      {snapshot.fullBody.sets} {snapshot.fullBody.sets === 1 ? 'set' : 'sets'}
                    </span>
                  </div>
                  <p className="goals-fullbody-note">
                    Multi-muscle compound work isn&apos;t tied to a single muscle target, but counts in your weekly total.
                  </p>
                  <div className="goals-exercise-list">
                    {snapshot.fullBody.exercises.map(ex => (
                      <div key={ex.exerciseId} className="goals-exercise-row">
                        <span>{ex.name}</span>
                        <span className="goals-exercise-sets num">{ex.sets} {ex.sets === 1 ? 'set' : 'sets'}</span>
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
                    Targets reflect <strong>direct working sets per week</strong> (taken near failure, ~0–4 RIR) from
                    finished workouts. Meta-analyses show a graded dose-response where <strong>10–20 weekly sets</strong>{' '}
                    delivers optimal hypertrophy for most muscle groups before diminishing returns and fatigue climb.
                  </p>
                  <p>
                    Because compound lifts indirectly stimulate synergists (~0.5× per set), smaller or overlapping
                    muscles (triceps, biceps, glutes, traps, forearms) have calibrated direct targets, while large
                    multi-angle muscles (back, chest, quads, shoulders) sit higher.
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
  onSelectWeek: (offset: number) => void;
}

function formatStatusHint(item: MuscleWeekProgress): string {
  const { target, sets, zone, setsToOptimal } = item;
  switch (zone) {
    case 'untrained':
      return `Target ${target.targetMin}–${target.targetMax} sets · MEV ${target.mev}`;
    case 'maintenance':
      return `${setsToOptimal} more to optimal · MEV ${target.mev}`;
    case 'building':
      return `${setsToOptimal} more to optimal · MEV ${target.mev} hit`;
    case 'optimal':
      return `In optimal range (${target.targetMin}–${target.targetMax}) · MRV ${target.mrv}`;
    case 'high':
      return `+${sets - target.targetMax} above optimal · MRV ${target.mrv}`;
    case 'over-mrv':
      return `${sets - target.mrv} past MRV (${target.mrv}) — monitor recovery`;
  }
}

function zoneFillClass(zone: VolumeZone): string {
  return `goals-meter-fill goals-meter-fill--${zone}`;
}

function MuscleGoalRow({
  item,
  scaleMax,
  expanded,
  onToggle,
  dataset,
  todayKey,
  weekOffset,
  onSelectWeek,
}: MuscleGoalRowProps) {
  const { target, sets, zone, deltaFromPrevious, previousWeekSets } = item;

  const fillPct = Math.min(100, (sets / scaleMax) * 100);
  const mevPct = (target.mev / scaleMax) * 100;
  const optStartPct = (target.targetMin / scaleMax) * 100;
  const optWidthPct = ((target.targetMax - target.targetMin) / scaleMax) * 100;
  const mrvPct = Math.min(99, (target.mrv / scaleMax) * 100);

  const history = useMemo(
    () => (expanded ? buildMuscleHistorySeries(dataset, todayKey, target.group, weekOffset, 8) : []),
    [expanded, dataset, todayKey, target.group, weekOffset],
  );

  const showDelta = sets > 0 || previousWeekSets > 0;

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
            <span className={`goals-current-sets goals-current-sets--${zone} num`}>{sets}</span>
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
          aria-valuetext={`${sets} of ${target.targetMin} to ${target.targetMax} optimal sets`}
        >
          <div
            className="goals-meter-optimal-band"
            style={{ left: `${optStartPct}%`, width: `${optWidthPct}%` }}
          />
          <div className="goals-meter-tick goals-meter-tick--mev" style={{ left: `${mevPct}%` }} />
          <div className="goals-meter-tick goals-meter-tick--mrv" style={{ left: `${mrvPct}%` }} />
          {sets > 0 && (
            <div className={zoneFillClass(zone)} style={{ width: `${fillPct}%` }} />
          )}
        </div>

        <div className="goals-muscle-meta">
          <span>{formatStatusHint(item)}</span>
          {showDelta && (
            <span className={`goals-delta ${deltaFromPrevious > 0 ? 'goals-delta--up' : 'goals-delta--down'}`}>
              {deltaFromPrevious > 0
                ? `+${deltaFromPrevious} vs prev wk`
                : deltaFromPrevious < 0
                  ? `${deltaFromPrevious} vs prev wk`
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

          <div className="goals-detail-section-label">Exercises this week</div>
          {item.exercises.length === 0 ? (
            <div className="goals-detail-empty">No direct {target.group.toLowerCase()} sets logged this week.</div>
          ) : (
            <div className="goals-exercise-list">
              {item.exercises.map(ex => (
                <div key={ex.exerciseId} className="goals-exercise-row">
                  <span>{ex.name}</span>
                  <span>
                    <span className="goals-exercise-sets num">
                      {ex.sets} {ex.sets === 1 ? 'set' : 'sets'}
                    </span>
                    {ex.sessions > 1 && (
                      <span className="goals-exercise-sessions">· {ex.sessions}d</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="goals-detail-section-label">8-week trend ({target.group})</div>
          <MuscleSparkline
            series={history}
            targetMin={target.targetMin}
            targetMax={target.targetMax}
            mrv={target.mrv}
            selectedOffset={weekOffset}
            onSelectWeek={onSelectWeek}
          />

          <p className="goals-rationale">{target.rationale}</p>
        </div>
      )}
    </div>
  );
}

interface MuscleSparklineProps {
  series: Array<{ weekOffset: number; shortLabel: string; sets: number }>;
  targetMin: number;
  targetMax: number;
  mrv: number;
  selectedOffset: number;
  onSelectWeek: (offset: number) => void;
}

function MuscleSparkline({
  series,
  targetMin,
  targetMax,
  mrv,
  selectedOffset,
  onSelectWeek,
}: MuscleSparklineProps) {
  const maxY = Math.max(
    targetMax + 4,
    mrv,
    series.reduce((max, pt) => Math.max(max, pt.sets), 0) + 2,
  );
  const W = 320;
  const H = 68;
  const PAD_TOP = 6;
  const PAD_BOTTOM = 4;
  const plotH = H - PAD_TOP - PAD_BOTTOM;

  const yOf = (val: number) => PAD_TOP + plotH - (val / maxY) * plotH;
  const optTop = yOf(targetMax);
  const optBottom = yOf(targetMin);
  const colW = W / series.length;
  const barW = Math.min(20, colW * 0.52);

  return (
    <div className="goals-sparkline-wrap">
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" style={{ display: 'block' }}>
        {/* Optimal target zone band */}
        <rect
          x={0}
          y={optTop}
          width={W}
          height={Math.max(2, optBottom - optTop)}
          fill="var(--gain-dim)"
          opacity={0.75}
        />
        <line x1={0} x2={W} y1={optTop} y2={optTop} stroke="var(--gain)" strokeWidth="0.75" strokeDasharray="3 3" opacity={0.6} />
        <line x1={0} x2={W} y1={optBottom} y2={optBottom} stroke="var(--gain)" strokeWidth="0.75" strokeDasharray="3 3" opacity={0.6} />

        {/* Bars */}
        {series.map((pt, index) => {
          const cx = (index + 0.5) * colW;
          const baseY = PAD_TOP + plotH;
          const barH = pt.sets > 0 ? Math.max(3, baseY - yOf(pt.sets)) : 2;
          const active = pt.weekOffset === selectedOffset;
          let fill = 'var(--border)';
          if (pt.sets > 0) {
            if (pt.sets > mrv) fill = 'var(--loss)';
            else if (pt.sets > targetMax) fill = 'var(--warn)';
            else if (pt.sets >= targetMin) fill = 'var(--gain)';
            else fill = 'var(--accent)';
          }
          return (
            <rect
              key={pt.weekOffset}
              x={cx - barW / 2}
              y={baseY - barH}
              width={barW}
              height={barH}
              rx={3}
              fill={fill}
              opacity={active ? 1 : 0.65}
              stroke={active ? 'var(--text)' : 'none'}
              strokeWidth={active ? 1.2 : 0}
            />
          );
        })}
      </svg>

      <div className="goals-sparkline-bars">
        {series.map(pt => {
          const active = pt.weekOffset === selectedOffset;
          return (
            <button
              key={pt.weekOffset}
              type="button"
              className={`goals-sparkline-btn${active ? ' goals-sparkline-btn--active' : ''}`}
              aria-label={`Jump to ${pt.shortLabel}: ${pt.sets} sets`}
              aria-pressed={active}
              onClick={() => onSelectWeek(pt.weekOffset)}
            >
              <span className="num" style={{ fontSize: 11 }}>{pt.sets}</span>
              <span>{pt.shortLabel}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
