import { useState, useEffect, useMemo } from 'react';
import { db, chartRowsForAllExercises, chartRowsForExercise, type ChartSetRow, type Exercise } from '../gainz-db';
import { buildVolumePeriods, type VolumePeriod } from '../gainz-volume';
import { useTheme } from '../theme';
import { useExpandedGraph } from '../expanded-graph-context';
import { formatChartDetailNotes, formatPeriodPointLabel, formatPeriodSubtitle } from '../expanded-graph-math';
import CandlestickChart from './CandlestickChart';
import ChartDetails, { ChartPointButton, HoldToExpandChart } from './ChartDetails';
import type { Period } from '../gainz-candles';

const PROGRESS_TABS = [
  { key: 'strength', label: 'Strength' },
  { key: 'volume', label: 'Volume' },
  { key: 'total-volume', label: 'Total Volume' },
] as const;

type ProgressTab = typeof PROGRESS_TABS[number]['key'];

const VOL_PERIODS: { key: Period; label: string }[] = [
  { key: 'Day', label: '1D' }, { key: 'Week', label: '1W' }, { key: 'Month', label: '1M' }, { key: 'Year', label: '1Y' },
];

const volumeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });

export default function ProgressScreen() {
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [selectedExId, setSelectedExId] = useState<number | null>(null);
  const [tab, setTab] = useState<ProgressTab>('strength');
  const [volPeriod, setVolPeriod] = useState<Period>('Week');

  useEffect(() => {
    db.exercises.toArray().then(all => {
      const filtered = all.filter(e => !e.hidden && !e.archived).sort((a, b) => a.name.localeCompare(b.name));
      setExercises(filtered);
      if (filtered.length > 0 && !selectedExId && filtered[0]?.id) {
        setSelectedExId(filtered[0].id);
      }
    });
  }, []);

  const handleToggleFavorite = async (ex: Exercise) => {
    if (ex.id === undefined) return;
    const nextFavorite = !ex.favorite;
    await db.exercises.update(ex.id, { favorite: nextFavorite });
    setExercises(prev => prev.map(item =>
      item.id === ex.id ? { ...item, favorite: nextFavorite } : item,
    ));
  };

  const selectedExercise = useMemo(
    () => exercises.find(e => e.id === selectedExId),
    [exercises, selectedExId],
  );
  const volumeScope = tab === 'total-volume' ? 'all' : selectedExId;
  const volumeTitle = tab === 'total-volume' ? 'Total Volume' : (selectedExercise?.name ?? 'Volume');

  return (
    <div style={{ padding: '12px 16px', paddingBottom: 80, overflow: 'hidden' }}>
      <h2 style={{ fontFamily: 'var(--font-display)', fontSize: 22, marginBottom: 16 }}>Progress</h2>

      {/* Exercise selector — custom dropdown with favorites */}
      {tab !== 'total-volume' && (
        <ExerciseSelect
          exercises={exercises}
          selectedId={selectedExId}
          onSelect={setSelectedExId}
          onToggleFavorite={handleToggleFavorite}
        />
      )}

      {/* Tabs */}
      <div role="group" aria-label="Progress charts" style={{ display: 'flex', gap: 2, background: 'var(--surface-2)', borderRadius: 'var(--radius-sm)', padding: 2, marginBottom: 12 }}>
        {PROGRESS_TABS.map(({ key, label }) => (
          <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)} style={{
            flex: 1, padding: '8px 0', borderRadius: 'var(--radius-sm)', fontSize: 13, fontWeight: 600,
            background: tab === key ? 'var(--accent)' : 'transparent',
            color: tab === key ? 'var(--on-accent)' : 'var(--muted)',
          }}>{label}</button>
        ))}
      </div>

      {tab === 'strength' && selectedExercise && (
        <CandlestickChart exercise={selectedExercise} />
      )}

      {tab !== 'strength' && (
        <>
          <div role="group" aria-label="Volume period" style={{ display: 'flex', gap: 2, background: 'var(--surface-2)', borderRadius: 'var(--radius-sm)', padding: 2, marginBottom: 12 }}>
            {VOL_PERIODS.map(p => (
              <button key={p.key} aria-label={p.key} aria-pressed={volPeriod === p.key} onClick={() => setVolPeriod(p.key)} style={{
                flex: 1, padding: '6px 0', borderRadius: 'var(--radius-sm)', fontSize: 12, fontWeight: 600,
                background: volPeriod === p.key ? 'var(--accent)' : 'transparent',
                color: volPeriod === p.key ? 'var(--on-accent)' : 'var(--muted)',
              }}>{p.label}</button>
            ))}
          </div>
          <VolumeChart key={volumeScope ?? 'none'} scope={volumeScope} title={volumeTitle} period={volPeriod} />
        </>
      )}
    </div>
  );
}

