import { passwordOk } from '@jc/types';
import { Button, Field, Input } from '@jc/ui';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { AuthLayout } from '../components/AppShell';
import { PasswordInput, PasswordMatch, PasswordRules } from '../components/PasswordFields';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';

export function ResetPage() {
  const { t, err } = useI18n();
  const { refresh } = useAuth();
  const [params] = useSearchParams();
  const token = params.get('token');
  const nav = useNavigate();
  const { state } = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [devToken, setDevToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function request(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ ok: true; devToken?: string }>('/api/auth/password-reset/request', { body: { email } });
      setMsg(t('auth.resetSent'));
      setDevToken(r.devToken ?? null);
    } catch (x) {
      setError(err(x instanceof ApiError ? x.code : null));
    } finally {
      setBusy(false);
    }
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/api/auth/password-reset/confirm', { body: { token, newPassword: password } });
      // The reset ended the member's sign-ins, one in this browser too: known before the sign-in page, which sends
      // whoever is signed in on to the lobby.
      await refresh().catch(() => {});
      nav('/login', { replace: true, state: { ...state, reset: true } });
    } catch (x) {
      setError(err(x instanceof ApiError ? x.code : null));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout title={t('auth.reset')}>
      {token ? (
        <form className="flex flex-col gap-4" onSubmit={confirm}>
          <Field label={t('auth.newPassword')}>
            {(id) => (
              <div className="flex flex-col gap-2">
                <PasswordInput id={id} required maxLength={128} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby={`${id}-rules`} />
                <PasswordRules id={`${id}-rules`} value={password} />
              </div>
            )}
          </Field>
          <Field label={t('auth.passwordConfirm')}>
            {(id) => (
              <div className="flex flex-col gap-2">
                <PasswordInput id={id} required maxLength={128} autoComplete="new-password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} aria-describedby={`${id}-match`} />
                <PasswordMatch id={`${id}-match`} password={password} confirm={confirmPw} />
              </div>
            )}
          </Field>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <Button type="submit" size="lg" loading={busy} disabled={!passwordOk(password) || confirmPw !== password}>
            {t('common.save')}
          </Button>
        </form>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={request}>
          <Field label={t('auth.email')}>{(id) => <Input id={id} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          {msg && <p className="text-sm text-ink-200">{msg}</p>}
          {devToken && (
            <p className="rounded-lg border border-gold-500/30 bg-gold-500/5 px-3 py-2 text-xs text-gold-300">
              {t('auth.resetDevToken')}{' '}
              <Link className="underline" state={state} to={`/reset?token=${encodeURIComponent(devToken)}`}>
                /reset?token=…
              </Link>
            </p>
          )}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <Button type="submit" size="lg" loading={busy}>
            {t('auth.resetRequest')}
          </Button>
          <Link to="/login" state={state} className="text-center text-sm text-ink-300 hover:text-ivory">
            {t('nav.login')}
          </Link>
        </form>
      )}
    </AuthLayout>
  );
}
