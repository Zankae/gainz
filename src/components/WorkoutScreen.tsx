import { useState, useEffect, useLayoutEffect, useCallback, useRef, useId } from 'react';
import {
  db,
  addExerciseToWorkout,
  removeExerciseFromWorkout,
  addSetToWorkoutExercise,
  deleteSetFromWorkout,
  copyLastTimeSets,
  getActiveWorkout,
  getDraftWorkout,
  saveDraftWorkout,
  clearDraftWorkout,
  updateActiveWorkoutNote,
  normalizeWorkoutNote,
  startWorkout,
  finishWorkout,
  abandonActiveWorkout,
  lastPerformance,
  type Exercise,
  type Workout,
  type SetEntry,
  type DraftExercise,
  type Template,
} from '../gainz-db';
import StepperInput from './StepperInput';
import ExercisePicker from './ExercisePicker';
import RestTimer from './RestTimer';
import ConfirmDialog from './ConfirmDialog';
import { formatTrainingDate, formatWorkoutTime } from '../training-day';
import { ensureRoutineTemplates } from '../routine-templates';
import { applyTemplateToActiveWorkout, mergeTemplateIntoDraftExercises, templateExercises } from '../templates';
import { countWorkoutSets, formatActiveWorkoutSets } from '../workouts';
import './WorkoutNote.css';

interface LocalSet {
  id?: number;
  weightKg: number;
  reps: number;
}

interface LocalExercise {
  exerciseId: number;
  exercise: Exercise;
  weId?: number;  // workoutExerciseId for direct DB access
  sets: LocalSet[];
  lastTime: SetEntry[] | null;
  lastTimeLoading: boolean;
}

interface WorkoutScreenProps {
  autoStart?: boolean;
  onAutoStartConsumed?: () => void;
}