/* ---- Volume bar chart ---- */

function VolumeChart({ scope, title, period }: { scope: 'all' | number | null; title: string; period: Period }) {
  const { openExpandedGraph } = useExpandedGraph();
  const [rows, setRows] = useState<ChartSetRow[] | 'error'>();

  useEffect(() => {
    if (scope === null) return;
    let current = true;
    const request = scope === 'all' ? chartRowsForAllExercises() : chartRowsForExercise(scope);
    request.then(
      result => { if (current) setRows(result); },
      () => { if (current) setRows('error'); },
    );
    return () => { current = false; };
  }, [scope]);

  const data = useMemo(() => rows && rows !== 'error' ? buildVolumePeriods(rows, period) : [], [rows, period]);

  if (rows === 'error') {
    return <div role="alert" style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Could not load workout volume.</div>;
  }

  const handleExpand = () => {
    if (scope === null || !rows || data.length === 0) return;
    openExpandedGraph({
      kind: 'volume',
      scope,
      title,
      subtitle: scope === 'all' ? 'All Exercises' : 'Volume',
      initialPeriod: period,
      rows,
    });
  };

  return (
    <VolumeBarChart
      key={period}
      data={data}
      period={period}
      showExerciseCount={scope === 'all'}
      loading={scope !== null && rows === undefined}
      onExpand={handleExpand}
    />
  );
}

function VolumeBarChart({
  data,
  period,
  loading,
  showExerciseCount,
  onExpand,
}: {
  data: VolumePeriod[];
  period: Period;
  loading: boolean;
  showExerciseCount: boolean;
  onExpand: () => void;
}) {
  const { theme } = useTheme();
  const [selected, setSelected] = useState<VolumePeriod | null>(null);

  // Read CSS tokens and refresh when theme changes
  const colors = useMemo(() => {
    if (typeof document === 'undefined') return { accent: '#5BB8F5', grid: '#232B36', muted: '#8A94A3' };
    const cs = getComputedStyle(document.documentElement);
    return {
      accent: cs.getPropertyValue('--accent').trim() || '#5BB8F5',
      grid: cs.getPropertyValue('--grid').trim() || '#232B36',
      muted: cs.getPropertyValue('--muted').trim() || '#8A94A3',
    };
  }, [theme]);

  if (loading) {
    return <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Loading…</div>;
  }
  if (data.length === 0) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
        No data yet. Complete workouts to see volume trends.
      </div>
    );
  }

  const W = 320;
  const H = 200;
  const PAD = { top: 20, right: 20, bottom: 30, left: 50 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const maxV = data.reduce((max, d) => Math.max(max, d.volumeKg), 0);

  const gap = plotW / data.length;
  const barW = gap * 0.7;
  const hitWidth = Math.min(gap, Math.max(barW, 24));
  const labelStep = Math.ceil((data[0].key.length * 5 + 4) / gap);

  return (
    <>
      <HoldToExpandChart
        onExpand={() => {
          setSelected(null);
          onExpand();
        }}
        style={{ background: 'var(--surface)', borderRadius: 'var(--radius)', padding: 8 }}
      >
        <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: W }}>
          {/* Gridlines */}
          {[0, 0.25, 0.5, 0.75, 1].map((ratio, i) => {
            const y = PAD.top + plotH - ratio * plotH;
            const val = maxV * ratio;
            return (
              <g key={i}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke={colors.grid} strokeWidth="0.5" />
                <text x={PAD.left - 6} y={y + 4} textAnchor="end" fill={colors.muted} fontSize="9">
                  {Math.round(val)}
                </text>
              </g>
            );
          })}

          {/* Bars */}
          {data.map((d, i) => {
            const barH = Math.max(1, maxV > 0 ? (d.volumeKg / maxV) * plotH : 0);
            const cx = PAD.left + (i + 0.5) * gap;
            const baseY = PAD.top + plotH;
            const pressed = selected?.key === d.key;
            const hitHeight = Math.max(24, barH);
            return (
              <g key={d.key}>
                <rect x={cx - barW / 2} y={baseY - barH} width={barW} height={barH}
                  fill={colors.accent} rx={2} opacity={pressed ? 1 : 0.8} />
                <ChartPointButton x={cx - hitWidth / 2} y={baseY - hitHeight} width={hitWidth} height={hitHeight}
                  label={`${formatPeriodPointLabel(d.key, d.label, period)} · ${volumeFormat.format(d.volumeKg)} kg`} pressed={pressed} onSelect={() => setSelected(d)} />
              </g>
            );
          })}

          {/* X labels */}
          {data.map((d, i) => i % labelStep === 0 && (
            <text key={d.key} x={PAD.left + i * gap + gap / 2} y={H - 6} textAnchor="middle" fill={colors.muted} fontSize="8">
              {d.key}
            </text>
          ))}
        </svg>
      </HoldToExpandChart>

      {selected && (
        <ChartDetails
          title={selected.label}
          subtitle={formatPeriodSubtitle(selected.key, period)}
          onClose={() => setSelected(null)}
          stats={[
            { label: 'Total volume', value: `${volumeFormat.format(selected.volumeKg)} kg` },
            { label: 'Total reps', value: selected.reps.toLocaleString() },
            { label: 'Sets', value: selected.sets.toLocaleString() },
            { label: 'Workouts', value: selected.workouts.toLocaleString() },
            ...(showExerciseCount ? [{ label: 'Exercises', value: selected.exercises.toLocaleString() }] : []),
          ]}
          notes={formatChartDetailNotes(selected.notes, period, selected.workouts)}
        />
      )}
    </>
  );
}

