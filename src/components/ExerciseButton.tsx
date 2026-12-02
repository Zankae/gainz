import type { ComponentProps } from 'react';
import { useLongPress } from '../useLongPress';

interface ExerciseButtonProps extends ComponentProps<'button'> {
  onEdit: () => void;
}

/** A tap keeps its usual action; holding opens the editor without a follow-up tap. */
export default function ExerciseButton({ onEdit, onClick, style, title = 'Hold to edit (or press Shift+F10)', ...props }: ExerciseButtonProps) {
  const { pointerHandlers, suppressClick } = useLongPress(onEdit);

  return (
    <button
      {...props}
      type="button"
      title={title}
      style={{ ...style, userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'pan-y' }}
      {...pointerHandlers}
      onClick={event => {
        if (suppressClick.current) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        onClick?.(event);
      }}
    />
  );
}

interface HoldToEditAreaProps extends ComponentProps<'div'> {
  onEdit: () => void;
}

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea';

/** Non-button surface that opens an editor on press-and-hold while preserving vertical scrolling. */
export function HoldToEditArea({ onEdit, style, ...props }: HoldToEditAreaProps) {
  const { pointerHandlers } = useLongPress(onEdit);

  return (
    <div
      {...props}
      style={{ ...style, userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none', touchAction: 'pan-y' }}
      {...pointerHandlers}
      onPointerDown={event => {
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_SELECTOR)) return;
        pointerHandlers.onPointerDown(event);
      }}
      onContextMenu={event => {
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_SELECTOR)) return;
        pointerHandlers.onContextMenu(event);
      }}
    />
  );
}
