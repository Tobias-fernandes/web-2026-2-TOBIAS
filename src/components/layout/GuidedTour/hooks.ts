import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { env } from "@/config/env";
import { can } from "@/domain/access";
import { useCurrentUser } from "@/stores/auth";
import { TOUR_STEPS } from "./steps";
import { hasSeenTour, markTourSeen, useTourStore } from "./store";

const CARD_WIDTH = 340;
const GAP = 16;
const MARGIN = 16;
/** Breathing room between the highlighted element and the spotlight's edge. */
const SPOTLIGHT_PADDING = 6;

/** The first element carrying this `data-tour` that is actually on screen. */
function findTarget(target: string): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>(
    `[data-tour="${CSS.escape(target)}"]`,
  );
  for (const element of candidates) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return element;
  }
  return null;
}

/**
 * Where the step's target is, kept current through scrolling and resizing.
 * Null when the step has no target or the target is not visible.
 */
function useTargetRect(target: string | undefined, active: boolean) {
  const [rect, setRect] = useState<DOMRect | null>(null);

  useLayoutEffect(() => {
    if (!active || !target) {
      setRect(null);
      return;
    }
    const element = findTarget(target);
    if (!element) {
      setRect(null);
      return;
    }
    // A long menu scrolls on short screens: bring the item into view first.
    element.scrollIntoView({ block: "nearest" });

    const measure = () => setRect(element.getBoundingClientRect());
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [target, active]);

  return rect;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

/**
 * Beside the target when there is room on its right (the menu), otherwise on
 * its left (the assistant button in the corner); centred when nothing is
 * highlighted.
 */
function cardPosition(rect: DOMRect | null, cardHeight: number) {
  if (!rect) return null;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(CARD_WIDTH, viewportWidth - MARGIN * 2);

  const fitsRight = rect.right + GAP + width <= viewportWidth - MARGIN;
  const left = fitsRight
    ? rect.right + GAP
    : clamp(rect.left - GAP - width, MARGIN, viewportWidth - width - MARGIN);
  const preferredTop = fitsRight ? rect.top - 8 : rect.bottom - cardHeight;
  const top = clamp(preferredTop, MARGIN, viewportHeight - cardHeight - MARGIN);

  return { left, top, width };
}

export const useGuidedTour = () => {
  const user = useCurrentUser();
  const open = useTourStore((state) => state.open);
  const start = useTourStore((state) => state.start);
  const stop = useTourStore((state) => state.stop);

  const steps = useMemo(
    () =>
      TOUR_STEPS.filter(
        (step) =>
          (!step.permission || can(user, step.permission)) &&
          (!step.needsChat || Boolean(env.chatUrl)),
      ),
    [user],
  );

  const [index, setIndex] = useState(0);
  const step = steps[Math.min(index, steps.length - 1)];
  const isFirst = index === 0;
  const isLast = index === steps.length - 1;

  // The first visit of each person opens the tour on its own.
  useEffect(() => {
    if (user && !hasSeenTour(user.id)) start();
  }, [user, start]);

  // Every opening starts from the beginning.
  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  const finish = () => {
    if (user) markTourSeen(user.id);
    stop();
  };
  const next = () => (isLast ? finish() : setIndex((i) => i + 1));
  const back = () => setIndex((i) => Math.max(0, i - 1));

  // Esc stops, the arrows move — the same three choices as the buttons.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish();
      else if (event.key === "ArrowRight") next();
      else if (event.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const rect = useTargetRect(step?.target, open);

  const cardRef = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(220);
  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
  }, [index, open, rect]);

  // Focus follows the step, so a keyboard or screen-reader user is never lost.
  const primaryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) primaryRef.current?.focus();
  }, [open, index]);

  const spotlight = rect && {
    left: rect.left - SPOTLIGHT_PADDING,
    top: rect.top - SPOTLIGHT_PADDING,
    width: rect.width + SPOTLIGHT_PADDING * 2,
    height: rect.height + SPOTLIGHT_PADDING * 2,
  };

  return {
    open,
    step,
    index,
    total: steps.length,
    isFirst,
    isLast,
    next,
    back,
    finish,
    spotlight,
    position: cardPosition(rect, cardHeight),
    cardRef,
    primaryRef,
  };
};
