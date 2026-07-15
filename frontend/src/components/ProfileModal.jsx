import { useEffect, useState } from 'react';
import {
  getStats,
  setStatsPublic,
  changePassword,
  logoutAll,
  getHands,
  setup2fa,
  enable2fa,
  disable2fa,
} from '../api';
import { fmt } from '../money';
import '../pages/lobby.css';

// The player's own profile — stats, visibility, password, 2FA — shared by the
// lobby and the table page so the two can never drift apart.

const pct = (n, of) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '—');

function TwoFactorBlock({ token, user, onUser }) {
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(fn, doneMsg) {
    setError('');
    setMessage('');
    setBusy(true);
    try {
      await fn();
      setCode('');
      if (doneMsg) setMessage(doneMsg);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (user.totp_enabled) {
    return (
      <div className="twofa">
        <p className="twofa__state">Two-factor is <b>on</b> — sign-ins need your authenticator.</p>
        <div className="profile__secActions">
          <input
            className="field__input profile__pw"
            inputMode="numeric"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Code to turn off"
            aria-label="Authenticator code"
          />
          <button
            className="chip-btn"
            type="button"
            disabled={busy || code.length !== 6}
            onClick={() =>
              run(async () => {
                await disable2fa(token, code.trim());
                onUser({ ...user, totp_enabled: false });
              }, 'Two-factor turned off.')
            }
          >
            Turn off 2FA
          </button>
        </div>
        {error && <p className="rail-card__error" role="alert">{error}</p>}
        {message && <p className="profile__ok" role="status">{message}</p>}
      </div>
    );
  }

  return (
    <div className="twofa">
      {!setup ? (
        <>
          <p className="twofa__state">
            Two-factor sign-in asks for a 6-digit code from an authenticator app on your phone
            (Google Authenticator, Authy, etc.) on top of your password.
          </p>
          <button
            className="chip-btn"
            type="button"
            disabled={busy}
            onClick={() => run(async () => setSetup(await setup2fa(token)))}
          >
            Set up two-factor sign-in
          </button>
        </>
      ) : (
        <>
          <p className="twofa__state">
            In your authenticator app, add a new account and choose "Enter a setup key" (some
            apps call this "manual entry"). Name it "No Rake Club" and paste in the key below,
            then type the 6-digit code the app shows to confirm.
          </p>
          <p className="wallet__address">{setup.secret}</p>
          <div className="profile__secActions">
            <input
              className="field__input profile__pw"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="6-digit code"
              aria-label="Authenticator code"
            />
            <button
              className="chip-btn chip-btn--brass"
              type="button"
              disabled={busy || code.length !== 6}
              onClick={() =>
                run(async () => {
                  await enable2fa(token, code.trim());
                  setSetup(null);
                  onUser({ ...user, totp_enabled: true });
                }, 'Two-factor is on.')
              }
            >
              Confirm
            </button>
          </div>
        </>
      )}
      {error && <p className="rail-card__error" role="alert">{error}</p>}
      {message && <p className="profile__ok" role="status">{message}</p>}
    </div>
  );
}

function SecuritySection({ token, onToken, onSignOut }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const { token: fresh } = await changePassword(token, current, next);
      onToken(fresh);
      setMessage('Password updated — every other session was signed out.');
      setCurrent('');
      setNext('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="profile__security" onSubmit={submit}>
      <p className="rail-card__label">Security</p>
      <input
        className="field__input profile__pw"
        type="password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
        autoComplete="current-password"
        placeholder="Current password"
        aria-label="Current password"
      />
      <input
        className="field__input profile__pw"
        type="password"
        value={next}
        onChange={(e) => setNext(e.target.value)}
        autoComplete="new-password"
        placeholder="New password (8+ characters)"
        aria-label="New password"
      />
      {error && <p className="rail-card__error" role="alert">{error}</p>}
      {message && <p className="profile__ok" role="status">{message}</p>}
      <div className="profile__secActions">
        <button className="chip-btn" type="submit" disabled={busy || !current || next.length < 8}>
          Change password
        </button>
        <button
          className="chip-btn"
          type="button"
          disabled={busy}
          onClick={async () => {
            await logoutAll(token).catch(() => {});
            onSignOut();
          }}
        >
          Sign out everywhere
        </button>
      </div>
    </form>
  );
}

const SUIT_GLYPH = { s: '♠', h: '♥', d: '♦', c: '♣' };

function CardChip({ code }) {
  const rank = code.slice(0, -1) === 'T' ? '10' : code.slice(0, -1);
  const suit = code.slice(-1);
  return (
    <span className={`hist__card ${suit === 'h' || suit === 'd' ? 'hist__card--red' : ''}`}>
      {rank}{SUIT_GLYPH[suit]}
    </span>
  );
}

function outcomeFor(row, userId) {
  const mine = row.result.showdown?.find((s) => s.playerId === userId);
  if (row.won) {
    if (mine?.hand) return `Won — ${mine.hand}`;
    return row.result.reason === 'folds' ? 'Won — everyone folded' : 'Won';
  }
  if (mine) return `Lost — ${mine.hand}`;
  // The recorded street is the truth; hands from before it was recorded fall
  // back to the old guess (which misread a checked-in big blind's later fold
  // as "preflop").
  if (row.folded_street) {
    return row.folded_street === 'preflop' ? 'Folded preflop' : `Folded on the ${row.folded_street}`;
  }
  return row.vpip ? 'Folded' : 'Folded preflop';
}

function HandRow({ row, userId }) {
  const mine = row.result.showdown?.find((s) => s.playerId === userId);
  // Your own cards, folded or not — the record keeps them now. Showdown holes
  // cover hands from before that.
  const hole = row.hole ?? mine?.hole;
  return (
    <div className="hist__row">
      <div className="hist__top">
        <span className="hist__table">{row.table_name}</span>
        <span className="hist__when">
          {new Date(row.played_at).toLocaleString('en-US', {
            month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
          })}
        </span>
      </div>
      <div className="hist__mid">
        <span className="hist__cards">
          {hole ? hole.map((c) => <CardChip key={c} code={c} />) : <span className="hist__mucked">— —</span>}
          <span className="hist__sep" aria-hidden="true">│</span>
          {row.board.length > 0
            ? row.board.map((c) => <CardChip key={c} code={c} />)
            : <span className="hist__mucked">no flop</span>}
        </span>
        <b className={row.chips_delta > 0 ? 'hist__net--up' : row.chips_delta < 0 ? 'hist__net--down' : ''}>
          {row.chips_delta > 0 ? '+' : ''}{fmt(row.chips_delta)}
        </b>
      </div>
      <div className="hist__bottom">
        <span>{outcomeFor(row, userId)}</span>
        <span className="hist__pot">pot {fmt(row.pot)}</span>
      </div>
    </div>
  );
}

export function HandHistoryModal({ token, user, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    getHands(token)
      .then(setData)
      .catch((err) => setError(err.message));
  }, [token]);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Hand history">
      <div className="modal__card modal__card--wide">
        <p className="rail-card__label">Hand history</p>
        <h2 className="profile__name">Your last {data?.hands.length ?? ''} hands</h2>

        {error && <p className="error" role="alert">{error}</p>}
        {!data && !error && <p className="profile__wait">Dealing them back out…</p>}
        {data?.hands.length === 0 && (
          <p className="profile__wait">No hands yet — take a seat and play one.</p>
        )}

        <div className="hist">
          {data?.hands.map((row) => (
            <HandRow key={row.id} row={row} userId={user.id} />
          ))}
        </div>

        <button type="button" className="chip-btn profile__close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

export function ProfileModal({ token, user, onUser, onClose, onToken, onSignOut, onHistory }) {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');
  const [visBusy, setVisBusy] = useState(false);

  useEffect(() => {
    getStats(token)
      .then(({ stats }) => setStats(stats))
      .catch((err) => setError(err.message));
  }, [token]);

  async function toggleVisibility() {
    setVisBusy(true);
    setError('');
    try {
      const { stats_public } = await setStatsPublic(token, !user.stats_public);
      onUser({ ...user, stats_public });
    } catch (err) {
      setError(err.message);
    }
    setVisBusy(false);
  }

  const net = stats ? stats.net_chips : 0;

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Your profile">
      <div className="modal__card profile">
        <p className="rail-card__label">Player profile</p>
        <h2 className="profile__name">{user.username}</h2>

        {error && <p className="error" role="alert">{error}</p>}
        {!stats && !error && <p className="profile__wait">Counting your chips…</p>}

        {stats && (
          <>
            <div className="profile__grid">
              <div className="profile__stat">
                <span className="profile__value">{pct(stats.hands_participated, stats.hands_played)}</span>
                <span className="profile__label" title="Hands where you voluntarily put chips in preflop">VPIP</span>
              </div>
              <div className="profile__stat">
                <span className="profile__value">{pct(stats.pfr_n, stats.hands_played)}</span>
                <span className="profile__label" title="Hands you opened with a raise preflop">PFR</span>
              </div>
              <div className="profile__stat">
                <span className="profile__value">{pct(stats.cbet_n, stats.cbet_opp_n)}</span>
                <span className="profile__label" title="How often you bet the flop after raising preflop">C-bet</span>
              </div>
              <div className="profile__stat">
                <span className="profile__value">{pct(stats.showdown_n, stats.saw_flop_n)}</span>
                <span className="profile__label" title="How often you reached showdown after seeing the flop">WTSD</span>
              </div>
            </div>

            <div className="profile__row">
              <span>Hands played</span>
              <b>{stats.hands_played}</b>
            </div>
            <div className="profile__row">
              <span>Hands participated</span>
              <b>{stats.hands_participated}</b>
            </div>
            <div className="profile__row">
              <span>Hands won</span>
              <b>{stats.hands_won}</b>
            </div>
            <div className="profile__row">
              <span>Net at the tables</span>
              <b className={net > 0 ? 'profile__net--up' : net < 0 ? 'profile__net--down' : ''}>
                {net > 0 ? '+' : ''}{fmt(net)}
              </b>
            </div>

            <div className="profile__vis">
              {user.stats_public && (
                <p className="profile__visNote">
                  Your stats are public — public players can view them at the table, and you can
                  view theirs.
                </p>
              )}
              <button type="button" className="member__start" disabled={visBusy} onClick={toggleVisibility}>
                {user.stats_public ? 'Make stats private' : 'Make stats public'}
              </button>
            </div>
          </>
        )}

        <SecuritySection token={token} onToken={onToken} onSignOut={onSignOut} />
        <TwoFactorBlock token={token} user={user} onUser={onUser} />

        <div className="profile__secActions profile__close">
          <button type="button" className="chip-btn" onClick={onHistory}>
            Hand history
          </button>
          <button type="button" className="chip-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
