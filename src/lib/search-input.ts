/**
 * The rules of a search field that never waits for the page.
 *
 * The field owns its text (an uncontrolled TextInput): a key press writes
 * nothing back, so the field shows the letter at once even when the JS thread
 * is busy with results. The page does not keep the text either. It hears two
 * things only:
 * - `hasText`: the field holds more than spaces. It changes on the first
 *   letter and when the field empties, not on every key press.
 * - `query`: the trimmed text, after `delayMs` without a key press. An empty
 *   field gives '' at once (the page goes back to its lists without a wait).
 *
 * A value that is the same as the last one is not sent again, so a key press
 * that does not change the query starts no render.
 *
 * Pure (timers are passed in), so it is unit-tested.
 */

export interface SearchInputOptions {
  delayMs: number;
  onQuery: (query: string) => void;
  onHasText: (hasText: boolean) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface SearchInput {
  /** A new field text (a key press, or a text the app writes into the field). */
  change(text: string): void;
  /** Sends the query now (the Search key, a recent search). */
  now(): void;
  /** Stops a pending query (unmount). */
  cancel(): void;
  /** The field text as last seen. */
  text(): string;
}

export function createSearchInput(opts: SearchInputOptions): SearchInput {
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let raw = '';
  let sentQuery: string | null = null;
  let sentHasText: boolean | null = null;
  let timer: unknown = null;

  const cancel = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  const sendQuery = (q: string) => {
    if (q === sentQuery) return;
    sentQuery = q;
    opts.onQuery(q);
  };
  const now = () => {
    cancel();
    sendQuery(raw.trim());
  };

  return {
    change(text) {
      raw = text;
      const q = text.trim();
      const has = q.length > 0;
      if (has !== sentHasText) {
        sentHasText = has;
        opts.onHasText(has);
      }
      if (!has) {
        now();
        return;
      }
      cancel();
      timer = setTimer(() => {
        timer = null;
        sendQuery(q);
      }, opts.delayMs);
    },
    now,
    cancel,
    text: () => raw,
  };
}
