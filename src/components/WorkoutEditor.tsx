import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { getActiveWorkout, normalizeReps, normalizeWeight, type Exercise, type Workout } from '../gainz-db';
import {
  continueFinishedWorkout,
  deleteFinishedWorkout,
  loadWorkoutForEdit,
  resolveEditedWorkoutTimes,
  saveEditedWorkout,
  toWorkoutDateInput,
  toWorkoutTimeInput,
} from '../workouts';
import ConfirmDialog from './ConfirmDialog';
import ExercisePicker from './ExercisePicker';
import './TemplateEditor.css';
import './WorkoutEditor.css';

interface EditableSet {
  weight: string;
  reps: string;
}

interface EditableExercise {
  key: string;
  exerciseId: number;
  exercise?: Exercise;
  sets: EditableSet[];
}

interface WorkoutEditorProps {
  workoutId: number;
  onClose: () => void;
  onSaved: (workout: Workout) => void;
  onDeleted: (workoutId: number) => void;
  onContinued: (workout: Workout) => void;
  onExerciseUpdated?: () => void;
}

export default function WorkoutEditor({
  workoutId,
  onClose,
  onSaved,
  onDeleted,
  onContinued,
  onExerciseUpdated,
}: WorkoutEditorProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pickerWasOpen = useRef(false);
  const savingRef = useRef(false);
  const nextKeyRef = useRef(0);
  const loadSeqRef = useRef(0);

  const titleId = useId();
  const dateId = useId();
  const startId = useId();
  const endId = useId();
  const noteId = useId();

  const [originalWorkout, setOriginalWorkout] = useState<Workout | null>(null);
  const [dateInput, setDateInput] = useState('');
  const [startInput, setStartInput] = useState('');
  const [endInput, setEndInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [entries, setEntries] = useState<EditableExercise[]>([]);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [continueConfirm, setContinueConfirm] = useState<'resume' | 'overwrite-active' | null>(null);

  const load = async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError('');
    setDirty(false);
    setContinueConfirm(null);
    try {
      const loaded = await loadWorkoutForEdit(workoutId);
      if (loadSeqRef.current !== seq) return;
      setOriginalWorkout(loaded.workout);
      setDateInput(toWorkoutDateInput(loaded.workout.startedAt));
      setStartInput(toWorkoutTimeInput(loaded.workout.startedAt));
      setEndInput(toWorkoutTimeInput(loaded.workout.endedAt));
      setNoteInput(loaded.workout.note ?? '');
      setEntries(loaded.exercises.map(exercise => ({
        key: exercise.key,
        exerciseId: exercise.exerciseId,
        exercise: exercise.exercise,
        sets: exercise.sets.length
          ? exercise.sets.map(set => ({ weight: String(set.weightKg), reps: String(set.reps) }))
          : [{ weight: '', reps: '' }],
      })));
    } catch (cause) {
      if (loadSeqRef.current !== seq) return;
      setLoadError(cause instanceof Error ? cause.message : 'Could not load this workout.');
    } finally {
      if (loadSeqRef.current === seq) setLoading(false);
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    void load();
    return () => {
      loadSeqRef.current += 1;
      dialog.close();
    };
  }, [workoutId]);

  useEffect(() => {
    if (showPicker) pickerRef.current?.querySelector<HTMLButtonElement>('[aria-label="Close exercise picker"]')?.focus();
    else if (pickerWasOpen.current) addButtonRef.current?.focus({ preventScroll: true });
    pickerWasOpen.current = showPicker;
  }, [showPicker]);

  const close = () => {
    if (savingRef.current) return;
    dialogRef.current?.close();
    onClose();
  };

  const updateSets = (index: number, update: (sets: EditableSet[]) => EditableSet[]) => {
    setError('');
    setDirty(true);
    setEntries(current => current.map((entry, i) => i === index ? { ...entry, sets: update(entry.sets) } : entry));
  };

  const moveExercise = (index: number, offset: number) => {
    setError('');
    setDirty(true);
    setEntries(current => {
      const result = [...current];
      [result[index], result[index + offset]] = [result[index + offset], result[index]];
      return result;
    });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (savingRef.current || loading || loadError || !originalWorkout) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const { startedAt, endedAt } = resolveEditedWorkoutTimes(
        originalWorkout,
        dateInput,
        startInput,
        endInput,
      );
      const exercises = entries.map(entry => ({
        exerciseId: entry.exerciseId,
        sets: entry.sets.map((set, index) => {
          const exerciseName = entry.exercise?.name ?? 'Exercise';
          let weightKg: number;
          let reps: number;
          try {
            weightKg = normalizeWeight(set.weight.trim() || '0');
          } catch {
            throw new Error(`${exerciseName}, set ${index + 1}: enter a valid non-negative weight.`);
          }
          if (!set.reps.trim()) {
            throw new Error(`${exerciseName}, set ${index + 1}: enter at least 1 rep (or remove the set).`);
          }
          try {
            reps = normalizeReps(set.reps.trim());
          } catch {
            throw new Error(`${exerciseName}, set ${index + 1}: enter a valid number of reps.`);
          }
          if (reps < 1) {
            throw new Error(`${exerciseName}, set ${index + 1}: enter at least 1 rep (or remove the set).`);
          }
          return { weightKg, reps };
        }),
      }));
      const saved = await saveEditedWorkout(workoutId, { startedAt, endedAt, note: noteInput, exercises });
      dialogRef.current?.close();
      onSaved(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the workout. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setShowDeleteConfirm(false);
    setError('');
    try {
      await deleteFinishedWorkout(workoutId);
      dialogRef.current?.close();
      onDeleted(workoutId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete the workout. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const requestContinue = async () => {
    if (savingRef.current || loading || loadError || !originalWorkout) return;
    setError('');
    try {
      const active = await getActiveWorkout();
      if (active?.id !== undefined && active.id !== workoutId) {
        setContinueConfirm('overwrite-active');
      } else {
        setContinueConfirm('resume');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not check active workout status.');
    }
  };

  const confirmContinue = async () => {
    if (savingRef.current || !continueConfirm) return;
    const discardActive = continueConfirm === 'overwrite-active';
    savingRef.current = true;
    setSaving(true);
    setContinueConfirm(null);
    setError('');
    try {
      const resumed = await continueFinishedWorkout(workoutId, { discardActive });
      dialogRef.current?.close();
      onContinued(resumed);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not continue the workout. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const totalSets = entries.reduce((total, entry) => total + entry.sets.length, 0);

  return (
    <dialog
      ref={dialogRef}
      className="template-editor workout-editor"
      aria-labelledby={titleId}
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (showDeleteConfirm) setShowDeleteConfirm(false);
        else if (continueConfirm) setContinueConfirm(null);
        else if (showPicker) setShowPicker(false);
        else close();
      }}
    >
      <form className="template-editor-layout" onSubmit={save} inert={showPicker || showDeleteConfirm || continueConfirm !== null}>
        <header className="template-editor-header">
          <div>
            <h2 id={titleId}>Edit Workout</h2>
            <p>{entries.length} exercise{entries.length === 1 ? '' : 's'} · {totalSets} set{totalSets === 1 ? '' : 's'}</p>
          </div>
          <button
            type="button"
            className="template-icon-button"
            aria-label="Close workout editor"
            autoFocus
            disabled={saving}
            onClick={close}
          >
            ✕
          </button>
        </header>

        <div className="template-editor-scroll">
          {loading ? (
            <p role="status">Loading workout…</p>
          ) : loadError ? (
            <div role="alert" className="template-editor-error">
              {loadError} <button type="button" onClick={() => void load()}>Retry</button>
            </div>
          ) : (
            <fieldset className="template-editor-fields" disabled={saving}>
              <button
                type="button"
                className="workout-continue-button"
                onClick={() => void requestContinue()}
              >
                <span aria-hidden="true">▶</span>
                Continue Workout
              </button>

              <div className="template-name-card">
                <label htmlFor={dateId}>Date</label>
                <input
                  id={dateId}
                  type="date"
                  value={dateInput}
                  onChange={event => { setError(''); setDirty(true); setDateInput(event.target.value); }}
                  required
                />
                <div className="workout-time-row">
                  <div className="workout-time-field">
                    <label htmlFor={startId}>Start</label>
                    <input
                      id={startId}
                      type="time"
                      value={startInput}
                      onChange={event => { setError(''); setDirty(true); setStartInput(event.target.value); }}
                      required
                    />
                  </div>
                  <div className="workout-time-field">
                    <label htmlFor={endId}>End</label>
                    <input
                      id={endId}
                      type="time"
                      value={endInput}
                      onChange={event => { setError(''); setDirty(true); setEndInput(event.target.value); }}
                      required
                    />
                  </div>
                </div>
                <div className="workout-note-field">
                  <label htmlFor={noteId}>Workout Note</label>
                  <textarea
                    id={noteId}
                    rows={3}
                    placeholder="How did the workout go?"
                    value={noteInput}
                    onChange={event => { setError(''); setDirty(true); setNoteInput(event.target.value); }}
                  />
                </div>
              </div>

              {entries.map((entry, index) => {
                const exerciseName = entry.exercise?.name ?? 'Exercise no longer available';
                return (
                  <section className="template-exercise-card" key={entry.key} aria-label={exerciseName}>
                    <div className="template-exercise-header">
                      <span className="template-exercise-number num">{index + 1}</span>
                      <div className="template-exercise-title">
                        <h3>{exerciseName}</h3>
                        <p>{entry.exercise ? `${entry.exercise.group} · ${entry.exercise.equipment}` : 'Remove this exercise before saving.'}</p>
                      </div>
                      <button
                        type="button"
                        className="template-icon-button template-remove"
                        aria-label={`Remove ${exerciseName}`}
                        onClick={() => {
                          setError('');
                          setDirty(true);
                          setEntries(current => current.filter((_, i) => i !== index));
                        }}
                      >
                        ✕
                      </button>
                    </div>

                    <div className="template-exercise-tools">
                      <button
                        type="button"
                        aria-label={`Move ${exerciseName} up`}
                        disabled={index === 0}
                        onClick={() => moveExercise(index, -1)}
                      >
                        ↑ Up
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${exerciseName} down`}
                        disabled={index === entries.length - 1}
                        onClick={() => moveExercise(index, 1)}
                      >
                        ↓ Down
                      </button>
                    </div>

                    <div className="template-set-grid template-set-headings" aria-hidden="true">
                      <span>Set</span>
                      <span>{entry.exercise?.perHand ? 'Kg each' : 'Kg'}</span>
                      <span>Reps</span>
                      <span />
                    </div>

                    {entry.sets.map((set, setIndex) => (
                      <div className="template-set-grid" key={setIndex}>
                        <span className="template-set-number num">{setIndex + 1}</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          aria-label={`${exerciseName} set ${setIndex + 1} weight`}
                          placeholder="0"
                          value={set.weight}
                          onChange={event => updateSets(
                            index,
                            sets => sets.map((value, i) => i === setIndex ? { ...value, weight: event.target.value } : value),
                          )}
                        />
                        <input
                          type="text"
                          inputMode="numeric"
                          autoComplete="off"
                          aria-label={`${exerciseName} set ${setIndex + 1} reps`}
                          placeholder="—"
                          value={set.reps}
                          onChange={event => updateSets(
                            index,
                            sets => sets.map((value, i) => i === setIndex ? { ...value, reps: event.target.value } : value),
                          )}
                        />
                        <button
                          type="button"
                          className="template-icon-button template-remove"
                          aria-label={`Remove ${exerciseName} set ${setIndex + 1}`}
                          disabled={entry.sets.length === 1}
                          onClick={() => updateSets(index, sets => sets.filter((_, i) => i !== setIndex))}
                        >
                          −
                        </button>
                      </div>
                    ))}

                    <button
                      type="button"
                      className="template-add-set"
                      onClick={() => updateSets(index, sets => [...sets, { ...sets[sets.length - 1] }])}
                    >
                      + Add Set
                    </button>
                  </section>
                );
              })}

              {entries.length === 0 && (
                <p className="template-empty">Add at least one exercise to save this workout.</p>
              )}

              <button
                ref={addButtonRef}
                type="button"
                className="template-add-exercise"
                onClick={() => setShowPicker(true)}
              >
                + Add Exercise
              </button>

              <button
                type="button"
                className="workout-delete-button"
                onClick={() => setShowDeleteConfirm(true)}
              >
                Delete Workout
              </button>
            </fieldset>
          )}
        </div>

        <footer className="template-editor-footer">
          {error && <p role="alert" className="template-editor-error">{error}</p>}
          <div>
            <button type="button" className="template-cancel" disabled={saving} onClick={close}>
              Cancel
            </button>
            <button
              type="submit"
              className="template-save"
              disabled={saving || loading || !!loadError || !entries.length}
            >
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </footer>
      </form>

      {showPicker && (
        <div ref={pickerRef}>
          <ExercisePicker
            open
            onClose={() => setShowPicker(false)}
            selectedIds={new Set(entries.map(entry => entry.exerciseId))}
            onSelect={exercise => {
              setError('');
              if (!entries.some(entry => entry.exerciseId === exercise.id)) {
                setDirty(true);
                setEntries(current => current.some(entry => entry.exerciseId === exercise.id) ? current : [
                  ...current,
                  {
                    key: `new-${++nextKeyRef.current}`,
                    exerciseId: exercise.id!,
                    exercise,
                    sets: [{ weight: '', reps: '' }],
                  },
                ]);
              }
              setShowPicker(false);
            }}
            onExerciseUpdated={exercise => {
              setEntries(current => current.map(entry => entry.exerciseId === exercise.id ? { ...entry, exercise } : entry));
              onExerciseUpdated?.();
            }}
          />
        </div>
      )}

      <ConfirmDialog
        open={showDeleteConfirm}
        title="Delete Workout?"
        message="This permanently removes this workout and all of its sets from your history and progress charts."
        confirmLabel="Delete"
        destructive
        onConfirm={() => void confirmDelete()}
        onCancel={() => setShowDeleteConfirm(false)}
      />

      <ConfirmDialog
        open={continueConfirm !== null}
        title={continueConfirm === 'overwrite-active' ? 'Workout Already Active' : 'Continue Workout?'}
        message={
          (continueConfirm === 'overwrite-active'
            ? 'You already have an active workout in progress. Discard the active workout and continue this workout instead?'
            : 'Reopen this workout in the Workout tab so you can keep logging sets. Your original start time and logged sets will be kept.')
          + (dirty ? '\n\nUnsaved edits in this form will not be applied.' : '')
        }
        confirmLabel={continueConfirm === 'overwrite-active' ? 'Discard & Continue' : 'Continue'}
        destructive={continueConfirm === 'overwrite-active'}
        onConfirm={() => void confirmContinue()}
        onCancel={() => setContinueConfirm(null)}
      />
    </dialog>
  );
}
