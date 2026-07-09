import { useEffect, useRef, useState } from 'react';
import { register, login, forgotPassword } from '../api';

const TYPICAL_RAKE = 3.75;

function RakeTicker() {
  const [rake, setRake] = useState(0);
  const raf = useRef(0);

  useEffect(() => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) {
      setRake(TYPICAL_RAKE);
      return;
    }
    const start = performance.now();
    const duration = 1600;
    const tick = (now) => {
      const t = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      setRake(TYPICAL_RAKE * eased);
      if (t < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, []);

  return (
    <div className="ticker" aria-label="Rake comparison per hour of play">
      <p className="ticker__caption">What the rake would’ve cost you, per hour</p>
      <div className="ticker__row">
        <span className="ticker__label">Typical site</span>
        <span className="ticker__value ticker__value--loss">−${rake.toFixed(2)}</span>
      </div>
      <div className="ticker__row ticker__row--ours">
        <span className="ticker__label">This table</span>
        <span className="ticker__value ticker__value--zero">$0.00</span>
      </div>
    </div>
  );
}

function Hero() {
  return (
    <div className="hero">
      <div className="brand">
        <span className="brand__pip" aria-hidden="true">♠</span>
        <span className="brand__name">No Rake Club</span>
      </div>
      <p className="eyebrow">Private club · Zero rake</p>
      <h1 className="hero__title">
        The house<br />takes nothing.
      </h1>
      <p className="hero__sub">
        A private table for friends. Every hand rake-free. Whatever you win
        is yours to keep — down to the last chip.
      </p>
      <RakeTicker />
    </div>
  );
}

function AuthCard({ onAuthed }) {
  const [mode, setMode] = useState('signin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState('');
  const [invite, setInvite] = useState('');

  const isRegister = mode === 'register';

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = isRegister
        ? await register(username.trim(), password, invite.trim())
        : await login(username.trim(), password, needsCode ? code.trim() : undefined);
      if (res.requires2fa) {
        setNeedsCode(true);
        return;
      }
      onAuthed(res.token, res.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleForgot(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await forgotPassword(username.trim());
      setResetSent(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (mode === 'forgot') {
    return (
      <div className="card">
        <h2 className="dash__hi">Reset your password</h2>
        {resetSent ? (
          <p className="dash__note">
            If that account exists, a reset link has been issued. On this local build it appears
            in the server log.
          </p>
        ) : (
          <form className="form" onSubmit={handleForgot}>
            <label className="field">
              <span className="field__label">Username</span>
              <input
                className="field__input"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                required
              />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="submit" type="submit" disabled={busy}>
              {busy ? 'One moment…' : 'Send reset link'}
            </button>
          </form>
        )}
        <button
          className="submit submit--ghost"
          type="button"
          onClick={() => { setMode('signin'); setResetSent(false); setError(''); }}
        >
          Back to sign in
        </button>
      </div>
    );
  }

  return (
    <div className="card">
      <div className="seg" role="tablist" aria-label="Sign in or create account">
        <button
          role="tab"
          aria-selected={!isRegister}
          className={`seg__btn ${!isRegister ? 'seg__btn--on' : ''}`}
          onClick={() => { setMode('signin'); setError(''); }}
          type="button"
        >
          Sign in
        </button>
        <button
          role="tab"
          aria-selected={isRegister}
          className={`seg__btn ${isRegister ? 'seg__btn--on' : ''}`}
          onClick={() => { setMode('register'); setError(''); }}
          type="button"
        >
          Create account
        </button>
      </div>

      <form className="form" onSubmit={handleSubmit}>
        <label className="field">
          <span className="field__label">Username</span>
          <input
            className="field__input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            placeholder="3–32 characters"
            required
          />
        </label>

        <label className="field">
          <span className="field__label">Password</span>
          <input
            className="field__input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={isRegister ? 'new-password' : 'current-password'}
            placeholder={isRegister ? 'At least 8 characters' : 'Your password'}
            required
          />
        </label>

        {isRegister && (
          <label className="field">
            <span className="field__label">Invite code</span>
            <input
              className="field__input"
              value={invite}
              onChange={(e) => setInvite(e.target.value.toUpperCase())}
              placeholder="From the host"
              maxLength={8}
              required
            />
          </label>
        )}

        {needsCode && !isRegister && (
          <label className="field">
            <span className="field__label">Authenticator code</span>
            <input
              className="field__input"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="6-digit code"
              autoComplete="one-time-code"
              required
            />
          </label>
        )}

        {error && <p className="error" role="alert">{error}</p>}

        <button className="submit" type="submit" disabled={busy}>
          {busy ? 'One moment…' : isRegister ? 'Create account' : needsCode ? 'Verify code' : 'Sign in'}
        </button>
      </form>

      <p className="card__foot">
        {isRegister
          ? 'Invite-only — the host deals you in with tokens and a seat.'
          : 'New here? Create an account with your invite code.'}
      </p>
      {!isRegister && (
        <p className="card__foot">
          <button
            type="button"
            className="card__link"
            onClick={() => { setMode('forgot'); setError(''); }}
          >
            Forgot your password?
          </button>
        </p>
      )}
    </div>
  );
}

export default function Landing({ onAuthed }) {
  return (
    <main className="stage">
      <div className="stage__felt" aria-hidden="true" />
      <div className="layout">
        <Hero />
        <div className="panel">
          <AuthCard onAuthed={onAuthed} />
        </div>
      </div>
    </main>
  );
}
