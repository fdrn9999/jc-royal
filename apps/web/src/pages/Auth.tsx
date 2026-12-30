import type { MeDto } from '@jc/types';
import { Button, Field, Input } from '@jc/ui';
import { useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { AuthLayout } from '../components/AppShell';
import { PasswordInput } from '../components/PasswordFields';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';

/** The last "자동 로그인" choice on this device, so the box comes back as the member left it. */
const REMEMBER_KEY = 'jc.remember';

export function LoginPage() {
  const { t, err } = useI18n();
  const { setMe } = useAuth();
  const { state } = useLocation();
  // The page asked for goes along to the sign-up and reset pages; that the password was just changed (`reset`) is said here.
  const onward = state?.from ? { from: state.from } : null;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(() => {
    try {
      return localStorage.getItem(REMEMBER_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const me = await api<MeDto>('/api/auth/login', { body: { email, password, remember } });
      try {
        localStorage.setItem(REMEMBER_KEY, remember ? '1' : '0');
      } catch {
        /* the choice is only a convenience for next time */
      }
      setMe(me);
    } catch (x) {
      setError(err(x instanceof ApiError ? x.code : null));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout title={t('auth.login')}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <Field label={t('auth.email')}>{(id) => <Input id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label={t('auth.password')}>{(id) => <PasswordInput id={id} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-ink-100">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="size-5 shrink-0 accent-[var(--color-gold-500)]" data-testid="login-remember" />
          <span>
            {t('auth.remember')}
            <span className="block text-xs text-ink-400">{t('auth.rememberHint')}</span>
          </span>
        </label>
        {error && <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-[#f3b0b2]">{error}</p>}
        {!error && state?.reset && (
          <p role="status" className="rounded-lg border border-gold-500/30 bg-gold-500/5 px-3 py-2 text-sm text-gold-300" data-testid="reset-done">
            {t('auth.resetDone')}
          </p>
        )}
        <Button type="submit" size="lg" loading={busy}>
          {t('auth.login')}
        </Button>
        <div className="flex items-center justify-between text-sm">
          <Link to="/register" state={onward} className="jc-tap -my-2.5 inline-flex min-h-10 items-center text-gold-300 hover:underline">
            {t('nav.register')}
          </Link>
          <Link to="/reset" state={onward} className="jc-tap -my-2.5 inline-flex min-h-10 items-center text-ink-300 hover:text-ivory">
            {t('auth.forgot')}
          </Link>
        </div>
      </form>
    </AuthLayout>
  );
}
