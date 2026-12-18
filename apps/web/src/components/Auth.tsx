// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The optional login (INKPLOT_PASSWORD on the server). Before a login nothing loads: the app asks
 * for the password first. When a login ends while the app is open (30 days, "log out everywhere",
 * a new password), a dialog asks for it on top of the page, so nothing open is lost: the editor
 * saves again and waiting offline changes go out once the login worked.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { LogIn } from 'lucide-react';
import { api, ApiError, AUTH_REQUIRED_EVENT, AUTH_RESTORED_EVENT, offline, type Settings } from '../api';
import { detectLang, I18nContext, LANGUAGES, makeT, setCurrentLang, useT, type Lang, type TFunc } from '../i18n';
import { useApplyTheme } from '../store';
import { Dialog, errorMessage, Notice } from '../ui';
import { Logo, Wordmark } from './Brand';

/** Language and theme last used on this device: the settings themselves need a login. */
function deviceSettings(): { language: Lang; theme: Settings['theme'] } {
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(localStorage.getItem('inkplot.settings') ?? '{}') as Partial<Settings>;
  } catch {
    // Nothing usable kept.
  }
  const language = LANGUAGES.some((l) => l.value === saved.language) ? saved.language! : detectLang(navigator.language);
  const theme = saved.theme === 'light' || saved.theme === 'dark' ? saved.theme : 'system';
  return { language, theme };
}

function DeviceLocale({ children, theme }: { children: ReactNode; theme?: boolean }) {
  const settings = useMemo(() => deviceSettings(), []);
  useApplyTheme(theme ? settings.theme : null);
  const i18n = useMemo(() => {
    setCurrentLang(settings.language);
    return { t: makeT(settings.language), lang: settings.language };
  }, [settings.language]);
  return <I18nContext.Provider value={i18n}>{children}</I18nContext.Provider>;
}

function loginError(t: TFunc, e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'auth-failed') return t('auth.failed');
    if (e.code === 'auth-throttled') return t('auth.throttled', { minutes: Math.max(1, Math.ceil(Number(e.params?.seconds ?? 60) / 60)) });
    if (e.status === 0) return t('auth.unreachable');
  }
  return errorMessage(e);
}

function LoginForm({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    api.auth.login(password).then(onDone, (err: unknown) => {
      setBusy(false);
      setError(loginError(t, err));
      // Ready to type again.
      input.current?.focus();
      input.current?.select();
    });
  };
  return (
    <form onSubmit={submit} className="section" style={{ gap: 12 }} data-testid="login-form">
      <label className="field">
        <span>{t('auth.password')}</span>
        <input
          ref={input}
          className="input"
          type="password"
          name="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.currentTarget.value)}
          data-testid="login-password"
        />
      </label>
      {error && <Notice kind="err">{error}</Notice>}
      <button className="btn primary" type="submit" disabled={busy || !password} data-testid="login-submit">
        <LogIn size={15} /> {t('auth.submit')}
      </button>
    </form>
  );
}

function LoginPage({ onDone }: { onDone: () => void }) {
  const t = useT();
  useEffect(() => {
    document.title = `${t('auth.title')} · InkPlot`;
    document.querySelector<HTMLInputElement>('[data-testid=login-password]')?.focus();
  }, [t]);
  return (
    <main className="login-page">
      <div className="card section login-card">
        <div className="login-brand" aria-hidden="true">
          <Logo size={40} />
          <Wordmark height={22} />
        </div>
        <h1>{t('auth.title')}</h1>
        <p className="muted" style={{ margin: 0 }}>
          {t('auth.intro')}
        </p>
        <LoginForm onDone={onDone} />
      </div>
    </main>
  );
}

type Gate = 'checking' | 'login' | 'open' | 'expired';

export function AuthGate({ children }: { children: ReactNode }) {
  const [gate, setGate] = useState<Gate>('checking');
  useEffect(() => {
    let cancelled = false;
    api.auth.status().then(
      (s) => {
        if (!cancelled) setGate(s.enabled && !s.loggedIn ? 'login' : 'open');
      },
      // Without the server (offline), the app works from this device's copies as before.
      () => {
        if (!cancelled) setGate('open');
      },
    );
    const required = () => setGate((g) => (g === 'open' ? 'expired' : g));
    window.addEventListener(AUTH_REQUIRED_EVENT, required);
    return () => {
      cancelled = true;
      window.removeEventListener(AUTH_REQUIRED_EVENT, required);
    };
  }, []);
  const loggedIn = () => {
    setGate('open');
    window.dispatchEvent(new Event(AUTH_RESTORED_EVENT));
    void offline.sync();
  };

  if (gate === 'checking') return null;
  if (gate === 'login') {
    return (
      <DeviceLocale theme>
        <LoginPage onDone={loggedIn} />
      </DeviceLocale>
    );
  }
  return (
    <>
      {children}
      {gate === 'expired' && (
        <DeviceLocale>
          <ExpiredDialog onDone={loggedIn} onClose={() => setGate('open')} />
        </DeviceLocale>
      )}
    </>
  );
}

function ExpiredDialog({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const t = useT();
  return (
    <Dialog title={t('auth.expiredTitle')} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        {t('auth.expired')}
      </p>
      <LoginForm onDone={onDone} />
    </Dialog>
  );
}
