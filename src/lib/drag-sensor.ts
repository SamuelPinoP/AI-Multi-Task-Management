import { KeyboardCode, PointerSensor, type PointerSensorProps } from "@dnd-kit/core";

/**
 * dnd-kit's sensor for dragging with the mouse, a pen or a finger, made so that a cancelled drag does nothing else
 * (#822). Every drag in the app uses it.
 *
 * - dnd-kit cancels on Escape, but leaves the key for the page to use as well. Here the key is marked as used before
 *   anything hears it, so the pop-up, sheet or AI chat that's open stays open. Once dnd-kit has it, it goes no further,
 *   so the page's own keys, which listen on the window, don't hear it (#819).
 * - The mouse button is still down then. Letting go is a click on what was pressed, and dnd-kit stops it for only 50 ms.
 */
export class DragSensor extends PointerSensor {
  constructor(props: PointerSensorProps) {
    let dragging = false;
    let escape: KeyboardEvent | null = null;
    const markEscape = (event: KeyboardEvent) => {
      if (event.code !== KeyboardCode.Esc) return;
      event.preventDefault();
      escape = event;
    };
    const end = () => {
      dragging = false;
      window.removeEventListener("keydown", markEscape, true);
    };
    super({
      ...props,
      onStart(coordinates) {
        dragging = true;
        window.addEventListener("keydown", markEscape, true);
        props.onStart(coordinates);
      },
      onEnd() {
        end();
        props.onEnd();
      },
      onCancel() {
        // dnd-kit cancels a press that isn't a drag yet, too. Letting go of that one is a real click.
        if (dragging) {
          escape?.stopPropagation();
          ignoreRelease();
        }
        end();
        props.onCancel();
      },
    });
  }
}

/** Stops the click that letting go of the mouse makes, however late, and no other click. */
function ignoreRelease() {
  const stopClick = (event: MouseEvent) => {
    // Enter on a button, or a screen reader, clicks without a press to count: that click goes through.
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    end();
  };
  const end = () => {
    window.removeEventListener("click", stopClick, true);
    window.removeEventListener("pointerdown", end, true);
  };
  window.addEventListener("click", stopClick, true);
  // A new press is a new click. The page may not hear the button let go, when that's outside the window.
  window.addEventListener("pointerdown", end, true);
}
