import type { Permission } from "@/domain/access";

export interface TourStep {
  id: string;
  title: string;
  body: string;
  /** `data-tour` value of the element to spotlight; none = a centred card. */
  target?: string;
  /** Left out for members who cannot see the screen it describes. */
  permission?: Permission;
  /** Left out when the assistant is not configured. */
  needsChat?: boolean;
}

export interface TourState {
  open: boolean;
  start: () => void;
  stop: () => void;
}
