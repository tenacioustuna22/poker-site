import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  getTables,
  getStats,
  createTable,
  findTableByCode,
  getWallet,
  requestDeposit,
  requestWithdrawal,
  getSubscription,
  subscriptionAction,
  changePassword,
  logoutAll,
  getHands,
  getTransactions,
  setup2fa,
  enable2fa,
  disable2fa,
} from '../api';
import { fmt } from '../money';
import SeatMap from '../components/SeatMap.jsx';
import './lobby.css';

const QUICK_AMOUNTS = [25, 50, 100];

const pct = (n, of) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '—');

const STAKES = [
  { sb: 5, label: '0.05 / 0.10' },
  { sb: 10, label: '0.10 / 0.20' },
  { sb: 25, label: '0.25 / 0.50' },
  { sb: 50, label: '0.50 / 1.00' },
];

function CreateGameModal({ token, user, onClose }) {
  const navigate = useNavigate();
  const [name, setName] = useState(`${user.username}'s game`);
  const [smallBlind, setSmallBlind] = useState(10);
  const [isPrivate, setIsPrivate] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const { table } = await createTable(token, { name, smallBlind, isPrivate });
      navigate(`/table/${table.id}`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Create a game">
      <form className="modal__card" onSubmit={submit}>
        <h2 className="modal__title">Create a game</h2>
        <p className="modal__note">No Limit Hold ’Em, up to 8 seats, zero rake.</p>

        <label className="field create__field">
          <span className="field__label">Game name</span>
          <input
            className="field__input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            required
          />
        </label>

        <div className="field create__field">
          <span className="field__label">Blinds</span>
          <div className="create__stakes">
            {STAKES.map((s) => (
              <button
                key={s.sb}
                type="button"
                className={`chip-btn ${smallBlind === s.sb ? 'chip-btn--on' : ''}`}
                onClick={() => setSmallBlind(s.sb)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <p className="create__hint">Buy-in {fmt(smallBlind * 100)} – {fmt(smallBlind * 400)}</p>
        </div>

        <div className="field create__field">
          <span className="field__label">Visibility</span>
          <div className="seg">
            <button
              type="button"
              className={`seg__btn ${!isPrivate ? 'seg__btn--on' : ''}`}
              onClick={() => setIsPrivate(false)}
            >
              Public
            </button>
            <button
              type="button"
              className={`seg__btn ${isPrivate ? 'seg__btn--on' : ''}`}
              onClick={() => setIsPrivate(true)}
            >
              Private
            </button>
          </div>
          <p className="create__hint">
            {isPrivate
              ? 'Unlisted. Share the invite code shown at the table.'
              : 'Listed in the lobby for anyone to join.'}
          </p>
        </div>

        {error && <p className="error" role="alert">{error}</p>}

        <div className="modal__actions">
          <button type="button" className="chip-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="chip-btn chip-btn--brass" type="submit" disabled={busy}>
            {busy ? 'Setting up…' : 'Create game'}
          </button>
        </div>
      </form>
    </div>
  );
}

function JoinByCode({ token }) {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    setError('');
    try {
      const { table } = await findTableByCode(token, code.trim());
      navigate(`/table/${table.id}`);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <form className="rail-note code-form" onSubmit={submit}>
      <p className="code-form__label">Have an invite code?</p>
      <div className="code-form__row">
        <input
          className="code-form__input"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="ABC123"
          maxLength={6}
          aria-label="Invite code"
        />
        <button className="lob__signout" type="submit" disabled={code.trim().length < 6}>
          Join
        </button>
      </div>
      {error && <p className="code-form__error" role="alert">{error}</p>}
    </form>
  );
}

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
        <button
          className="chip-btn"
          type="button"
          disabled={busy}
          onClick={() => run(async () => setSetup(await setup2fa(token)))}
        >
          Set up two-factor sign-in
        </button>
      ) : (
        <>
          <p className="twofa__state">
            Add this key to your authenticator app (manual entry), then confirm with a code:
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
  return row.vpip ? 'Folded' : 'Folded preflop';
}

function HandHistoryModal({ token, user, onClose }) {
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
          {data?.hands.map((row) => {
            const mine = row.result.showdown?.find((s) => s.playerId === user.id);
            return (
              <div className="hist__row" key={row.id}>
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
                    {mine?.hole ? mine.hole.map((c) => <CardChip key={c} code={c} />) : <span className="hist__mucked">— —</span>}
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
                  <span>{outcomeFor(row, user.id)}</span>
                  <span className="hist__pot">pot {fmt(row.pot)}</span>
                </div>
              </div>
            );
          })}
        </div>

        <button type="button" className="chip-btn profile__close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

function ProfileModal({ token, user, onUser, onClose, onToken, onSignOut, onHistory }) {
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

// The transfer is created by the click handler before this opens; the modal
// only watches it confirm, so remounts can never double-charge.
function DepositModal({ token, transfer, onBalance, onClose }) {
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    let alive = true;
    const poll = setInterval(async () => {
      try {
        const w = await getWallet(token);
        const mine = w.transfers.find((t) => t.id === transfer.id);
        if (mine?.status === 'confirmed' && alive) {
          clearInterval(poll);
          setConfirmed(true);
          onBalance(w.balance);
        }
      } catch {
        /* keep polling */
      }
    }, 1500);
    return () => {
      alive = false;
      clearInterval(poll);
    };
  }, [token, transfer.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Deposit tokens">
      <div className="modal__card">
        <h2 className="modal__title">Deposit {Number(transfer.amount).toFixed(2)} tokens</h2>
        <p className="modal__note">
          Send exactly {Number(transfer.amount).toFixed(2)} to this address. Tokens are credited
          1:1 after the network confirms.
        </p>
        <p className="wallet__address" aria-label="Deposit address">{transfer.address}</p>
        <p className={`wallet__status ${confirmed ? 'wallet__status--ok' : ''}`} role="status">
          {confirmed ? 'Confirmed — tokens credited.' : 'Waiting for network confirmation…'}
        </p>
        <div className="modal__actions">
          <span />
          <button type="button" className="chip-btn chip-btn--brass" onClick={onClose}>
            {confirmed ? 'Done' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}

function WithdrawModal({ token, balance, onBalance, onClose }) {
  const [amount, setAmount] = useState('');
  const [address, setAddress] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await requestWithdrawal(token, Number(amount), address);
      const w = await getWallet(token);
      onBalance(w.balance);
      setSent(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Withdraw tokens">
      <form className="modal__card" onSubmit={submit}>
        <h2 className="modal__title">Withdraw tokens</h2>
        {sent ? (
          <p className="wallet__status wallet__status--ok" role="status">
            Sent. The transfer confirms on the network shortly.
          </p>
        ) : (
          <>
            <p className="modal__note">
              You have {Number(balance).toFixed(2)} tokens. Withdrawals convert 1:1.
            </p>
            <label className="field create__field">
              <span className="field__label">Amount</span>
              <input
                className="field__input"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                required
              />
            </label>
            <label className="field create__field">
              <span className="field__label">Send to address</span>
              <input
                className="field__input"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Your wallet address"
                required
              />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
          </>
        )}
        <div className="modal__actions">
          <button type="button" className="chip-btn" onClick={onClose} disabled={busy}>
            {sent ? 'Done' : 'Cancel'}
          </button>
          {!sent && (
            <button
              className="chip-btn chip-btn--brass"
              type="submit"
              disabled={busy || !(Number(amount) > 0)}
            >
              {busy ? 'Sending…' : 'Withdraw'}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

const TX_LABELS = {
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  buy_in: 'Buy-in',
  cash_out: 'Cash-out',
  top_up: 'Top-up',
  subscription: 'Membership',
};

function TransactionsModal({ token, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    getTransactions(token)
      .then(({ transactions }) => setRows(transactions))
      .catch((err) => setError(err.message));
  }, [token]);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Transaction history">
      <div className="modal__card modal__card--wide">
        <p className="rail-card__label">Wallet</p>
        <h2 className="profile__name">Transaction history</h2>
        {error && <p className="error" role="alert">{error}</p>}
        {!rows && !error && <p className="profile__wait">Adding it up…</p>}
        {rows?.length === 0 && <p className="profile__wait">Nothing yet — make a deposit to get started.</p>}
        <div className="hist">
          {rows?.map((t) => (
            <div className="tx__row" key={t.id}>
              <span className="tx__what">
                {TX_LABELS[t.type] ?? t.type}
                {t.table_name && <i className="tx__table"> · {t.table_name}</i>}
              </span>
              <span className="hist__when">
                {new Date(t.created_at).toLocaleString('en-US', {
                  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
                })}
              </span>
              <b className={Number(t.amount) > 0 ? 'hist__net--up' : 'hist__net--down'}>
                {Number(t.amount) > 0 ? '+' : ''}{Number(t.amount).toFixed(2)}
              </b>
            </div>
          ))}
        </div>
        <button type="button" className="chip-btn profile__close" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

function WalletCard({ token, balance, onBalance }) {
  const [custom, setCustom] = useState('');
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');

  async function startDeposit(amount) {
    setError('');
    try {
      const { transfer } = await requestDeposit(token, amount);
      setModal({ type: 'deposit', transfer });
      setCustom('');
    } catch (err) {
      setError(err.message);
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
          <button key={a} type="button" className="chip-btn" onClick={() => startDeposit(a)}>
            +{a}
          </button>
        ))}
      </div>
      <form
        className="rail-card__custom"
        onSubmit={(e) => {
          e.preventDefault();
          if (Number(custom) > 0) startDeposit(Number(custom));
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
        <button className="chip-btn chip-btn--brass" type="submit" disabled={!(Number(custom) > 0)}>
          Deposit
        </button>
      </form>
      <div className="wallet__links">
        <button type="button" className="wallet__withdraw" onClick={() => setModal({ type: 'withdraw' })}>
          Withdraw tokens
        </button>
        <button type="button" className="wallet__withdraw" onClick={() => setModal({ type: 'history' })}>
          History
        </button>
      </div>
      {error && <p className="rail-card__error" role="alert">{error}</p>}

      {modal?.type === 'deposit' && (
        <DepositModal
          token={token}
          transfer={modal.transfer}
          onBalance={onBalance}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === 'withdraw' && (
        <WithdrawModal
          token={token}
          balance={balance}
          onBalance={onBalance}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === 'history' && <TransactionsModal token={token} onClose={() => setModal(null)} />}
    </div>
  );
}

const shortDate = (iso) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function MembershipCard({ token }) {
  const [sub, setSub] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getSubscription(token)
      .then(({ subscription }) => setSub(subscription))
      .catch((err) => setError(err.message));
  }, [token]);

  async function doAction(action, plan) {
    setError('');
    setBusy(true);
    try {
      const { subscription } = await subscriptionAction(token, action, plan);
      setSub(subscription);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!sub && !error) return null;

  if (sub?.trialAvailable) {
    return (
      <div className="member">
        <p className="code-form__label">Membership · zero rake</p>
        <p className="member__line">Your first month is free</p>
        <p className="member__detail">
          Accept the free month to take a seat. After it ends you’ll be auto-enrolled at{' '}
          {sub.prices.monthly}/mo from your token balance unless you cancel — cancel during the
          free month and it ends immediately.
        </p>
        {error && <p className="code-form__error" role="alert">{error}</p>}
        <div className="member__actions">
          <button
            type="button"
            className="create-btn member__start"
            disabled={busy}
            onClick={() => doAction('trial')}
          >
            Start my free month
          </button>
        </div>
      </div>
    );
  }

  let line = 'Membership ended';
  let detail = 'Renew to take a seat at any table.';
  if (sub?.active) {
    if (sub.inGrace) {
      line = `Renewal due · access ends ${shortDate(sub.graceUntil)}`;
      detail = 'Your balance couldn’t cover the renewal. Add tokens and it renews on its own.';
    } else if (sub.inTrial) {
      line = `Free month · ends ${shortDate(sub.periodEnd)}`;
      detail = sub.autoRenew
        ? `Then ${sub.prices.monthly}/mo from your balance. Cancel now and it ends today.`
        : 'Canceling — ends today.';
    } else if (sub.autoRenew) {
      line = `${sub.plan === 'yearly' ? 'Yearly' : 'Monthly'} · renews ${shortDate(sub.periodEnd)}`;
      detail = `${sub.plan === 'yearly' ? sub.prices.yearly + '/yr' : sub.prices.monthly + '/mo'} from your balance.${
        sub.plan === 'monthly' ? ' Switching to yearly credits your unused month.' : ''
      }`;
    } else {
      line = `Ends ${shortDate(sub.periodEnd)}`;
      detail = 'Auto-renew is off.';
    }
  }

  return (
    <div className="member">
      <p className="code-form__label">Membership · zero rake</p>
      <p className="member__line">{line}</p>
      <p className="member__detail">{detail}</p>
      {error && <p className="code-form__error" role="alert">{error}</p>}
      <div className="member__actions">
        {sub?.active && sub.inGrace && (
          <button
            type="button"
            className="lob__signout"
            disabled={busy}
            onClick={() => doAction('purchase', sub.plan ?? 'monthly')}
          >
            Renew now
          </button>
        )}
        {sub?.active && sub.autoRenew && (
          <>
            {sub.plan === 'monthly' && (
              <button
                type="button"
                className="lob__signout"
                disabled={busy}
                onClick={() => doAction('purchase', 'yearly')}
              >
                Go yearly · {sub.prices.yearly}
              </button>
            )}
            <button
              type="button"
              className="member__cancel"
              disabled={busy}
              onClick={() => doAction('cancel')}
            >
              Cancel
            </button>
          </>
        )}
        {sub?.active && !sub.autoRenew && (
          <button type="button" className="lob__signout" disabled={busy} onClick={() => doAction('resume')}>
            Resume auto-renew
          </button>
        )}
        {sub && !sub.active && (
          <>
            <button
              type="button"
              className="lob__signout"
              disabled={busy}
              onClick={() => doAction('purchase', 'monthly')}
            >
              Renew · {sub.prices.monthly}/mo
            </button>
            <button
              type="button"
              className="lob__signout"
              disabled={busy}
              onClick={() => doAction('purchase', 'yearly')}
            >
              Yearly · {sub.prices.yearly}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function Lobby({ token, user, onUser, onSignOut, onToken }) {
  const [tables, setTables] = useState(null);
  const [error, setError] = useState('');
  const [profileOpen, setProfileOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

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
          <button
            className="lob__user"
            type="button"
            onClick={() => setProfileOpen(true)}
            title={`${Number(user.token_balance).toFixed(2)} tokens`}
          >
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
            <div>
              <p className="eyebrow">Cash games · No Limit Hold ’Em</p>
              <p className="lob__head-note">Every pot pays out in full.</p>
            </div>
            <button className="create-btn" type="button" onClick={() => setCreateOpen(true)}>
              + Create a game
            </button>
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
          <WalletCard
            token={token}
            balance={user.token_balance}
            onBalance={(b) => onUser({ ...user, token_balance: b })}
          />
          <MembershipCard token={token} />
          <JoinByCode token={token} />
          <div className="rail-note">
            <p className="rail-note__big">$0.00</p>
            <p className="rail-note__small">raked from your pots, this month and every month</p>
          </div>
        </aside>
      </div>

      {profileOpen === true && (
        <ProfileModal
          token={token}
          user={user}
          onUser={onUser}
          onClose={() => setProfileOpen(false)}
          onToken={onToken}
          onSignOut={onSignOut}
          onHistory={() => setProfileOpen('history')}
        />
      )}
      {profileOpen === 'history' && (
        <HandHistoryModal token={token} user={user} onClose={() => setProfileOpen(false)} />
      )}
      {createOpen && <CreateGameModal token={token} user={user} onClose={() => setCreateOpen(false)} />}
    </div>
  );
}