export default function WorkoutScreen({ autoStart = false, onAutoStartConsumed }: WorkoutScreenProps) {
  const noteId = useId();
  const [workout, setWorkout] = useState<Workout | null>(null);
  const [exercises, setExercises] = useState<LocalExercise[]>([]);
  const [note, setNote] = useState('');
  const [showPicker, setShowPicker] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [applyingTemplate, setApplyingTemplate] = useState(false);
  const [confirm, setConfirm] = useState<{ title: string; message: string; confirmLabel?: string; onConfirm: () => void; destructive?: boolean } | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [summaryData, setSummaryData] = useState<{ startedAt: number; endedAt: number; setCount: number; note?: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const noteRef = useRef('');
  const exercisesRef = useRef<LocalExercise[]>([]);
  exercisesRef.current = exercises;
  const applyingTemplateRef = useRef(false);
  const noteTextareaRef = useRef<HTMLTextAreaElement>(null);

  // --- Load state on mount ---
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (autoStart) {
        await startWorkout();
        if (cancelled) return;
        onAutoStartConsumed?.();
      }
      const active = await getActiveWorkout();
      if (cancelled) return;
      if (active) {
        setWorkout(active);
        const activeNote = active.note ?? '';
        noteRef.current = activeNote;
        setNote(activeNote);
        await loadWorkoutExercises(active.id!);
      } else {
        const draft = await getDraftWorkout();
        if (cancelled) return;
        if (draft) {
          const draftNote = draft.note ?? '';
          noteRef.current = draftNote;
          setNote(draftNote);
          await loadDraft(draft);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [autoStart, onAutoStartConsumed]);

  useLayoutEffect(() => {
    const el = noteTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [note]);

  // --- Timer for active workouts ---
  useEffect(() => {
    if (workout && workout.endedAt === 0) {
      const update = () => setElapsed(Date.now() - workout.startedAt);
      update();
      timerRef.current = setInterval(update, 1000);
      return () => { if (timerRef.current) clearInterval(timerRef.current); };
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
      setElapsed(0);
    }
  }, [workout]);

  const loadWorkoutExercises = async (workoutId: number) => {
    const wes = (await db.workoutExercises.where('workoutId').equals(workoutId).toArray())
      .sort((a, b) => a.order - b.order || (a.id ?? 0) - (b.id ?? 0));
    const loaded: LocalExercise[] = [];
    for (const we of wes) {
      const exercise = await db.exercises.get(we.exerciseId);
      if (!exercise) continue;
      const sets = (await db.sets.where('workoutExerciseId').equals(we.id!).toArray())
        .sort((a, b) => a.order - b.order || (a.id ?? 0) - (b.id ?? 0));
      const last = await lastPerformance(we.exerciseId, workoutId);
      loaded.push({
        exerciseId: we.exerciseId,
        exercise,
        weId: we.id,
        sets: sets.map(s => ({ id: s.id, weightKg: s.weightKg, reps: s.reps })),
        lastTime: last.length ? last : null,
        lastTimeLoading: false,
      });
    }
    setExercises(loaded);
  };

  const loadDraft = async (draft: { exercises: DraftExercise[] }) => {
    const loaded: LocalExercise[] = [];
    for (const de of draft.exercises) {
      const exercise = await db.exercises.get(de.exerciseId);
      if (!exercise) continue;
      const last = await lastPerformance(de.exerciseId);
      loaded.push({
        exerciseId: de.exerciseId,
        exercise,
        sets: de.sets.map(s => ({ weightKg: s.weightKg, reps: s.reps })),
        lastTime: last.length ? last : null,
        lastTimeLoading: false,
      });
    }
    setExercises(loaded);
  };

  // --- Persist draft after every edit (when no active workout) ---
  const persistDraftIfNeeded = useCallback(async (exs: LocalExercise[], noteValue: string = noteRef.current) => {
    if (workout) return; // Active workout — sets & note are written to DB directly
    if (exs.length === 0 && !noteValue.trim()) {
      await clearDraftWorkout();
      return;
    }
    const draft = {
      exercises: exs.map(e => ({
        exerciseId: e.exerciseId,
        sets: e.sets.map(s => ({ weightKg: s.weightKg, reps: s.reps })),
      })),
      ...(noteValue.trim() ? { note: noteValue } : {}),
    };
    await saveDraftWorkout(draft);
  }, [workout]);

  const handleNoteChange = (value: string) => {
    noteRef.current = value;
    setNote(value);
    if (workout && workout.endedAt === 0 && workout.id !== undefined) {
      void updateActiveWorkoutNote(workout.id, value);
    } else {
      void persistDraftIfNeeded(exercisesRef.current, value);
    }
  };

  // --- Exercise operations ---
  const addExercise = async (exercise: Exercise) => {
    const last = await lastPerformance(exercise.id!, workout?.id);
    const newEx: LocalExercise = {
      exerciseId: exercise.id!,
      exercise,
      sets: [{ weightKg: 0, reps: 0 }],
      lastTime: last.length ? last : null,
      lastTimeLoading: false,
    };

    if (workout && workout.endedAt === 0) {
      // Active workout — persist to DB immediately using max(order)+1
      const { workoutExercise, initialSet } = await addExerciseToWorkout(workout.id!, exercise.id!);
      newEx.sets[0].id = initialSet.id;
      newEx.weId = workoutExercise.id;
      setExercises(current => [...current, newEx]);
    } else {
      const newExs = [...exercises, newEx];
      setExercises(newExs);
      await persistDraftIfNeeded(newExs);
    }

    setShowPicker(false);
  };

  const openTemplatePicker = async () => {
    setShowTemplates(true);
    setTemplatesLoading(true);
    try {
      await ensureRoutineTemplates();
      setTemplates(await db.templates.toArray());
    } finally {
      setTemplatesLoading(false);
    }
  };

  const handleLoadTemplate = async (template: Template) => {
    if (applyingTemplateRef.current) return;
    applyingTemplateRef.current = true;
    setApplyingTemplate(true);
    try {
      if (workout && workout.endedAt === 0 && workout.id !== undefined) {
        const { added, lastUsedAt } = await applyTemplateToActiveWorkout(workout.id, template);
        const newLocal: LocalExercise[] = [];
        for (const item of added) {
          const last = await lastPerformance(item.exercise.id!, workout.id);
          newLocal.push({
            exerciseId: item.exercise.id!,
            exercise: item.exercise,
            weId: item.workoutExercise.id,
            sets: item.sets.map(s => ({ id: s.id, weightKg: s.weightKg, reps: s.reps })),
            lastTime: last.length ? last : null,
            lastTimeLoading: false,
          });
        }
        if (newLocal.length > 0) {
          setExercises(current => {
            const existingIds = new Set(current.map(ex => ex.exerciseId));
            const fresh = newLocal.filter(item => !existingIds.has(item.exerciseId));
            return fresh.length ? [...current, ...fresh] : current;
          });
        }
        setTemplates(prev => prev.map(t => t.id === template.id ? { ...t, lastUsedAt } : t));
      } else {
        const currentDraft: DraftExercise[] = exercisesRef.current.map(e => ({
          exerciseId: e.exerciseId,
          sets: e.sets.map(s => ({ weightKg: s.weightKg, reps: s.reps })),
        }));
        const { added } = mergeTemplateIntoDraftExercises(currentDraft, template);
        const newLocal: LocalExercise[] = [];
        for (const item of added) {
          const exercise = await db.exercises.get(item.exerciseId);
          if (!exercise) continue;
          const last = await lastPerformance(item.exerciseId);
          newLocal.push({
            exerciseId: item.exerciseId,
            exercise,
            sets: item.sets.map(s => ({ weightKg: s.weightKg, reps: s.reps })),
            lastTime: last.length ? last : null,
            lastTimeLoading: false,
          });
        }
        if (newLocal.length > 0) {
          const existingIds = new Set(exercisesRef.current.map(ex => ex.exerciseId));
          const fresh = newLocal.filter(item => !existingIds.has(item.exerciseId));
          if (fresh.length > 0) {
            const merged = [...exercisesRef.current, ...fresh];
            setExercises(merged);
            await persistDraftIfNeeded(merged);
          }
        }
        if (template.id !== undefined) {
          const lastUsedAt = Date.now();
          await db.templates.update(template.id, { lastUsedAt });
          setTemplates(prev => prev.map(t => t.id === template.id ? { ...t, lastUsedAt } : t));
        }
      }
      setShowTemplates(false);
    } catch (err) {
      setShowTemplates(false);
      setConfirm({
        title: 'Could not load template',
        message: err instanceof Error ? err.message : 'Please try again.',
        confirmLabel: 'OK',
        destructive: false,
        onConfirm: () => setConfirm(null),
      });
    } finally {
      applyingTemplateRef.current = false;
      setApplyingTemplate(false);
    }
  };

  const removeExercise = (index: number) => {
    const target = exercises[index];
    if (!target) return;
    setConfirm({
      title: 'Remove Exercise',
      message: `Remove ${target.exercise.name} from this workout?`,
      destructive: true,
      onConfirm: async () => {
        setConfirm(null);

        // If active workout, delete from DB and re-index remaining sibling exercises
        if (workout && target.weId !== undefined) {
          const removedWeId = target.weId;
          setExercises(current => current.filter(ex => ex.weId !== removedWeId));
          await removeExerciseFromWorkout(removedWeId);
        } else {
          const newExs = exercises.filter((_, i) => i !== index);
          setExercises(newExs);
          await persistDraftIfNeeded(newExs);
        }
      },
    });
  };

  const updateSet = async (exIndex: number, setIndex: number, field: 'weightKg' | 'reps', value: number) => {
    const targetEx = exercises[exIndex];
    const targetSet = targetEx?.sets[setIndex];
    if (!targetEx || !targetSet) return;

    // If active workout, persist to DB
    if (workout && targetSet.id !== undefined) {
      const targetWeId = targetEx.weId;
      const setId = targetSet.id;
      setExercises(current => current.map(ex =>
        ex.weId === targetWeId
          ? { ...ex, sets: ex.sets.map(s => s.id === setId ? { ...s, [field]: value } : s) }
          : ex,
      ));
      await db.sets.update(setId, { [field]: value });
    } else {
      const newExs = exercises.map((ex, i) =>
        i === exIndex
          ? { ...ex, sets: ex.sets.map((s, j) => j === setIndex ? { ...s, [field]: value } : s) }
          : ex,
      );
      setExercises(newExs);
      await persistDraftIfNeeded(newExs);
    }
  };

  const addSet = async (exIndex: number) => {
    const targetEx = exercises[exIndex];
    if (!targetEx) return;
    const prevSets = targetEx.sets;
    const lastSet = prevSets[prevSets.length - 1];
    const newSet: LocalSet = { weightKg: lastSet.weightKg, reps: lastSet.reps };

    if (workout) {
      // Use stored workoutExerciseId for reliable transactional DB access
      const weId = targetEx.weId;
      if (weId !== undefined) {
        const added = await addSetToWorkoutExercise(weId, newSet);
        newSet.id = added.id;
        setExercises(current => current.map(ex =>
          ex.weId === weId ? { ...ex, sets: [...ex.sets, newSet] } : ex,
        ));
      }
      return;
    }

    const newExs = exercises.map((ex, i) =>
      i === exIndex ? { ...ex, sets: [...ex.sets, newSet] } : ex,
    );
    setExercises(newExs);
    await persistDraftIfNeeded(newExs);
  };

  const deleteSet = async (exIndex: number, setIndex: number) => {
    const ex = exercises[exIndex];
    if (!ex || ex.sets.length <= 1) return; // Must keep at least one set
    const removed = ex.sets[setIndex];
    if (!removed) return;

    if (workout && removed.id !== undefined) {
      const targetWeId = ex.weId;
      const removedId = removed.id;
      setExercises(current => current.map(item =>
        item.weId === targetWeId
          ? { ...item, sets: item.sets.filter(s => s.id !== removedId) }
          : item,
      ));
      await deleteSetFromWorkout(removedId);
    } else if (!workout) {
      const newExs = exercises.map((item, i) =>
        i === exIndex ? { ...item, sets: item.sets.filter((_, j) => j !== setIndex) } : item,
      );
      setExercises(newExs);
      await persistDraftIfNeeded(newExs);
    }
  };

  const useLastTime = async (exIndex: number) => {
    const ex = exercises[exIndex];
    if (!ex.lastTime?.length) return;
    try {
      if (workout) {
        if (ex.weId === undefined) return;
        const sets = await copyLastTimeSets(ex.weId, ex.lastTime);
        setExercises(current => current.map(item => item.weId === ex.weId ? { ...item, sets } : item));
      } else {
        const sets = ex.lastTime.map(({ weightKg, reps }) => ({ weightKg, reps }));
        const newExs = exercises.map((item, index) => index === exIndex ? { ...item, sets } : item);
        setExercises(newExs);
        await persistDraftIfNeeded(newExs);
      }
    } catch (err) {
      setConfirm({
        title: 'Could not save sets',
        message: err instanceof Error ? err.message : 'Please try again.',
        onConfirm: () => setConfirm(null),
      });
    }
  };

  // --- Start workout ---
  const handleStart = async () => {
    if (exercises.length === 0) return;
    // Convert current exercises to draft, then start
    const draftExercises = exercises.map(e => ({
      exerciseId: e.exerciseId,
      sets: e.sets.map(s => ({ weightKg: s.weightKg, reps: s.reps })),
    }));
    const draft = {
      exercises: draftExercises,
      ...(noteRef.current.trim() ? { note: noteRef.current } : {}),
      updatedAt: Date.now(),
    };
    await saveDraftWorkout(draft);
    const workoutId = await startWorkout(draft);
    const w = await db.workouts.get(workoutId);
    if (w) {
      setWorkout(w);
      const activeNote = w.note ?? '';
      noteRef.current = activeNote;
      setNote(activeNote);
      await loadWorkoutExercises(workoutId);
    }
  };

  // --- Finish workout ---
  const handleFinish = async () => {
    if (!workout) return;
    // Check if there are any real sets
    const allSets = await db.sets.where('workoutId').equals(workout.id!).toArray();
    const hasRealSets = allSets.some(s => s.reps > 0);

    if (!hasRealSets) {
      setConfirm({
        title: 'End Workout',
        message: 'No completed sets logged. Discard this active workout?',
        confirmLabel: 'End Workout',
        destructive: true,
        onConfirm: async () => {
          await abandonActiveWorkout(workout.id!);
          setWorkout(null);
          setExercises([]);
          noteRef.current = '';
          setNote('');
          setConfirm(null);
        },
      });
      return;
    }

    try {
      const currentNote = noteRef.current;
      const savedNote = normalizeWorkoutNote(currentNote);
      await finishWorkout(workout.id!, currentNote);
      const endedAt = Date.now();
      const completedSets = allSets.filter(s => s.reps > 0).length;
      setSummaryData({ startedAt: workout.startedAt, endedAt, setCount: completedSets, note: savedNote });
      setShowSummary(true);
      setWorkout(null);
      setExercises([]);
      noteRef.current = '';
      setNote('');
    } catch (err) {
      setConfirm({
        title: 'Cannot Finish',
        message: err instanceof Error ? err.message : 'Something went wrong',
        confirmLabel: 'OK',
        destructive: false,
        onConfirm: () => setConfirm(null),
      });
    }
  };

  // --- Format duration ---
  const formatDuration = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h}h ${m}m ${s}s`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  };

  const isRunning = !!workout && workout.endedAt === 0;
  const activeSetCounts = countWorkoutSets(exercises);

  return (
    <div style={{ paddingBottom: 80 }}>
      {/* Start / Finish bar */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        padding: '12px 16px',
        borderBottom: '1px solid var(--border)',
      }}>
        <div>
          <div
            className={isRunning ? 'num' : undefined}
            style={{ fontFamily: 'var(--font-display)', fontSize: 18, fontWeight: 600, lineHeight: 1.2 }}
          >
            {isRunning ? formatDuration(elapsed) : 'Not started'}
          </div>
          {isRunning && (
            <div
              className="num"
              aria-label={
                activeSetCounts.completedSets < activeSetCounts.totalSets
                  ? `${activeSetCounts.completedSets} logged of ${activeSetCounts.totalSets} total sets`
                  : `${activeSetCounts.totalSets} ${activeSetCounts.totalSets === 1 ? 'set' : 'sets'} in workout`
              }
              style={{
                fontSize: 14,
                fontWeight: 600,
                color: 'var(--accent)',
                marginTop: 2,
                lineHeight: 1.2,
              }}
            >
              {formatActiveWorkoutSets(activeSetCounts)}
            </div>
          )}
        </div>
        {isRunning ? (
          <button
            onClick={handleFinish}
            style={{
              padding: '10px 24px',
              borderRadius: 'var(--radius)',
              background: 'var(--gain)',
              color: 'var(--on-gain)',
              fontFamily: 'var(--font-display)',
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: '.02em',
            }}
          >
            FINISH ✓
          </button>
        ) : (
          <button
            onClick={handleStart}
            disabled={exercises.length === 0}
            style={{
              padding: '10px 24px',
              borderRadius: 'var(--radius)',
              background: 'var(--accent)',
              color: 'var(--on-accent)',
              fontFamily: 'var(--font-display)',
              fontSize: 16,
              fontWeight: 700,
              letterSpacing: '.02em',
            }}
          >
            START ▶
          </button>
        )}
      </div>

      {/* Workout note */}
      <div className="workout-note-section">
        <div className="workout-note-header">
          <label htmlFor={noteId} className="workout-note-label">
            Workout Note
          </label>
          {note.trim().length > 0 && (
            <button
              type="button"
              className="workout-note-clear"
              onClick={() => handleNoteChange('')}
              aria-label="Clear workout note"
            >
              Clear
            </button>
          )}
        </div>
        <textarea
          ref={noteTextareaRef}
          id={noteId}
          className="workout-note-input"
          rows={1}
          placeholder="How did the workout go?"
          value={note}
          onChange={e => handleNoteChange(e.target.value)}
        />
      </div>

      <RestTimer />

      {/* Exercises */}
      <div style={{ padding: '8px 0' }}>
        {exercises.map((ex, exIndex) => (
          <div
            key={ex.weId ?? `${ex.exerciseId}-${exIndex}`}
            style={{
              margin: '0 12px 12px',
              borderRadius: 'var(--radius)',
              background: 'var(--surface)',
              overflow: 'hidden',
            }}
          >
            {/* Exercise header */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '12px 14px 8px',
            }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 600 }}>{ex.exercise.name}</div>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 1 }}>
                  {ex.exercise.group}
                  {ex.exercise.perHand ? ' · kg each' : ' · kg total'}
                </div>
              </div>
              <button
                onClick={() => removeExercise(exIndex)}
                style={{ fontSize: 18, color: 'var(--loss)', padding: 4 }}
              >
                ✕
              </button>
            </div>

            {/* Last Time strip */}
            {ex.lastTime && ex.lastTime.length > 0 && (
              <div style={{
                margin: '0 14px 10px',
                padding: '8px 10px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface-2)',
              }}>
                <div style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 4 }}>
                  Last time
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {ex.lastTime.map((s, i) => (
                    <span key={i} style={{ fontSize: 12, color: 'var(--text)' }}>
                      {s.weightKg.toFixed(2)} × {s.reps}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Sets */}
            {ex.sets.map((set, setIndex) => (
              <div
                key={set.id ?? setIndex}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 14px',
                  gap: 8,
                }}
              >
                <span style={{ fontSize: 12, color: 'var(--muted)', minWidth: 36, fontFamily: 'var(--font-display)' }}>
                  SET {setIndex + 1}
                </span>
                <StepperInput
                  mode="weight"
                  value={set.weightKg}
                  onChange={(v) => updateSet(exIndex, setIndex, 'weightKg', v)}
                />
                <StepperInput
                  mode="reps"
                  value={set.reps}
                  onChange={(v) => updateSet(exIndex, setIndex, 'reps', v)}
                />
                <button
                  onClick={() => deleteSet(exIndex, setIndex)}
                  disabled={ex.sets.length <= 1}
                  style={{
                    fontSize: 16,
                    color: 'var(--loss)',
                    padding: 4,
                    opacity: ex.sets.length <= 1 ? 0.2 : 1,
                  }}
                >
                  🗑
                </button>
              </div>
            ))}

            {/* Set actions */}
            <div style={{
              display: 'flex',
              gap: 8,
              padding: '8px 14px 12px',
              borderTop: '1px solid var(--border)',
            }}>
              <button
                onClick={() => addSet(exIndex)}
                style={{
                  flex: 1,
                  padding: '8px 0',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--accent-dim)',
                  color: 'var(--accent)',
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                + Add Set
              </button>
              <button
                onClick={() => useLastTime(exIndex)}
                disabled={!ex.lastTime?.length}
                style={{
                  flex: 1,
                  padding: '8px 0',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface-2)',
                  color: ex.lastTime?.length ? 'var(--text)' : 'var(--muted)',
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                Use Last Time
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Add Exercise & Load Template buttons */}
      {exercises.length === 0 && !isRunning && (
        <div style={{ padding: 32, textAlign: 'center', color: 'var(--muted)' }}>
          <div style={{ fontSize: 14, marginBottom: 8 }}>
            Add exercises or load a template to get started
          </div>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, margin: '0 12px 24px' }}>
        <button
          type="button"
          onClick={() => setShowPicker(true)}
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '14px 8px',
            borderRadius: 'var(--radius)',
            border: '2px dashed var(--border)',
            color: 'var(--muted)',
            fontSize: 15,
            fontWeight: 600,
          }}
        >
          + Add Exercise
        </button>
        <button
          type="button"
          onClick={() => void openTemplatePicker()}
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            padding: '14px 8px',
            borderRadius: 'var(--radius)',
            background: 'var(--accent-dim)',
            color: 'var(--accent)',
            fontSize: 15,
            fontWeight: 600,
          }}
        >
          Load Template
        </button>
      </div>

      {/* Exercise Picker */}
      {showPicker && (
        <ExercisePicker
          open={showPicker}
          onClose={() => setShowPicker(false)}
          onSelect={addExercise}
          onExerciseUpdated={exercise => setExercises(current => current.map(item =>
            item.exerciseId === exercise.id ? { ...item, exercise } : item,
          ))}
          selectedIds={new Set(exercises.map(e => e.exerciseId))}
        />
      )}

      {/* Template Picker */}
      {showTemplates && (() => {
        const currentExerciseIds = new Set(exercises.map(e => e.exerciseId));
        return (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1100,
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
              background: 'rgba(0,0,0,.5)',
            }}
            onClick={() => { if (!applyingTemplate) setShowTemplates(false); }}
          >
            <div
              style={{
                background: 'var(--surface)',
                borderRadius: 'var(--radius) var(--radius) 0 0',
                padding: '20px 16px calc(32px + env(safe-area-inset-bottom, 0px))',
                maxWidth: 480,
                width: '100%',
                maxHeight: '65vh',
                overflowY: 'auto',
              }}
              onClick={e => e.stopPropagation()}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 18 }}>Load Template</h3>
                <button
                  type="button"
                  aria-label="Close templates"
                  disabled={applyingTemplate}
                  onClick={() => setShowTemplates(false)}
                  style={{ fontSize: 22 }}
                >
                  ✕
                </button>
              </div>
              <p style={{ color: 'var(--muted)', fontSize: 12, marginBottom: 12 }}>
                {exercises.length > 0
                  ? 'Tap a template to add its missing exercises. Exercises already in this workout are skipped.'
                  : 'Tap a template to load its exercises into this workout.'}
              </p>
              {templatesLoading ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted)', fontSize: 14 }}>
                  Loading templates…
                </div>
              ) : templates.length === 0 ? (
                <div style={{ padding: 24, textAlign: 'center', color: 'var(--muted)', fontSize: 14 }}>
                  No templates yet. Create one from Home or save a workout from History.
                </div>
              ) : (
                templates.map(t => {
                  const planned = templateExercises(t);
                  const existingCount = planned.filter(ex => currentExerciseIds.has(ex.exerciseId)).length;
                  const toAddCount = planned.length - existingCount;
                  const subtitle = planned.length === 0
                    ? 'No exercises'
                    : toAddCount === 0
                      ? `All ${planned.length} exercise${planned.length !== 1 ? 's' : ''} already in workout`
                      : existingCount > 0
                        ? `Adds ${toAddCount} new · skips ${existingCount} already in workout`
                        : `${planned.length} exercise${planned.length !== 1 ? 's' : ''}${t.lastUsedAt ? ` · last used ${formatTrainingDate(t.lastUsedAt)}` : ''}`;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      disabled={applyingTemplate || toAddCount === 0}
                      onClick={() => void handleLoadTemplate(t)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '12px 14px',
                        borderRadius: 'var(--radius-sm)',
                        background: 'var(--surface-2)',
                        color: 'var(--text)',
                        marginBottom: 8,
                        fontSize: 14,
                        fontWeight: 500,
                      }}
                    >
                      {t.name}
                      <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                        {subtitle}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        );
      })()}

      {/* Confirm Dialog */}
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title || ''}
        message={confirm?.message || ''}
        confirmLabel={confirm?.confirmLabel ?? (confirm?.destructive ? 'Remove' : 'OK')}
        destructive={confirm?.destructive}
        onConfirm={() => confirm?.onConfirm()}
        onCancel={() => setConfirm(null)}
      />

      {/* Finish Summary */}
      {showSummary && summaryData && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            background: 'rgba(0,0,0,.5)',
          }}
          onClick={() => { setShowSummary(false); setExercises([]); }}
        >
          <div
            style={{
              background: 'var(--surface)',
              borderRadius: 'var(--radius)',
              padding: 24,
              maxWidth: 340,
              width: '100%',
              textAlign: 'center',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 48, marginBottom: 12 }}>💪</div>
            <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 22, marginBottom: 12 }}>
              Workout Complete
            </h3>
            <div style={{ color: 'var(--muted)', fontSize: 14, lineHeight: 1.8 }}>
              <div>
                {formatTrainingDate(summaryData.startedAt)}{' '}
                {formatWorkoutTime(summaryData.startedAt)}
                {' — '}
                {formatWorkoutTime(summaryData.endedAt)}
              </div>
              <div>Duration: {formatDuration(summaryData.endedAt - summaryData.startedAt)}</div>
              <div>{summaryData.setCount} completed sets</div>
            </div>
            {summaryData.note && (
              <div className="workout-note-display" style={{ marginTop: 14, marginBottom: 0 }}>
                <div className="workout-note-display-label">Workout Note</div>
                <div className="workout-note-display-text">{summaryData.note}</div>
              </div>
            )}
            <button
              onClick={() => { setShowSummary(false); setExercises([]); }}
              style={{
                marginTop: 20,
                padding: '12px 32px',
                borderRadius: 'var(--radius)',
                background: 'var(--accent)',
                color: 'var(--on-accent)',
                fontSize: 16,
                fontWeight: 600,
              }}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}


