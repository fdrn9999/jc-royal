import type { MeDto } from '@jc/types';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import { AccountReads } from './accountReads';
import { api, ApiError, setAccountListener } from './api';
import { useI18n } from './i18n';
import { flushSettings } from './prefs';
import { coalesced, onRealtime, onRealtimeResync, startRealtime, stopRealtime } from './realtime';

interface AuthCtx {
  me: MeDto | null;
  /** Not known yet whether anyone is signed in: no read of the account was answered so far. */
  loading: boolean;
  /** A read of the account failed. While `loading`, the page says so and offers another try. */
  failed: boolean;
  refresh: () => Promise<void>;
  setMe: (me: MeDto | null) => void;
  /** Rejects when the server did not sign out: the member still is signed in (`useSignOut` says so). */
  logout: () => Promise<void>;
  /** Switches the UI language and, when signed in, saves it as the account language (mail and system messages use it). */
  chooseLocale: (locale: MeDto['locale']) => void;
  /** The page shown at this address even signed out (`keepSignedOut`), or null. */
  kept: string | null;
  /**
   * A page that says why it ended (a table connection an administrator closed, which signs the member out too) stays
   * at `path` when the sign-in goes, rather than turning into the sign-in page; any other address asks to sign in as
   * before. Returns the release.
   */
  keepSignedOut: (path: string) => () => void;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const { setLocale } = useI18n();
  const meId = me?.id;
  const meLocale = me?.locale;

  // Reads of the account in the order they were asked, and the last whose answer shows (lib/accountReads.ts).
  const [reads] = useState(() => new AccountReads());
  const put = useCallback((next: MeDto | null) => {
    reads.set(next?.id ?? null);
    setMe(next);
  }, [reads]);

  // The language chosen here that the account has not taken yet, and whose choice it is.
  const chosen = useRef<{ by: string; locale: MeDto['locale'] } | null>(null);
  // The run of saves under way in this sign-in. The next sign-in starts its own: a save may never be answered.
  const saving = useRef<object | null>(null);
  /** Saves it, one save at a time so that the last choice is the last to arrive. One that failed stays to be sent again. */
  const saveLocale = useCallback(async () => {
    if (saving.current) return;
    const run = (saving.current = {});
    for (let want = chosen.current; want; want = chosen.current) {
      const next = await api<MeDto>('/api/auth/me', { method: 'PATCH', body: { locale: want.locale }, member: want.by }).catch(() => null);
      // The sign-in it was made in has ended.
      if (saving.current !== run) return;
      // Another one was chosen meanwhile: that one goes too, and this answer changes nothing.
      if (chosen.current !== want) continue;
      if (!next) break;
      chosen.current = null;
      put(next);
    }
    saving.current = null;
  }, [put]);

