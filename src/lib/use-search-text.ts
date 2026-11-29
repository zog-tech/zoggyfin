/**
 * A search field that never waits for the page (rules in `search-input.ts`).
 *
 * Spread `inputProps` on a TextInput and pass `fieldKey` as its key. The field
 * owns its text, so a key press re-renders nothing: the page renders when
 * `hasText` changes and when `query` changes. The query arrives in a React
 * transition, so the render of the results can be interrupted by the next key
 * press (on the web and the Mac app, where the field shares the one thread).
 *
 * `set` writes a text into the field (a recent search): the field is built
 * again with it, because an uncontrolled field takes no new value. `clear`
 * empties the field in place, so it keeps the focus.
 */
import type { ComponentRef, RefObject } from 'react';
import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import type { TextInput } from 'react-native';

import { createSearchInput } from './search-input';

export interface SearchText {
  /** The trimmed text after the delay ('' at once when the field empties). */
  query: string;
  /** The field holds more than spaces. */
  hasText: boolean;
  /** The TextInput's key: it changes when `set` writes a new text. */
  fieldKey: number;
  inputProps: {
    ref: RefObject<ComponentRef<typeof TextInput> | null>;
    defaultValue: string;
    onChangeText: (text: string) => void;
  };
  /** For a field the app does not render (the iOS header search bar): a new text. */
  change: (text: string) => void;
  /** Writes a text into the field and searches it now. */
  set: (text: string) => void;
  /** Empties the field; the focus stays. */
  clear: () => void;
  /** Searches the current text now (the Search key). */
  now: () => void;
}

/** `fieldRef`: the page's own ref for the TextInput, when it focuses or blurs the field itself. */
export function useSearchText(delayMs: number, fieldRef?: RefObject<ComponentRef<typeof TextInput> | null>): SearchText {
  const [query, setQuery] = useState('');
  const [hasText, setHasText] = useState(false);
  const [seed, setSeed] = useState({ key: 0, text: '' });
  const ownRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const ref = fieldRef ?? ownRef;
  const [input] = useState(() =>
    createSearchInput({
      delayMs,
      onQuery: (q) => startTransition(() => setQuery(q)),
      onHasText: setHasText,
    }),
  );
  useEffect(() => () => input.cancel(), [input]);

  const change = useCallback((text: string) => input.change(text), [input]);
  const set = useCallback(
    (text: string) => {
      input.change(text);
      input.now();
      setSeed((s) => ({ key: s.key + 1, text }));
    },
    [input],
  );
  const clear = useCallback(() => {
    input.change('');
    ref.current?.clear();
    // The next build of the field (a `set`, a remount) starts empty too.
    setSeed((s) => (s.text === '' ? s : { key: s.key, text: '' }));
  }, [input, ref]);
  const now = useCallback(() => input.now(), [input]);

  return {
    query,
    hasText,
    fieldKey: seed.key,
    inputProps: { ref, defaultValue: seed.text, onChangeText: change },
    change,
    set,
    clear,
    now,
  };
}
