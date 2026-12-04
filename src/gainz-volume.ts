import { getTrainingPeriodKey, getTrainingPeriodLabel, type Period, type WorkoutNoteEntry } from './gainz-candles';
import { setVolumeKg, type ChartSetRow } from './gainz-db';

export interface VolumePeriod {
  key: string;
  label: string;
  volumeKg: number;
  reps: number;
  sets: number;
  workouts: number;
  exercises: number;
  notes?: WorkoutNoteEntry[];
}

type VolumeTotals = Omit<VolumePeriod, 'exercises' | 'notes'> & {
  exerciseIds: Set<number>;
  notes: WorkoutNoteEntry[];
};

export function buildVolumePeriods(rows: ChartSetRow[], period: Period): VolumePeriod[] {
  const periods = new Map<string, VolumeTotals>();
  const workoutPeriods = new Map<number, VolumeTotals>();

  for (const row of rows) {
    let totals = workoutPeriods.get(row.workoutId);
    if (!totals) {
      const key = getTrainingPeriodKey(row.workoutStartedAt, period);
      totals = periods.get(key);
      if (!totals) {
        totals = {
          key, label: getTrainingPeriodLabel(row.workoutStartedAt, period),
          volumeKg: 0, reps: 0, sets: 0, workouts: 0, exerciseIds: new Set(), notes: [],
        };
        periods.set(key, totals);
      }
      totals.workouts += 1;
      const trimmedNote = row.workoutNote?.trim();
      if (trimmedNote) {
        totals.notes.push({ at: row.workoutStartedAt, note: trimmedNote });
      }
      workoutPeriods.set(row.workoutId, totals);
    }
    totals.volumeKg += setVolumeKg(row.weightKg, row.reps);
    totals.reps += row.reps;
    totals.sets += 1;
    totals.exerciseIds.add(row.exerciseId);
  }

  return [...periods.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map(({ exerciseIds, notes, ...totals }) => {
      const item: VolumePeriod = { ...totals, exercises: exerciseIds.size };
      if (notes.length > 0) {
        item.notes = notes.slice().sort((a, b) => a.at - b.at);
      }
      return item;
    });
}
