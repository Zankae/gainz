import type { ComponentProps } from 'react';
import type { ChartDetailNote } from '../expanded-graph-math';
import { useLongPress } from '../useLongPress';
import './WorkoutNote.css';

interface ChartDetailsProps {
  title: string;
  subtitle?: string;
  stats: { label: string; value: string | number; color?: string }[];
  notes?: ChartDetailNote[];
  onClose: () => void;
}

export default function ChartDetails({ title, subtitle, stats, notes, onClose }: ChartDetailsProps) {
  return (
    <div role="region" aria-label={subtitle ? `${title} (${subtitle}) details` : `${title} details`} style={{
      position: 'fixed', bottom: 72, left: '50%', transform: 'translateX(-50%)',
      maxWidth: 440, width: 'calc(100% - 24px)', maxHeight: '60vh', zIndex: 300,
      padding: '12px 16px', borderRadius: 'var(--radius)', background: 'var(--surface)',
      boxShadow: '0 -4px 20px var(--shadow)', display: 'flex', flexDirection: 'column',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 8, flexShrink: 0 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 16, fontWeight: 700, lineHeight: 1.2 }}>{title}</div>
          {subtitle && (
            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, lineHeight: 1.2 }}>{subtitle}</div>
          )}
        </div>
        <button aria-label="Close chart details" onClick={onClose} style={{ fontSize: 16, color: 'var(--muted)', flexShrink: 0 }}>✕</button>
      </div>
      <dl style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, fontSize: 13, flexShrink: 0 }}>
        {stats.map(({ label, value, color }) => (
          <div key={label} style={{ display: 'contents' }}>
            <dt style={{ color: 'var(--muted)' }}>{label}</dt>
            <dd style={{ margin: 0, fontFamily: 'var(--font-display)', textAlign: 'right', color }}>{value}</dd>
          </div>
        ))}
      </dl>
      {notes && notes.length > 0 && (
        <div className="chart-details-notes">
          <div className="chart-details-notes-heading">
            {notes.length === 1 ? 'Workout Note' : `Workout Notes (${notes.length})`}
          </div>
          <div className="chart-details-note-list">
            {notes.map((entry, idx) => (
              <div key={idx} className="chart-details-note-item">
                {entry.label && <div className="chart-details-note-label">{entry.label}</div>}
                <div className="chart-details-note-text">{entry.text}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface ChartPointButtonProps {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  pressed: boolean;
  onSelect: () => void;
}

export function ChartPointButton({ x, y, width, height, label, pressed, onSelect }: ChartPointButtonProps) {
  return (
    <rect x={x} y={y} width={width} height={height} fill="transparent" style={{ cursor: 'pointer' }}
      role="button" tabIndex={0} aria-label={label} aria-pressed={pressed}
      onClick={onSelect} onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}>
      <title>{label}</title>
    </rect>
  );
}

interface HoldToExpandChartProps extends ComponentProps<'div'> {
  onExpand: () => void;
  disabled?: boolean;
}

/**
 * Wraps any chart surface so holding a finger down (or right-click / Shift+F10)
 * opens the expanded landscape graph view while preserving normal taps and scrolling.
 */
export function HoldToExpandChart({
  onExpand,
  disabled = false,
  style,
  title = 'Hold to expand in landscape',
  onClickCapture,
  ...props
}: HoldToExpandChartProps) {
  const { pointerHandlers, suppressClick } = useLongPress(() => {
    if (!disabled) onExpand();
  });

  if (disabled) {
    return <div {...props} style={style} />;
  }

  return (
    <div
      {...props}
      title={title}
      style={{
        ...style,
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
      }}
      {...pointerHandlers}
      onClickCapture={event => {
        if (suppressClick.current) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        onClickCapture?.(event);
      }}
    />
  );
}

