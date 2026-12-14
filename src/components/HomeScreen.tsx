import { useState, useEffect, useMemo } from 'react';
import { calendarDateKey, formatTrainingDate, getTrainingDate, getTrainingDayKey } from '../training-day';
import { useTrainingDay } from '../useTrainingDay';
import { ensureRoutineTemplates } from '../routine-templates';
import { templateExercises } from '../templates';
import { useExpandedGraph } from '../expanded-graph-context';
import { HoldToExpandChart } from './ChartDetails';
import HoldToEditButton from './ExerciseButton';
import TemplateEditor from './TemplateEditor';
import GoalsDialog from './GoalsDialog';
import './WorkoutNote.css';
import {
  db, getActiveWorkout, getDraftWorkout, clearDraftWorkout, startWorkout, saveDraftWorkout, personalBests,
  type Workout, type BodyweightEntry, type Exercise, type Template,
} from '../gainz-db';

interface WeeklyDot {
  day: string;
  trained: boolean;
  isToday: boolean;
}

export default function HomeScreen({ onNavigate }: { onNavigate?: (tab: 'home' | 'workout' | 'history' | 'progress' | 'profile') => void }) {
  const todayKey = useTrainingDay();
  const { openExpandedGraph } = useExpandedGraph();
  const [activeWorkout, setActiveWorkout] = useState<Workout | null>(null);
  const [recentWorkout, setRecentWorkout] = useState<Workout | null>(null);
  const [weekCount, setWeekCount] = useState(0);
  const [weekDots, setWeekDots] = useState<WeeklyDot[]>([]);
  const [monthCount, setMonthCount] = useState(0);
  const [monthWorkouts, setMonthWorkouts] = useState<{ day: number; count: number }[]>([]);
  const [thisMonthWorkouts, setThisMonthWorkouts] = useState<Workout[]>([]);
  const [bodyweight, setBodyweight] = useState<BodyweightEntry | null>(null);
  const [recentPBs, setRecentPBs] = useState<{ exercise: Exercise; weight: number }[]>([]);
  const [loading, setLoading] = useState(true);
  const [showGoals, setShowGoals] = useState(false);

  // Template / staged draft state
  const [templates, setTemplates] = useState<Template[]>([]);
  const [showTemplates, setShowTemplates] = useState(false);
  const [loadedTemplate, setLoadedTemplate] = useState<Template | null>(null);
  const [stagedExerciseCount, setStagedExerciseCount] = useState(0);
  const [missingRoutineFavorites, setMissingRoutineFavorites] = useState<string[]>([]);
  const [templateEditor, setTemplateEditor] = useState<Template | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const active = await getActiveWorkout();
      if (cancelled) return;
      setActiveWorkout(active ?? null);

      const finished = await db.workouts.where('endedAt').above(0).reverse().sortBy('startedAt');
      if (cancelled) return;
      setRecentWorkout(finished[0] ?? null);

      // Weekly
      const now = new Date(`${todayKey}T00:00:00Z`);
      const weekStart = new Date(now);
      weekStart.setUTCDate(now.getUTCDate() - ((now.getUTCDay() + 6) % 7));
      const nextWeek = new Date(weekStart);
      nextWeek.setUTCDate(weekStart.getUTCDate() + 7);
      const thisWeek = finished.filter(w => {
        const date = getTrainingDate(w.startedAt);
        return date >= weekStart && date < nextWeek;
      });
      setWeekCount(thisWeek.length);

      const dots: WeeklyDot[] = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(weekStart);
        d.setUTCDate(weekStart.getUTCDate() + i);
        const key = calendarDateKey(d);
        dots.push({
          day: ['M', 'T', 'W', 'T', 'F', 'S', 'S'][i],
          trained: thisWeek.some(w => getTrainingDayKey(w.startedAt) === key),
          isToday: todayKey === key,
        });
      }
      setWeekDots(dots);

      // Monthly
      const thisMonth = finished.filter(w => getTrainingDayKey(w.startedAt).slice(0, 7) === todayKey.slice(0, 7));
      setMonthCount(thisMonth.length);
      setThisMonthWorkouts(thisMonth);
      const dayMap = new Map<number, number>();
      for (const w of thisMonth) {
        const day = getTrainingDate(w.startedAt).getUTCDate();
        dayMap.set(day, (dayMap.get(day) || 0) + 1);
      }
      setMonthWorkouts(Array.from(dayMap.entries()).map(([day, count]) => ({ day, count })).sort((a, b) => a.day - b.day));

      // Bodyweight
      const bw = await db.bodyweight.orderBy('at').reverse().first();
      if (cancelled) return;
      setBodyweight(bw ?? null);

      // PBs — strictly from completed workouts (endedAt > 0), excluding archived/hidden exercises
      const pbs = await personalBests();
      if (cancelled) return;
      setRecentPBs(pbs.slice(0, 100));

      // Templates & staged draft
      const missingFavorites = await ensureRoutineTemplates();
      const loadedTemplates = await db.templates.toArray();
      const draft = active ? undefined : await getDraftWorkout();
      if (cancelled) return;
      setMissingRoutineFavorites(missingFavorites);
      setTemplates(loadedTemplates);

      if (draft && draft.exercises.length > 0) {
        const draftIds = draft.exercises.map(ex => ex.exerciseId);
        const matched = loadedTemplates.find(t =>
          t.exerciseIds.length === draftIds.length &&
          t.exerciseIds.every((id, index) => id === draftIds[index]),
        );
        setLoadedTemplate(matched ?? null);
        setStagedExerciseCount(draft.exercises.length);
      } else {
        setLoadedTemplate(null);
        setStagedExerciseCount(0);
      }

      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [todayKey]);

  // Monthly mini chart
  const monthChart = useMemo(() => {
    if (monthWorkouts.length === 0) return null;
    const maxH = 40;
    const maxCount = Math.max(...monthWorkouts.map(m => m.count), 1);
    const today = new Date(`${todayKey}T00:00:00Z`);
    const days = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)).getUTCDate();
    return (
      <HoldToExpandChart
        onExpand={() => openExpandedGraph({ kind: 'monthly-workouts', todayKey, workouts: thisMonthWorkouts })}
        style={{ display: 'flex', alignItems: 'flex-end', gap: 1, height: maxH, flex: 1, maxWidth: 200, marginLeft: 8 }}
      >
        {Array.from({ length: days }, (_, i) => {
          const day = i + 1;
          const entry = monthWorkouts.find(m => m.day === day);
          const h = entry ? Math.max(2, (entry.count / maxCount) * maxH) : 1;
          const isToday = day === today.getUTCDate();
          return (
            <div key={i} style={{
              flex: 1,
              height: Math.max(1, h),
              background: h > 1 ? 'var(--accent)' : isToday ? 'var(--accent-dim)' : 'var(--surface-2)',
              borderRadius: '2px 2px 0 0',
              opacity: h > 1 ? 1 : 0.4,
              minWidth: 1,
            }} />
          );
        })}
      </HoldToExpandChart>
    );
  }, [monthWorkouts, thisMonthWorkouts, todayKey, openExpandedGraph]);

  const handleLoadTemplate = async (template: Template) => {
    const draftExercises = templateExercises(template);
    if (!draftExercises.length) return;
    const draft = { exercises: draftExercises };
    const now = Date.now();
    await saveDraftWorkout(draft);
    await db.templates.update(template.id!, { lastUsedAt: now });
    const updatedTemplate = { ...template, lastUsedAt: now };
    setTemplates(prev => prev.map(t => t.id === template.id ? updatedTemplate : t));
    setLoadedTemplate(updatedTemplate);
    setStagedExerciseCount(draftExercises.length);
    setShowTemplates(false);
  };

  const handleClearLoadedDraft = async () => {
    await clearDraftWorkout();
    setLoadedTemplate(null);
    setStagedExerciseCount(0);
  };

  const handleStartWorkout = async () => {
    await startWorkout();
    onNavigate?.('workout');
  };

  const deleteTemplate = async (id: number) => {
    await db.templates.delete(id);
    setTemplates(prev => prev.filter(t => t.id !== id));
    if (loadedTemplate?.id === id) {
      await clearDraftWorkout();
      setLoadedTemplate(null);
      setStagedExerciseCount(0);
    }
  };

  if (loading) {
    return <div style={{ padding: 20, textAlign: 'center', color: 'var(--muted)' }}>Loading…</div>;
  }

  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const lastWorkoutDay = recentWorkout ? days[getTrainingDate(recentWorkout.startedAt).getUTCDay()] : '';
  const lastWorkoutDate = recentWorkout ? formatTrainingDate(recentWorkout.startedAt) : '';

  return (
    <div style={{ padding: '20px 16px', paddingBottom: 80 }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 24 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 32, fontWeight: 800, letterSpacing: '.02em', marginBottom: 4, lineHeight: 1.05 }}>
            GAIN<span style={{ color: 'var(--accent)' }}>Z</span>
          </h1>
          {recentWorkout && (
            <div style={{ fontSize: 13, color: 'var(--muted)' }}>
              Last workout: {lastWorkoutDay} {lastWorkoutDate}
            </div>
          )}
          {recentWorkout?.note && (
            <div className="workout-note-preview" title={recentWorkout.note}>
              <span className="workout-note-preview-dot" aria-hidden="true">•</span>
              {recentWorkout.note}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setShowGoals(true)}
          style={{
            flexShrink: 0,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            minHeight: 40,
            padding: '8px 14px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent-dim)',
            color: 'var(--accent)',
            border: '1px solid var(--border)',
            fontSize: 14,
            fontWeight: 600,
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="12" r="5" />
            <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
          </svg>
          Goals
        </button>
      </div>
      {showGoals && <GoalsDialog todayKey={todayKey} onClose={() => setShowGoals(false)} />}

      {/* Start / Continue / Load Template */}
      {activeWorkout ? (
        <button onClick={() => onNavigate?.('workout')} style={{
          width: '100%', padding: '16px 0', borderRadius: 'var(--radius)',
          background: 'var(--gain-dim)', color: 'var(--gain)',
          marginBottom: 16, border: '2px solid var(--gain)',
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
        }}>
          <span style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.08em' }}>
            WORKOUT ACTIVE
          </span>
          <WorkoutTimer startedAt={activeWorkout.startedAt} />
        </button>
      ) : (loadedTemplate || stagedExerciseCount > 0) ? (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 4 }}>
            {loadedTemplate ? 'Loaded template' : 'Staged workout'}
          </div>
          <div style={{
            padding: '10px 14px', borderRadius: 'var(--radius-sm)', background: 'var(--accent-dim)',
            color: 'var(--accent)', fontSize: 14, fontWeight: 600, marginBottom: 10,
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          }}>
            <span>
              {loadedTemplate
                ? loadedTemplate.name
                : `${stagedExerciseCount} exercise${stagedExerciseCount !== 1 ? 's' : ''} ready`}
            </span>
            <button
              aria-label="Clear loaded workout"
              onClick={handleClearLoadedDraft}
              style={{ color: 'var(--muted)', fontSize: 16, padding: '2px 6px' }}
            >✕</button>
          </div>
          <button onClick={handleStartWorkout} style={{
            width: '100%', padding: '20px 0', borderRadius: 'var(--radius)',
            background: 'var(--accent)', color: 'var(--on-accent)',
            fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 700, letterSpacing: '.02em',
          }}>
            START WORKOUT
          </button>
        </div>
      ) : (
        <button onClick={() => setShowTemplates(true)} style={{
          width: '100%', padding: '20px 0', borderRadius: 'var(--radius)',
          background: 'var(--accent)', color: 'var(--on-accent)',
          fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 700, letterSpacing: '.02em', marginBottom: 16,
        }}>
          LOAD TEMPLATE
        </button>
      )}

      {/* Template list modal */}
      {showTemplates && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1100, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', background: 'rgba(0,0,0,.5)' }}
          onClick={() => setShowTemplates(false)}>
          <div style={{
            background: 'var(--surface)', borderRadius: 'var(--radius) var(--radius) 0 0',
            padding: '20px 16px 32px', maxWidth: 480, width: '100%', maxHeight: '60vh', overflowY: 'auto',
          }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 18 }}>Templates</h3>
              <button onClick={() => setShowTemplates(false)} style={{ fontSize: 22 }}>✕</button>
            </div>
            <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 12 }}>Tap to load. Hold a template to edit it.</p>
            {missingRoutineFavorites.length > 0 && (
              <details style={{ marginBottom: 16, color: 'var(--muted)', fontSize: 12 }}>
                <summary>Heart these exercises in Profile to add your five routine templates</summary>
                <ul style={{ paddingLeft: 20, marginTop: 8 }}>
                  {missingRoutineFavorites.map(name => <li key={name}>{name}</li>)}
                </ul>
              </details>
            )}
            {templates.length === 0 ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted)' }}>
                No templates yet. Create one below or save a workout from History.
              </div>
            ) : (
              templates.map(t => (
                <div key={t.id} style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  padding: '12px 14px', borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface-2)', marginBottom: 8,
                }}>
                  <HoldToEditButton onEdit={() => setTemplateEditor(t)} onClick={() => handleLoadTemplate(t)} style={{
                    flex: 1, textAlign: 'left', color: 'var(--text)', fontSize: 14, fontWeight: 500,
                  }}>
                    {t.name}
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                      {t.exerciseIds.length} exercise{t.exerciseIds.length !== 1 ? 's' : ''}
                      {t.lastUsedAt ? ` · last used ${formatTrainingDate(t.lastUsedAt)}` : ''}
                    </div>
                  </HoldToEditButton>
                  <button aria-label={`Delete template ${t.name}`} onClick={() => deleteTemplate(t.id!)} style={{
                    color: 'var(--loss)', fontSize: 14, padding: '4px 8px',
                  }}>🗑</button>
                </div>
              ))
            )}
            <button type="button" onClick={() => setTemplateEditor(null)} style={{
              width: '100%', minHeight: 46, marginTop: 8, borderRadius: 'var(--radius-sm)',
              background: 'var(--accent-dim)', color: 'var(--accent)', fontSize: 14, fontWeight: 600,
            }}>+ New Template</button>
          </div>
        </div>
      )}

      {templateEditor !== undefined && (
        <TemplateEditor template={templateEditor ?? undefined}
          onClose={() => setTemplateEditor(undefined)}
          onSaved={saved => {
            setTemplates(current => current.some(item => item.id === saved.id)
              ? current.map(item => item.id === saved.id ? saved : item) : [...current, saved]);
            setLoadedTemplate(current => current?.id === saved.id ? saved : current);
            setTemplateEditor(undefined);
          }} />
      )}

      {/* This Week */}
      <div style={{ background: 'var(--surface)', borderRadius: 'var(--radius)', padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 10 }}>
          This Week
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <span className="num" style={{ fontSize: 28, fontWeight: 700 }}>{weekCount}</span>
            <span style={{ fontSize: 14, color: 'var(--muted)', marginLeft: 6 }}>
              workout{weekCount !== 1 ? 's' : ''}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {weekDots.map((dot, i) => (
              <div key={i} style={{ textAlign: 'center' }}>
                <div style={{
                  width: 28, height: 28, borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 12, fontWeight: 600,
                  background: dot.trained ? 'var(--accent)' : dot.isToday ? 'var(--accent-dim)' : 'var(--surface-2)',
                  color: dot.trained ? 'var(--on-accent)' : 'var(--muted)',
                  border: dot.isToday && !dot.trained ? '2px solid var(--accent)' : 'none',
                }}>
                  {dot.day}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* This Month */}
      <div style={{ background: 'var(--surface)', borderRadius: 'var(--radius)', padding: 16, marginBottom: 12 }}>
        <div style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 4 }}>
          This Month
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div>
            <span className="num" style={{ fontSize: 28, fontWeight: 700 }}>{monthCount}</span>
            <span style={{ fontSize: 14, color: 'var(--muted)', marginLeft: 6 }}>
              workout{monthCount !== 1 ? 's' : ''}
            </span>
          </div>
          {monthChart}
        </div>
      </div>

      {/* Bodyweight */}
      {bodyweight && (
        <div style={{ background: 'var(--surface)', borderRadius: 'var(--radius)', padding: 16, marginBottom: 12 }}>
          <div style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 4 }}>
            Bodyweight
          </div>
          <span className="num" style={{ fontSize: 24, fontWeight: 700 }}>{bodyweight.kg.toFixed(1)} kg</span>
          <span style={{ fontSize: 12, color: 'var(--muted)', marginLeft: 8 }}>
            {new Date(bodyweight.at).toLocaleDateString()}
          </span>
        </div>
      )}

      {/* Personal Bests */}
      {recentPBs.length > 0 && (
        <div style={{ background: 'var(--surface)', borderRadius: 'var(--radius)', padding: 16, marginBottom: 12 }}>
          <div style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 10 }}>
            Personal Bests
          </div>
          {recentPBs.map((pb, i) => (
            <div key={i} style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              padding: '8px 0', borderBottom: i < recentPBs.length - 1 ? '1px solid var(--border)' : 'none',
            }}>
              <span style={{ fontSize: 14 }}>{pb.exercise.name}</span>
              <span className="num" style={{ fontSize: 16, fontWeight: 700, color: 'var(--gain)' }}>
                {pb.weight.toFixed(2)} kg
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function WorkoutTimer({ startedAt }: { startedAt: number }) {
  const [elapsed, setElapsed] = useState(Date.now() - startedAt);
  useEffect(() => {
    const id = setInterval(() => setElapsed(Date.now() - startedAt), 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  const s = Math.floor(elapsed / 1000) % 60;
  const m = Math.floor(elapsed / 60000) % 60;
  const h = Math.floor(elapsed / 3600000);
  return (
    <span style={{ fontFamily: 'var(--font-display)', fontVariantNumeric: 'tabular-nums', fontSize: 22, fontWeight: 700 }}>
      {h > 0 ? `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s` :
       m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`}
    </span>
  );
}
