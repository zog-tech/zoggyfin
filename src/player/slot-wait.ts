/**
 * The wait for a free stream. An IPTV provider allows a few streams per
 * account at a time. When all are in use, a title fails to load. The client
 * cannot end a stream on the panel: only the device that holds it can, and a
 * panel can count a closed stream for minutes (5 minutes on one Xtream
 * panel). So the player asks the provider again every `SLOT_POLL_MS` and
 * starts the title when a stream is free, for at most `SLOT_WAIT_MS`.
 *
 * A start that fails again (the slot went to another device first) goes on
 * with the same wait: the deadline counts from the first failure of the
 * title. Pure, so it is unit-tested.
 */

/** How often the player asks the provider. */
export const SLOT_POLL_MS = 10_000;
/** How long the player waits at most for one title. */
export const SLOT_WAIT_MS = 10 * 60_000;

/** One wait: the title (`key`) and when its first failure came. */
export interface SlotWait {
  key: string;
  since: number;
}

/** The wait for `key` at `now`: the running one when it is for the same title and not over, else a new one. */
export function slotWaitFor(prev: SlotWait | null, key: string, now: number): SlotWait {
  if (prev && prev.key === key && now - prev.since < SLOT_WAIT_MS) return prev;
  return { key, since: now };
}

/** The delay to the next check, or null when the wait is over. */
export function nextSlotCheck(wait: SlotWait, now: number): number | null {
  const left = wait.since + SLOT_WAIT_MS - now;
  return left > 0 ? Math.min(SLOT_POLL_MS, left) : null;
}

/** The text while the player waits: the provider's reason, then what happens next. */
export function slotWaitText(reason: string): string {
  return `${reason} It starts here as soon as a stream is free.`;
}

/** The text when the wait is over: the provider's reason, then what to do. */
export function slotGaveUpText(reason: string): string {
  return `${reason} Stop it on the other device, then try again.`;
}
