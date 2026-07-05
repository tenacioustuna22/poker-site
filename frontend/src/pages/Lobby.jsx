import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getTables, deposit, getStats } from '../api';
import { fmt } from '../money';
import SeatMap from '../components/SeatMap.jsx';
import './lobby.css';

const QUICK_AMOUNTS = [25, 50, 100];

const pct = (n, of) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '—');

function ProfileModal({ token, user, onClose }) {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    getStats(token)
      .then(({ stats }) => setStats(stats))
      .catch((err) => setError(err.message));
  }, [token]);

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
          </>
        )}

        <button type="button" className="chip-btn profile__close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

function DepositCard({ token, balance, onBalance }) {
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function add(amount) {
    setError('');
    setBusy(true);
    try {
      const { token_balance } = await deposit(token, amount);
      onBalance(token_balance);
      setCustom('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rail-card">
      <p className="rail-card__label">Token balance</p>
      <p className="rail-card__amount">
        {Number(balance).toLocaleString('en-US', { minimumFractionDigits: 2 })}
        <span className="rail-card__unit">tokens</span>
      </p>
      <div className="rail-card__quick">
        {QUICK_AMOUNTS.map((a) => (
          <button key={a} type="button" className="chip-btn" disabled={busy} onClick={() => add(a)}>
            +{a}
          </button>
        ))}
      </div>
      <form
        className="rail-card__custom"
        onSubmit={(e) => {
          e.preventDefault();
          const amount = Number(custom);
          if (amount > 0) add(amount);
        }}
      >
        <input
          className="rail-card__input"
          inputMode="decimal"
          placeholder="Other amount"
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          aria-label="Deposit amount"
        />
        <button className="chip-btn chip-btn--brass" type="submit" disabled={busy || !(Number(custom) > 0)}>
          Add tokens
        </button>
      </form>
      {error && <p className="rail-card__error" role="alert">{error}</p>}
    </div>
  );
}

export default function Lobby({ token, user, onUser, onSignOut }) {
  const [tables, setTables] = useState(null);
  const [error, setError] = useState('');
  const [profileOpen, setProfileOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      getTables(token)
        .then(({ tables }) => alive && setTables(tables))
        .catch((err) => alive && setError(err.message));
    load();
    const id = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [token]);

  return (
    <div className="lob">
      <div className="stage__felt" aria-hidden="true" />
      <header className="lob__bar">
        <div className="brand">
          <span className="brand__pip" aria-hidden="true">♠</span>
          <span className="brand__name">No Rake Club</span>
        </div>
        <div className="lob__bar-right">
          <button className="lob__user" type="button" onClick={() => setProfileOpen(true)}>
            {user.username}
          </button>
          <button className="lob__signout" type="button" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <div className="lob__cols">
        <main className="lob__main" aria-label="Cash game tables">
          <div className="lob__head">
            <p className="eyebrow">Cash games · No Limit Hold ’Em</p>
            <p className="lob__head-note">Every pot pays out in full.</p>
          </div>

          <div className="lob__cols-label" aria-hidden="true">
            <span>Room</span>
            <span>Blinds</span>
            <span>Buy-in</span>
            <span>Seats</span>
          </div>

          {error && <p className="error" role="alert">{error}</p>}
          {tables === null && !error && <p className="lob__empty">Shuffling up…</p>}
          {tables?.map((t) => (
            <Link key={t.id} to={`/table/${t.id}`} className="room-row">
              <span className="room-row__name">
                {t.name}
                <span className="room-row__code">NR{String(t.id).padStart(4, '0')}</span>
              </span>
              <span className="room-row__stake">{fmt(t.smallBlind)} / {fmt(t.bigBlind)}</span>
              <span className="room-row__buyin">{fmt(t.minBuyIn)} – {fmt(t.maxBuyIn)}</span>
              <span className="room-row__seats">
                <SeatMap seats={t.seats} />
                <span className="room-row__count">
                  {t.players}<span className="room-row__of">/{t.maxSeats}</span>
                </span>
              </span>
              <span className="room-row__go" aria-hidden="true">›</span>
            </Link>
          ))}
        </main>

        <aside className="lob__rail">
          <DepositCard
            token={token}
            balance={user.token_balance}
            onBalance={(b) => onUser({ ...user, token_balance: b })}
          />
          <div className="rail-note">
            <p className="rail-note__big">$0.00</p>
            <p className="rail-note__small">raked from your pots, this month and every month</p>
          </div>
        </aside>
      </div>

      {profileOpen && <ProfileModal token={token} user={user} onClose={() => setProfileOpen(false)} />}
    </div>
  );
}
