"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, type Ref, type RefCallback } from "react";
import {
  inputNeedsItsPress,
  inputTakesTyping,
  keyAction,
  pressAction,
  shouldTakeFocus,
  TAB_AWAY_MS,
  type FocusHold,
  type FocusSpot,
  type PressTarget,
  type SettleCause,
} from "@/lib/ai/focus";

/**
 * Where the box keeps the keyboard: where the sidebar shows, so the AI bar is a text box (phones
 * and tablets open the chat full screen), and with a mouse or trackpad, so no on-screen keyboard
 * pops up on every page.
 */
const DESK_QUERY = "(min-width: 1024px) and (pointer: fine)";

/** What Radix puts around a pop-over, a picker or a menu, which it places beside its button. */
const POPOVER = "[data-radix-popper-content-wrapper]";

/** Menus, pickers, dialogs and the command palette, which handle their own keyboard. */
const LAYERS = `[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], ${POPOVER}, [cmdk-root]`;

/**
 * The toasts. A click on one (Undo, Open) keeps the keyboard in the box, like a click on the page,
 * but the box leaves it there when Alt T moved it to them.
 */
const TOASTS = "[data-sonner-toaster]";

/** The AI's conversation, in the open chat and on the AI page: its text can be highlighted to copy it. */
const ANSWERS = "[data-ai-answers]";

/** What a press in the conversation works rather than highlights. */
const PRESSABLE = 'a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="checkbox"], [role="menuitem"]';

/** The open chat, where Esc closes the chat (#308) instead of giving the keyboard up. */
const OPEN_CHAT = "[data-ai-chat]";

/**
 * How long after a dialog, sheet, menu or picker goes away the box looks again: Radix gives the
 * keyboard back to what had it before (a button, or the box) a moment after it unmounts.
 */
const LAYER_SETTLE_MS = 50;

/** The AI's message boxes on the page: the bar's, the open chat's, the AI page's. */
const boxes = new Set<HTMLElement>();
/** Tells the keeper a box came or went, and whether it went with the keyboard. */
let boxesChanged: ((wentWithKeyboard: boolean) => void) | null = null;

function setRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
}

/**
 * Marks a text box as the AI's message box, the one that keeps the keyboard (#609). Pass the
 * box's own ref, if it has one: the returned ref fills it too.
 */
export function useAiFocusBox(ref?: Ref<HTMLTextAreaElement>): RefCallback<HTMLTextAreaElement> {
  return useCallback(
    (element: HTMLTextAreaElement | null) => {
      setRef(ref, element);
      if (!element) return;
      boxes.add(element);
      boxesChanged?.(false);
      return () => {
        // React lets go of the ref before it takes the box off the page, so the box still has the
        // keyboard here if it had it.
        const hadKeyboard = document.activeElement === element;
        setRef(ref, null);
        boxes.delete(element);
        boxesChanged?.(hadKeyboard);
      };
    },
    [ref],
  );
}