/* ---- Exercise selector dropdown ---- */

function ExerciseSelect({ exercises, selectedId, onSelect, onToggleFavorite }: {
  exercises: Exercise[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onToggleFavorite: (exercise: Exercise) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selected = exercises.find(e => e.id === selectedId);

  const toggleFavorite = (e: React.MouseEvent, ex: Exercise) => {
    e.stopPropagation();
    onToggleFavorite(ex);
  };

  const filtered = exercises.filter(ex => {
    if (ex.hidden || ex.archived) return false;
    if (search.trim() && !ex.name.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  }).sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <div style={{ position: 'relative', marginBottom: 8 }}>
      <button onClick={() => setOpen(!open)} style={{
        width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)',
        border: '1px solid var(--border)', background: 'var(--surface)',
        color: 'var(--text)', fontSize: 14, textAlign: 'left',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
      }}>
        <span>{selected ? (selected.favorite ? '★ ' : '') + selected.name : 'Select exercise…'}</span>
        <span style={{ fontSize: 10, color: 'var(--muted)' }}>▼</span>
      </button>

      {open && (
        <div style={{
          position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 200,
          background: 'var(--surface)', borderRadius: 'var(--radius-sm)',
          border: '1px solid var(--border)', boxShadow: '0 8px 24px var(--shadow)',
          maxHeight: 320, overflow: 'hidden', display: 'flex', flexDirection: 'column',
        }}>
          <div style={{ padding: 8 }}>
            <input type="search" placeholder="Search…" value={search}
              onChange={e => setSearch(e.target.value)} autoFocus style={{
                width: '100%', padding: '8px 10px', borderRadius: 'var(--radius-sm)',
                border: 'none', background: 'var(--surface-2)', color: 'var(--text)',
                fontSize: 13, outline: 'none',
              }} />
          </div>
          <div style={{ overflowY: 'auto', maxHeight: 260 }}>
            {filtered.map(ex => (
              <div key={ex.id} style={{
                display: 'flex', alignItems: 'center',
                borderBottom: '1px solid var(--border)',
              }}>
                <button onClick={() => { onSelect(ex.id!); setOpen(false); setSearch(''); }} style={{
                  flex: 1, padding: '10px 12px', textAlign: 'left', color: 'var(--text)', fontSize: 13,
                }}>
                  {ex.name}
                  <span style={{ fontSize: 10, color: 'var(--muted)', marginLeft: 6 }}>{ex.group}</span>
                </button>
                <button
                  aria-label={ex.favorite ? `Unfavorite ${ex.name}` : `Favorite ${ex.name}`}
                  aria-pressed={ex.favorite}
                  onClick={(e) => toggleFavorite(e, ex)}
                  style={{
                    padding: '10px 10px', fontSize: 16,
                    color: ex.favorite ? 'var(--accent)' : 'var(--muted)',
                  }}
                >
                  {ex.favorite ? '♥' : '♡'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {open && <div style={{ position: 'fixed', inset: 0, zIndex: 199 }} onClick={() => setOpen(false)} />}
    </div>
  );
}