  const refresh = useCallback(async () => {
    // Read again while the answer came around a save (AccountReads.answer 'again'). A read asked after the last save
    // shows, so another pass needs another of the member's own saves (sign-in, profile, language) to land while it runs.
    for (;;) {
      const ask = reads.ask();
      try {
        const next = await api<MeDto>('/api/auth/me');
        const to = reads.answer(ask, next.id);
        if (to === 'again') continue;
        // Keep the same object when nothing changed so effects keyed on `me` stay quiet.
        if (to === 'show') setMe((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        // The account answers (again): a language it could not take before goes now.
        if (chosen.current?.by === next.id) void saveLocale();
      } catch (e) {
        // Only a 401 means signed out. Any other failure leaves the account as it was known, or not known yet.
        if (!(e instanceof ApiError && e.status === 401)) {
          setFailed(true);
          throw e;
        }
        const to = reads.answer(ask, null);
        if (to === 'again') continue;
        if (to === 'show') setMe(null);
      }
      setLoading(false);
      return;
    }
  }, [reads, saveLocale]);

  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  // A request this page made for its member was refused, because another is signed in by now.
  useEffect(() => setAccountListener(() => void refresh().catch(() => {})), [refresh]);

  // The balance can change while this tab is in the background (admin grants,
  // another tab), so re-read the account whenever the player comes back.
  useEffect(() => {
    let last = 0;
    const onReturn = () => {
      // Switching tabs fires both events; one request is enough.
      if (document.visibilityState !== 'visible' || Date.now() - last < 2000) return;
      last = Date.now();
      refresh().catch(() => {});
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
    };
  }, [refresh]);

  // A request this page made for its member was refused, because another is signed in by now.
  useEffect(() => setAccountListener(() => void refresh().catch(() => {})), [refresh]);

  // The realtime socket lives as long as this member's sign-in here. The wallet or the account changed (an admin grant,
  // a table's cash-out, VIP): the account is read again, once for a burst, never adjusted from the event. So it is when
  // the socket comes back, for what changed while it was down.
  useEffect(() => {
    if (!meId) return;
    const again = coalesced(refresh);
    startRealtime(meId, () => void again());
    const offs = [onRealtime('wallet.changed', () => void again()), onRealtime('account.changed', () => void again()), onRealtimeResync(() => void again())];
    return () => {
      for (const off of offs) off();
      stopRealtime();
    };
  }, [meId, refresh]);

  // A choice not saved yet ends with the sign-in it was made in, and until then shows before the account's language.
  useEffect(() => {
    saving.current = null;
    if (chosen.current && chosen.current.by !== meId) chosen.current = null;
  }, [meId]);
  useEffect(() => {
    if (me) setLocale(chosen.current?.locale ?? me.locale);
  }, [me?.locale]); // eslint-disable-line react-hooks/exhaustive-deps

  const logout = useCallback(async () => {
    // Settings changed here and not saved yet go first, while the session is still this account's (at most 2 s).
    await flushSettings(2_000).catch(() => {});
    // Once signed out (or the sign-in was already gone): pushes stop in this browser and what was shown goes (the server
    // dropped this sign-in's registration with it). A sign-out that failed keeps them: the member is still signed in. A
    // push arriving in between is not shown either: the worker asks the site first.
    await api('/api/auth/logout', { body: {} }).catch((e: unknown) => {
      if (!(e instanceof ApiError && e.status === 401)) throw e;
    });
    await Promise.race([import('./push').then((m) => m.pushSignOut()), new Promise((r) => setTimeout(r, 1_500))]).catch(() => {});
    // At once: the page left behind asks to sign in and to come back to it (RequireAuth) before the caller goes on to
    // the sign-in page, which then keeps no page to come back to. Signed out by hand, the next sign-in starts anew.
    flushSync(() => put(null));
  }, [put]);

  const chooseLocale = useCallback(
    (l: MeDto['locale']) => {
      setLocale(l);
      if (!meId || (!chosen.current && meLocale === l)) return;
      chosen.current = { by: meId, locale: l };
      void saveLocale();
    },
    [setLocale, meId, meLocale, saveLocale],
  );

  const [kept, setKept] = useState<string | null>(null);
  const keepSignedOut = useCallback((path: string) => {
    setKept(path);
    return () => setKept((k) => (k === path ? null : k));
  }, []);

  const value = useMemo(
    () => ({ me, loading, failed, refresh, setMe: put, logout, chooseLocale, kept, keepSignedOut }),
    [me, loading, failed, refresh, put, logout, chooseLocale, kept, keepSignedOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('AuthProvider missing');
  return v;
}

/** Signs out and goes to the sign-in page. `failed`: it did not work, for the page to say until the next try or page. */
export function useSignOut() {
  const { logout } = useAuth();
  const nav = useNavigate();
  const { pathname } = useLocation();
  const [state, setState] = useState<'busy' | 'failed' | null>(null);
  useEffect(() => setState((s) => (s === 'failed' ? null : s)), [pathname]);
  async function signOut() {
    setState('busy');
    try {
      await logout();
    } catch {
      return setState('failed');
    }
    nav('/login', { replace: true });
  }
  return { signOut, busy: state === 'busy', failed: state === 'failed' };
}

/** The shell's sign-out, for a page with a button of its own: one at a time, said in the header whatever page shows by then. */
export const ShellSignOut = createContext<ReturnType<typeof useSignOut> | null>(null);
