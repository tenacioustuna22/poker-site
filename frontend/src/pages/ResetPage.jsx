import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { resetPassword } from '../api';

export default function ResetPage() {
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get('token') ?? '');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await resetPassword(code.trim(), password);
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="stage">
      <div className="stage__felt" aria-hidden="true" />
      <div className="panel" style={{ position: 'relative', zIndex: 1 }}>
        <div className="card">
          <h2 className="dash__hi">Choose a new password</h2>
          {done ? (
            <>
              <p className="dash__note">
                Password updated. Every session was signed out — sign back in with the new one.
              </p>
              <Link className="submit submit--ghost" style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }} to="/">
                Go to sign in
              </Link>
            </>
          ) : (
            <form className="form" onSubmit={submit}>
              <p className="dash__note" style={{ margin: 0 }}>
                Enter the one-time code the host gave you. It works once and expires
                after an hour.
              </p>
              <label className="field">
                <span className="field__label">Reset code</span>
                <input
                  className="field__input"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="From the host"
                  maxLength={8}
                  autoComplete="one-time-code"
                  required
                />
              </label>
              <label className="field">
                <span className="field__label">New password</span>
                <input
                  className="field__input"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  required
                />
              </label>
              {error && <p className="error" role="alert">{error}</p>}
              <button className="submit" type="submit" disabled={busy}>
                {busy ? 'One moment…' : 'Set new password'}
              </button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
