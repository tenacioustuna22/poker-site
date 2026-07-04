import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getTables, deposit } from '../api';
import { fmt } from '../money';
import './lobby.css';

const QUICK_AMOUNTS = [25, 50, 100];

export const SEAT_DOTS = [
  [50, 98], [16, 86], [2, 50], [16, 14], [38, 2], [62, 2], [84, 14], [98, 50],
];

export function SeatMap({ seats, size = 46 }) {
  return (
    <span
      className="seatmap"
      style={{ width: size, height: size * 0.62 }}
      aria-label={`${seats.filter(Boolean).length} of ${seats.length} seats taken`}
    >
      {seats.map((taken, i) => (
        <i
          key={i}
          className={`seatmap__dot ${taken ? 'seatmap__dot--taken' : ''}`}
          style={{ left: `${SEAT_DOTS[i % 8][0]}%`, top: `${SEAT_DOTS[i % 8][1]}%` }}
        />
      ))}
    </span>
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
          <span className="lob__user">{user.username}</span>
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
    </div>
  );
}
