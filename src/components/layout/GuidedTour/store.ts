import { create } from "zustand";
import type { ID } from "@/domain/types";
import type { TourState } from "./types";

/**
 * Whether the tour is showing. A store rather than local state because the
 * "Guia do sistema" button lives in the sidebar, far from where the tour renders.
 */
export const useTourStore = create<TourState>()((set) => ({
  open: false,
  start: () => set({ open: true }),
  stop: () => set({ open: false }),
}));

/**
 * "Already seen" is remembered per person and per browser: a convenience, not
 * a record — clearing the browser simply offers the tour again.
 */
const seenKey = (userId: ID) => `altotech:guia-visto:${userId}`;

export function hasSeenTour(userId: ID): boolean {
  try {
    return localStorage.getItem(seenKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function markTourSeen(userId: ID): void {
  try {
    localStorage.setItem(seenKey(userId), "1");
  } catch {
    // Blocked storage: the tour comes back next time, which is harmless.
  }
}
