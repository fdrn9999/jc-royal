/**
 * What a member typed on a page and has not saved: kept while this tab runs, so opening another page does not lose it.
 * In memory only (never stored on the device, never sent), and per member: someone else signing in here does not meet it.
 */
import { useMemo } from 'react';
import { useAuth } from './auth';

const kept = new Map<string, unknown>();

/** The draft of one page or form. `put(null)` forgets it: saved, or given up. */
export function useKeptDraft<T>(what: string) {
  const { me } = useAuth();
  const key = `${me?.id} ${what}`;
  return useMemo(
    () => ({
      get: () => kept.get(key) as T | undefined,
      put: (draft: T | null) => void (draft === null ? kept.delete(key) : kept.set(key, draft)),
    }),
    [key],
  );
}
