// Values only the browser knows (the visitor's date, a choice kept in this
// browser, whether the site runs installed), read without an effect that sets
// state after the first render: the page built ahead has the server's value,
// hydration starts from it, and the browser's own follows at once
// (React's useSyncExternalStore). A read must give the same value while
// nothing changed: a text, a number or a flag, not a new object each time.
import { useCallback, useSyncExternalStore } from 'react';

const never = () => () => {};

/** [read]'s value in the browser, [server]'s on the page built ahead (and while it hydrates). */
export function useBrowserValue<T>(read: () => T, server: T, subscribe: (changed: () => void) => () => void = never): T {
  return useSyncExternalStore(subscribe, read, () => server);
}

// A choice kept in this browser (localStorage), and its value here when the
// browser keeps none (private windows): the choice holds for the visit anyway
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribeStored = (changed: () => void) => {
  listeners.add(changed);
  window.addEventListener('storage', changed);
  return () => {
    listeners.delete(changed);
    window.removeEventListener('storage', changed);
  };
};
const readStored = (key: string): string | null => {
  if (memory.has(key)) return memory.get(key) ?? null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** A text kept under [key] in this browser (null: none, and on the page built ahead), and how to change it. */
export function useStoredText(key: string): [string | null, (value: string) => void] {
  const value = useSyncExternalStore(subscribeStored, () => readStored(key), () => null);
  const set = useCallback((next: string) => {
    memory.set(key, next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // kept for this visit only
    }
    listeners.forEach(changed => changed());
  }, [key]);
  return [value, set];
}