function isField(element: Element) {
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  if (element instanceof HTMLInputElement) return inputTakesTyping(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

/** Whether a press is on the element's own scrollbar, which the browser drags itself. */
function onScrollbar(event: MouseEvent, target: Element) {
  if (!(target instanceof HTMLElement)) return false;
  const style = getComputedStyle(target);
  const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll";
  return (
    (scrolls(style.overflowY) && target.scrollHeight > target.clientHeight && event.offsetX >= target.clientWidth) ||
    (scrolls(style.overflowX) && target.scrollWidth > target.clientWidth && event.offsetY >= target.clientHeight)
  );
}

function pressTarget(event: MouseEvent, target: Element, box: HTMLElement): PressTarget {
  if (target.closest(LAYERS)) return "layer";
  if (box.contains(target)) return "box";
  if (onScrollbar(event, target) || target.closest("video, audio")) return "native";
  const input = target.closest("input, textarea, select");
  if (input instanceof HTMLSelectElement) return "native";
  if (input instanceof HTMLTextAreaElement) return "field";
  if (input instanceof HTMLInputElement) return inputNeedsItsPress(input.type) ? "native" : inputTakesTyping(input.type) ? "field" : "other";
  if (target instanceof HTMLElement && target.isContentEditable) return "field";
  if (target.closest(ANSWERS) && !target.closest(PRESSABLE)) return "answer";
  return "other";
}

/**
 * Watches the page and applies `src/lib/ai/focus.ts`: the box takes the keyboard on every page,
 * keeps it through clicks, and takes it back once whatever had it is done. Returns `pageChanged`
 * and `stop`.
 */
function startFocusKeeper() {
  const desk = window.matchMedia(DESK_QUERY);
  let hold: FocusHold = "held";
  let tabTimer = 0;
  // A main-button press in progress, and whether the last key was Tab (its move comes just after).
  let pressing = false;
  let tabbing = false;
  // Where Tab last moved the keyboard, so the box leaves it there.
  let tabbedTo: Element | null = null;
  // The pop-over the keyboard was last in, while nothing outside it has had it since.
  let popover: Element | null = null;
  let lastInput: "mouse" | "key" = "mouse";
  // The box that had the keyboard went off the page (the open chat's, when its history shows).
  let wentWithKeyboard = false;
  const timers = new Set<number>();

  /** The box that keeps the keyboard, when this is a computer and one shows: the newest one. */
  function currentBox() {
    if (!desk.matches) return null;
    return [...boxes].reverse().find((box) => box.isConnected && box.getClientRects().length > 0) ?? null;
  }

  /** A dialog or sheet is open: Radix hides the rest of the page from screen readers then. */
  function modalOpen(box: HTMLElement) {
    if (box.closest('[aria-hidden="true"], [inert]')) return true;
    for (const dialog of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
      // A picker's panel is a dialog too, but not a modal one.
      if (dialog.getAttribute("data-state") !== "closed" && !dialog.closest(POPOVER)) return true;
    }
    return false;
  }

  function spotOf(element: Element | null, box: HTMLElement): FocusSpot {
    if (!element || element === document.body || element === document.documentElement) return "nothing";
    if (element === box) return "box";
    if (element.closest(LAYERS) || element.closest(TOASTS)) return "layer";
    return isField(element) ? "field" : "control";
  }

  function selecting() {
    const selection = window.getSelection();
    return Boolean(selection && selection.rangeCount > 0 && !selection.isCollapsed);
  }

  function clearTabTimer() {
    window.clearTimeout(tabTimer);
  }

  function takeFocus(box: HTMLElement) {
    hold = "held";
    clearTabTimer();
    box.focus({ preventScroll: true });
  }

  /**
   * The box took the keyboard with it, and no other box shows: when that's because the open chat
   * shows its history instead, the chat itself keeps the keyboard, so Esc still closes it.
   */
  function keepInOpenChat() {
    const chat = document.querySelector<HTMLElement>(OPEN_CHAT);
    if (chat && desk.matches && hold === "held" && document.activeElement === document.body) chat.focus({ preventScroll: true });
  }

  function settle(cause: SettleCause) {
    const box = currentBox();
    const lost = wentWithKeyboard;
    wentWithKeyboard = false;
    if (!box) {
      if (lost) keepInOpenChat();
      return;
    }
    const active = document.activeElement;
    const state = {
      hold,
      spot: spotOf(active, box),
      cause,
      modal: modalOpen(box),
      popoverOpen: popover?.isConnected ?? false,
      pressing,
      selecting: selecting(),
      tabbedThere: active !== null && active === tabbedTo,
    };
    if (shouldTakeFocus(state)) takeFocus(box);
  }

  /** Looks again once the event at hand, and whatever it set off, is done. */
  function schedule(cause: SettleCause, delay = 0) {
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      settle(cause);
    }, delay);
    timers.add(timer);
  }

  function clearLooks() {
    for (const timer of timers) window.clearTimeout(timer);
    timers.clear();
  }

  function restartTabTimer() {
    clearTabTimer();
    tabTimer = window.setTimeout(() => {
      if (hold !== "tab") return;
      hold = "held";
      settle("timer");
    }, TAB_AWAY_MS);
  }

  function onMouseDown(event: MouseEvent) {
    // A click ends what Esc or Tab started.
    hold = "held";
    clearTabTimer();
    lastInput = "mouse";
    tabbedTo = null;
    if (event.button === 0) pressing = true;
    const box = currentBox();
    if (!box || !(event.target instanceof Element)) return;
    const action = pressAction({ button: event.button, modal: modalOpen(box), target: pressTarget(event, event.target, box), spot: spotOf(document.activeElement, box) });
    if (action === "none") return;
    // The press neither moves the keyboard nor starts highlighting; its click still happens.
    event.preventDefault();
    if (action === "take") box.focus({ preventScroll: true });
  }

  function onPressEnd() {
    if (!pressing) return;
    pressing = false;
    // A press with no click after it, such as a scrollbar's: look again.
    schedule("click");
  }

  function onMouseMove(event: MouseEvent) {
    // A button let go outside the window.
    if (pressing && event.buttons === 0) pressing = false;
  }

  function onClick() {
    pressing = false;
    schedule("click");
  }

  function onKeyDown(event: KeyboardEvent) {
    lastInput = "key";
    if (event.key === "Tab") {
      tabbing = true;
      window.setTimeout(() => (tabbing = false), 0);
    }
    const box = currentBox();
    if (!box) return;
    const active = document.activeElement;
    const action = keyAction({
      press: event,
      hold,
      spot: spotOf(active, box),
      modal: modalOpen(box),
      inOpenChat: box.closest(OPEN_CHAT) !== null,
      tabbedThere: active !== null && active === tabbedTo,
    });
    if (action === "away") {
      event.preventDefault();
      hold = "away";
      clearTabTimer();
      // Esc has the last word over a dialog that closed just before it, whose look is still to come.
      clearLooks();
      box.blur();
    } else if (action === "tab-away") {
      event.preventDefault();
      hold = "tab";
      box.blur();
      restartTabTimer();
    } else if (action === "browse") {
      hold = "away";
      clearTabTimer();
    } else if (action === "back") {
      event.preventDefault();
      takeFocus(box);
    } else if (action === "type") {
      // The character goes into the box, and isn't read as a shortcut on the way.
      takeFocus(box);
      event.stopImmediatePropagation();
    } else if (action === "wait") {
      restartTabTimer();
    } else if (action === "end") {
      hold = "held";
      clearTabTimer();
    }
  }

  function onKeyUp() {
    schedule("key");
  }

  function onFocusIn(event: FocusEvent) {
    const target = event.target instanceof Element ? event.target : null;
    tabbedTo = tabbing ? target : null;
    popover = target?.closest(POPOVER) ?? null;
    const box = currentBox();
    if (!box || !target) return;
    if (target === box) {
      // Back in the box by a click or a shortcut, not by Tab through the page: it holds the keyboard again.
      if (!tabbing) {
        hold = "held";
        clearTabTimer();
      }
      return;
    }
    if (spotOf(target, box) === "control") schedule("focus");
  }

  function onFocusOut(event: FocusEvent) {
    if (event.relatedTarget === null) schedule("blur");
  }

  // A choice made with the mouse in a select (the Notes page's project filter): typing goes back
  // to the box, rather than picking another option by its first letter.
  function onChange(event: Event) {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement) || lastInput !== "mouse") return;
    window.setTimeout(() => {
      const box = currentBox();
      if (box && document.activeElement === target && hold === "held" && !modalOpen(box) && !target.closest(LAYERS)) takeFocus(box);
    }, 0);
  }

  function onWindowBlur() {
    pressing = false;
  }

  // Dialogs, sheets, menus and pickers live in portals at the end of the page. So do the hidden
  // elements that bring the parts of a page that weren't ready yet: React removes each one once its
  // part is in place, and that must not undo an Esc pressed in the meantime.
  const isLayer = (node: Node) => node instanceof HTMLElement && !node.hidden;
  const layers = new MutationObserver((records) => {
    if (records.some((record) => [...record.removedNodes].some(isLayer))) schedule("layer", LAYER_SETTLE_MS);
  });
  layers.observe(document.body, { childList: true });

  boxesChanged = (withKeyboard) => {
    if (withKeyboard) wentWithKeyboard = true;
    schedule("box");
  };
  window.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mouseup", onPressEnd, true);
  window.addEventListener("pointercancel", onPressEnd, true);
  window.addEventListener("dragend", onPressEnd, true);
  window.addEventListener("mousemove", onMouseMove, { capture: true, passive: true });
  window.addEventListener("click", onClick);
  // Keys on <html>, not the window: a key typed while React is still waking the page up makes it
  // finish at once, from its listener on the document, and start this keeper during that key. A
  // listener added then on the window misses the key, which has passed it, so the shortcuts would
  // get it (N would open New task); one on <html> still gets it, since the key has yet to reach it.
  const html = document.documentElement;
  html.addEventListener("keydown", onKeyDown, true);
  html.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onWindowBlur);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("change", onChange, true);

  return {
    /** Another page: the box takes the keyboard again, whatever Esc or Tab did. */
    pageChanged() {
      hold = "held";
      tabbedTo = null;
      clearTabTimer();
      schedule("page");
    },
    stop() {
      layers.disconnect();
      boxesChanged = null;
      clearTabTimer();
      clearLooks();
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mouseup", onPressEnd, true);
      window.removeEventListener("pointercancel", onPressEnd, true);
      window.removeEventListener("dragend", onPressEnd, true);
      window.removeEventListener("mousemove", onMouseMove, true);
      window.removeEventListener("click", onClick);
      html.removeEventListener("keydown", onKeyDown, true);
      html.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("change", onChange, true);
    },
  };
}

/**
 * Keeps the keyboard in the AI's message box on a computer (#609): after logging in, on every
 * page and through every click, so a task can be typed at any moment. The app shell renders it
 * once, for people who can use the AI; the boxes mark themselves with `useAiFocusBox`.
 */
export function AiFocus() {
  const pathname = usePathname();
  const keeper = useRef<ReturnType<typeof startFocusKeeper> | null>(null);

  useEffect(() => {
    const started = startFocusKeeper();
    keeper.current = started;
    return () => {
      started.stop();
      keeper.current = null;
    };
  }, []);

  useEffect(() => {
    keeper.current?.pageChanged();
  }, [pathname]);

  return null;
}
