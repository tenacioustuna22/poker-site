import { useEffect, useRef, useState } from 'react';
import { register, login, getMe } from './api';
import './index.css';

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
      <p className="eyebrow">Flat monthly · Zero rake</p>
      <h1 className="hero__title">
        The house<br />takes nothing.
      </h1>
      <p className="hero__sub">
        One flat membership. Every hand rake-free. Whatever you win at the table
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

  const isRegister = mode === 'register';

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const fn = isRegister ? register : login;
      const { token, user } = await fn(username.trim(), password);
      localStorage.setItem('token', token);
      onAuthed(user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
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

        {error && <p className="error" role="alert">{error}</p>}

        <button className="submit" type="submit" disabled={busy}>
          {busy ? 'One moment…' : isRegister ? 'Create account' : 'Sign in'}
        </button>
      </form>

      <p className="card__foot">
        {isRegister
          ? 'Your first month is on us. Cancel anytime.'
          : 'New here? Create an account — first month free.'}
      </p>
    </div>
  );
}

function Dashboard({ user, onSignOut }) {
  const balance = Number(user.token_balance ?? 0);
  return (
    <div className="card card--in">
      <p className="eyebrow">You’re seated</p>
      <h2 className="dash__hi">Welcome, {user.username}.</h2>
      <div className="balance">
        <span className="balance__label">Token balance</span>
        <span className="balance__amount">
          {balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          <span className="balance__unit">tokens</span>
        </span>
      </div>
      <p className="dash__note">
        Add tokens to take a seat at a table. Nothing gets raked from a pot you win.
      </p>
      <button className="submit submit--ghost" type="button" onClick={onSignOut}>
        Sign out
      </button>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) { setChecking(false); return; }
    getMe(token)
      .then(({ user }) => setUser(user))
      .catch(() => localStorage.removeItem('token'))
      .finally(() => setChecking(false));
  }, []);

  function signOut() {
    localStorage.removeItem('token');
    setUser(null);
  }

  return (
    <main className="stage">
      <div className="stage__felt" aria-hidden="true" />
      <div className="layout">
        <Hero />
        <div className="panel">
          {checking ? (
            <div className="card card--wait"><p className="dash__note">Dealing you in…</p></div>
          ) : user ? (
            <Dashboard user={user} onSignOut={signOut} />
          ) : (
            <AuthCard onAuthed={setUser} />
          )}
        </div>
      </div>
    </main>
  );
}
