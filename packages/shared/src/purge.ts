/**
 * Platform event statuses after which a presentation computer may delete its
 * local copy of the event (operator's choice, from the desktop app). The
 * decision is the platform's: the receiver confirms the status online first.
 * No dependencies, so the tablet / desktop web bundle can import it.
 */
export const PURGEABLE_EVENT_STATUSES: readonly string[] = ["completed", "archived"];
