/**
 * A page's "← back" link. Opened from a page that passed `state.from` (one this page accepts), it goes back there;
 * while that page is the one behind in the history, it is the browser's back, so the page returns as it was (its
 * filters, how far down it was). Opened any other way (a shared address, a new tab), it goes to `fallback`.
 *
 * On its way to the sign-in page `state.from` is another thing: the page asked for (askedPage).
 */
import { useCallback, useEffect, useRef, type MouseEvent } from 'react';
import { useLocation, useNavigate, type NavigateOptions } from 'react-router';

/** A hand's own page, as `state.from` names it. */
export const HAND_PAGE = /^\/me\/hands\/[^/?#]+$/;

export function useBack(accept: RegExp, fallback: string) {
  const { state } = useLocation();
  const nav = useNavigate();
  const raw = (state as { from?: unknown } | null)?.from;
  const from = typeof raw === 'string' && accept.test(raw) ? raw : null;
  const onClick = (e: MouseEvent) => {
    if (!from || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (((window.history.state as { idx?: number } | null)?.idx ?? 0) < 1) return;
    e.preventDefault();
    void nav(-1);
  };
  return { to: from ?? fallback, from, onClick };
}

/**
 * `nav` for what follows an answer (a post deleted, a seat found): it leads on only while the page that asked is still
 * the one open. The router would lead away from the page opened since. For pages drawn anew when their address changes.
 */
export function useNavHere() {
  const nav = useNavigate();
  const here = useRef<string | null>(null);
  useEffect(() => {
    here.current = window.location.pathname;
    return () => {
      here.current = null;
    };
  }, []);
  return useCallback(
    (to: string, options?: NavigateOptions) => {
      if (here.current === window.location.pathname) void nav(to, options);
    },
    [nav],
  );
}

/** An address of this site: from the root, with no empty part, backslash or space a browser could read as another host. */
const OWN_PATH = /^\/(?:[^/\\\s?#]+(?:\/[^/\\\s?#]+)*\/?)?(?:[?#]|$)/;

/**
 * Where signing in or up leads: the page asked for signed out (`state.from`, which RequireAuth sets and the links between
 * the sign-in, sign-up and reset pages hand on), or the lobby. Never another site, whatever the state says.
 */
export function askedPage(state: unknown): string {
  const from = (state as { from?: unknown } | null | undefined)?.from;
  return typeof from === 'string' && OWN_PATH.test(from) ? from : '/';
}
