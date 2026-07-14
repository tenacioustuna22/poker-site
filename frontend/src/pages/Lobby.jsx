import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  getTables,
  getStakes,
  getStats,
  getLeaderboard,
  createTable,
  findTableByCode,
  changePassword,
  logoutAll,
  getHands,
  getTransactions,
  renewMembership,
  setStatsPublic,
  setup2fa,
  enable2fa,
  disable2fa,
} from '../api';
import { fmt } from '../money';
import SeatMap from '../components/SeatMap.jsx';
import './lobby.css';

const pct = (n, of) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '—');

function CreateGameModal({ token, user, onClose }) {
  const navigate = useNavigate();
  const [name, setName] = useState(`${user.username}'s game`);
  // The tiers come from the server, so the game you open at "Medium" is the
  // same game as the house Medium table rather than a second opinion about it.
  const [stakes, setStakes] = useState(null);
  const [smallBlind, setSmallBlind] = useState(null);
  const [bigBlind, setBigBlind] = useState(null);
  const [sbDraft, setSbDraft] = useState('');
  const [bbDraft, setBbDraft] = useState('');
  const [minBuy, setMinBuy] = useState('');
  const [maxBuy, setMaxBuy] = useState('');
  const [custom, setCustom] = useState(false);
  const [seats, setSeats] = useState(8);
  const [isPrivate, setIsPrivate] = useState(false);
  const [sevenDeuce, setSevenDeuce] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getStakes(token)
      .then((s) => {
        // The frontend deploys the moment it is built, but the server only
        // changes on a service restart — so briefly, an old server can answer
        // with a shape this build does not expect. Missing numbers here would
        // render as NaN in the copy below; refusing the answer keeps the form
        // on the tiers (which never lie) until the server catches up.
        if (!Array.isArray(s?.tiers) || !s.tiers.length || s.buyIn?.cap == null || s.blinds?.maxBb == null) {
          throw new Error('The club is mid-update — give it a moment and reopen this.');
        }
        setStakes(s);
        const pick = s.tiers.find((t) => t.tier === 'Small') ?? s.tiers[0];
        setSmallBlind(pick.smallBlind);
        setBigBlind(pick.bigBlind);
        setSbDraft(String(pick.smallBlind / 100));
        setBbDraft(String(pick.bigBlind / 100));
        setMinBuy(String(pick.minBuyIn / 100));
        setMaxBuy(String(pick.maxBuyIn / 100));
      })
      .catch((err) => setError(err.message));
  }, [token]);

  const tier =
    stakes?.tiers.find((t) => t.smallBlind === smallBlind && t.bigBlind === bigBlind) ?? null;
  const ready = stakes !== null && smallBlind !== null;

  function pickTier(t) {
    setSmallBlind(t.smallBlind);
    setBigBlind(t.bigBlind);
    setSbDraft(String(t.smallBlind / 100));
    setBbDraft(String(t.bigBlind / 100));
    setMinBuy(String(t.minBuyIn / 100));
    setMaxBuy(String(t.maxBuyIn / 100));
    setCustom(false);
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      // Custom mode sends exactly what is typed. An early version kept the
      // typed text and a parsed copy separately and only committed "valid"
      // values — so typing 0 showed 0 and quietly submitted the previous
      // blind. What you see is what the server gets; the server judges it.
      const { table } = await createTable(token, {
        name,
        smallBlind: custom ? Math.round(Number(sbDraft) * 100) : smallBlind,
        bigBlind: custom ? Math.round(Number(bbDraft) * 100) : bigBlind,
        isPrivate,
        sevenDeuce,
        minBuyIn: Math.round(Number(minBuy) * 100),
        maxBuyIn: Math.round(Number(maxBuy) * 100),
        maxSeats: seats,
      });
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
        <p className="modal__note">No Limit Texas Hold ‘Em</p>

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

        {ready && (
          <div className="field create__field">
            <div className="create__buyinHead">
              <span className="field__label">{custom ? 'Your own stakes' : 'Stakes'}</span>
              <button
                type="button"
                className="create__customBtn"
                onClick={() => (custom ? pickTier(tier ?? stakes.tiers[0]) : setCustom(true))}
              >
                {custom ? '‹ Back to the standard tiers' : 'Set my own'}
              </button>
            </div>

            {/* One or the other, never both — the tiers are a shortcut past this
                form, so leaving them up while you fill it in is just noise. */}
            {custom ? (
              <>
                <div className="create__custom">
                  <div className="create__customField">
                    <span className="create__customLabel">Blinds (small / big)</span>
                    <div className="create__blinds">
                      <input
                        className="field__input"
                        inputMode="decimal"
                        value={sbDraft}
                        onChange={(e) => setSbDraft(e.target.value)}
                        aria-label="Small blind"
                        required
                      />
                      <span className="create__buyins-sep">/</span>
                      <input
                        className="field__input"
                        inputMode="decimal"
                        value={bbDraft}
                        onChange={(e) => setBbDraft(e.target.value)}
                        aria-label="Big blind"
                        required
                      />
                    </div>
                  </div>

                  <div className="create__customField">
                    <span className="create__customLabel">Buy-in (min – max)</span>
                    <div className="create__buyins">
                      <input
                        className="field__input"
                        inputMode="decimal"
                        value={minBuy}
                        onChange={(e) => setMinBuy(e.target.value)}
                        aria-label="Minimum buy-in"
                        required
                      />
                      <span className="create__buyins-sep">–</span>
                      <input
                        className="field__input"
                        inputMode="decimal"
                        value={maxBuy}
                        onChange={(e) => setMaxBuy(e.target.value)}
                        aria-label="Maximum buy-in"
                        required
                      />
                    </div>
                  </div>
                </div>
                <p className="create__hint">
                  Any blinds up to a {fmt(stakes.blinds.maxBb)} big blind — small at or below big, and 0
                  small is a legal game. Buy-ins are yours too: anything from one big blind to{' '}
                  {fmt(stakes.buyIn.cap)} tokens.
                </p>
              </>
            ) : (
              <>
                <div className="tiers">
                  {stakes.tiers.map((t) => (
                    <button
                      key={t.tier}
                      type="button"
                      className={`tier ${smallBlind === t.smallBlind ? 'tier--on' : ''}`}
                      aria-pressed={smallBlind === t.smallBlind}
                      onClick={() => pickTier(t)}
                    >
                      <span className="tier__name">{t.tier}</span>
                      <span className="tier__blinds">
                        {fmt(t.smallBlind)} / {fmt(t.bigBlind)}
                      </span>
                      <span className="tier__buyin">
                        {fmt(t.minBuyIn)} – {fmt(t.maxBuyIn)}
                      </span>
                    </button>
                  ))}
                </div>
                {tier && (
                  <p className="create__hint create__hint--standard">
                    Buy in for {fmt(tier.minBuyIn)} – {fmt(tier.maxBuyIn)}, the same as the house{' '}
                    {tier.tier} table.
                  </p>
                )}
              </>
            )}
          </div>
        )}

        <div className="field create__field">
          <span className="field__label">Seats</span>
          <div className="create__seats">
            <input
              className="create__seatsSlider"
              type="range"
              min={2}
              max={12}
              step={1}
              value={seats}
              onChange={(e) => setSeats(Number(e.target.value))}
              aria-label="Maximum players"
            />
            <span className="create__seatsVal">{seats}</span>
          </div>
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

        <div className="field create__field">
          <span className="field__label">7-2 game</span>
          <div className="seg">
            <button
              type="button"
              className={`seg__btn ${!sevenDeuce ? 'seg__btn--on' : ''}`}
              onClick={() => setSevenDeuce(false)}
            >
              Off
            </button>
            <button
              type="button"
              className={`seg__btn ${sevenDeuce ? 'seg__btn--on' : ''}`}
              onClick={() => setSevenDeuce(true)}
            >
              On
            </button>
          </div>
          <p className="create__hint">
            {sevenDeuce
              ? 'Win a pot with 7-2 offsuit and everyone pays you a big blind.'
              : 'No bounty for winning with 7-2 offsuit.'}
          </p>
        </div>

        {error && <p className="error" role="alert">{error}</p>}

        <div className="modal__actions">
          <button type="button" className="chip-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="chip-btn chip-btn--brass" type="submit" disabled={busy || !ready}>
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
      <p className="code-form__label">Code for private lobby</p>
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
  return row.vpip ? 'Folded' : 'Folded preflop';
}

function HandRow({ row, userId }) {
  const mine = row.result.showdown?.find((s) => s.playerId === userId);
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
        <span>{outcomeFor(row, userId)}</span>
        <span className="hist__pot">pot {fmt(row.pot)}</span>
      </div>
    </div>
  );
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

function StatsCard({ token }) {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const load = () =>
      getStats(token)
        .then(({ stats }) => alive && setStats(stats))
        .catch((err) => alive && setError(err.message));
    load();
    const id = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [token]);

  return (
    <div className="rail-note stats-card">
      <p className="code-form__label">Your stats</p>
      {error && <p className="code-form__error">{error}</p>}
      {!stats && !error && <p className="lb__empty">Counting your chips…</p>}
      {stats && (
        <div className="stats-card__grid">
          <div className="stats-card__cell">
            <span className="stats-card__value">{pct(stats.hands_participated, stats.hands_played)}</span>
            <span className="stats-card__label" title="Hands where you voluntarily put chips in preflop">VPIP</span>
          </div>
          <div className="stats-card__cell">
            <span className="stats-card__value">{pct(stats.pfr_n, stats.hands_played)}</span>
            <span className="stats-card__label" title="Hands you opened with a raise preflop">PFR</span>
          </div>
          <div className="stats-card__cell">
            <span className="stats-card__value">{pct(stats.cbet_n, stats.cbet_opp_n)}</span>
            <span className="stats-card__label" title="How often you bet the flop after raising preflop">C-bet</span>
          </div>
          <div className="stats-card__cell">
            <span className="stats-card__value">{pct(stats.showdown_n, stats.saw_flop_n)}</span>
            <span className="stats-card__label" title="How often you reached showdown after seeing the flop">WTSD</span>
          </div>
        </div>
      )}
    </div>
  );
}

function ProfileModal({ token, user, onUser, onClose, onToken, onSignOut, onHistory }) {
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

const TX_LABELS = {
  admin: 'Adjustment',
  buy_in: 'Buy-in',
  cash_out: 'Cash-out',
  top_up: 'Top-up',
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
        {rows?.length === 0 && <p className="profile__wait">Nothing yet — the host sets you up with tokens.</p>}
        <div className="hist">
          {rows?.map((t) => (
            <div className="tx__row" key={t.id}>
              <span className="tx__what">
                {TX_LABELS[t.type] ?? t.type}
                {t.table_name && <i className="tx__table"> · {t.table_name}</i>}
                {t.note && <i className="tx__table"> · {t.note}</i>}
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

function LeaderboardCard({ token, user }) {
  const [board, setBoard] = useState(null);
  const [period, setPeriod] = useState('monthly');

  useEffect(() => {
    let alive = true;
    const load = () =>
      getLeaderboard(token)
        .then((b) => alive && setBoard(b))
        .catch(() => {});
    load();
    const id = setInterval(load, 30000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [token]);

  const rows = board?.[period === 'monthly' ? 'monthly' : 'allTime'] ?? [];

  return (
    <div className="rail-note lb">
      <div className="lb__head">
        <p className="code-form__label">Biggest winners</p>
        <div className="lb__tabs" role="tablist" aria-label="Leaderboard window">
          {[
            ['monthly', 'This month'],
            ['allTime', 'All time'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={period === key}
              className={`lb__tab ${period === key ? 'lb__tab--on' : ''}`}
              onClick={() => setPeriod(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 && (
        <p className="lb__empty">
          {period === 'monthly' ? 'No hands yet this month.' : 'No hands played yet.'}
        </p>
      )}
      {rows.map((r, i) => (
        <div className={`lb__row ${r.id === user.id ? 'lb__row--me' : ''}`} key={r.id}>
          <span className="lb__rank">{i + 1}</span>
          <span className="lb__name">{r.username}</span>
          <span className="lb__hands" title="Hands played">{r.hands} hands</span>
          <b className={r.net > 0 ? 'lb__net--up' : r.net < 0 ? 'lb__net--down' : ''}>
            {r.net > 0 ? '+' : ''}{fmt(r.net)}
          </b>
        </div>
      ))}
    </div>
  );
}

function BalanceCard({ token, user, onUser }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);

  const until = user.member_until ? new Date(user.member_until) : null;
  const active = until && until > new Date();
  const daysLeft = active ? Math.max(1, Math.ceil((until - Date.now()) / 86400000)) : 0;

  async function renew() {
    setBusy(true);
    setError('');
    try {
      const membership = await renewMembership(token);
      onUser({ ...user, ...membership });
      setConfirming(false);
    } catch (err) {
      setError(err.message);
      setConfirming(false);
    }
    setBusy(false);
  }

  return (
    <div className="rail-card">
      <p className="rail-card__label">Token balance</p>
      <p className="rail-card__amount">
        {Number(user.token_balance).toLocaleString('en-US', { minimumFractionDigits: 2 })}
        <span className="rail-card__unit">tokens</span>
      </p>
      {!user.is_admin && (
        <>
          <p className="rail-card__label">Membership status</p>
          {active ? (
            <p className="rail-card__amount">
              {daysLeft}
              <span className="rail-card__unit">day{daysLeft === 1 ? '' : 's'} left</span>
            </p>
          ) : (
            <p className="balance-card__member">
              {until ? 'Expired — renew to take a seat.' : 'Inactive — start a month to take a seat.'}
            </p>
          )}
          {!active && (
            <div className="member__actions balance-card__renew">
              {confirming ? (
                <>
                  <button type="button" className="member__start" disabled={busy} onClick={renew}>
                    {busy ? 'Renewing…' : 'Confirm — 5 tokens'}
                  </button>
                  <button
                    type="button"
                    className="member__cancel"
                    disabled={busy}
                    onClick={() => setConfirming(false)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="member__start"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  {until ? 'Renew membership — 5 tokens' : 'Start membership — 5 tokens'}
                </button>
              )}
            </div>
          )}
          {error && <p className="code-form__error">{error}</p>}
        </>
      )}
      <p className="balance-card__note">
        {user.is_member
          ? 'Contact me for deposits and withdrawals.'
          : 'One month at a time — renew only when it runs out.'}
      </p>
      <button type="button" className="wallet__withdraw" onClick={() => setHistoryOpen(true)}>
        Transaction history
      </button>
      {historyOpen && <TransactionsModal token={token} onClose={() => setHistoryOpen(false)} />}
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
        <p className="lob__notice">Transactions will be handled daily around 9pm PST.</p>
        <div className="lob__bar-right">
          {user.is_admin && (
            <Link className="lob__signout" to="/admin">Admin</Link>
          )}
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
              <p className="lob__head-note">Cash games · No Limit Hold ’Em</p>
            </div>
            <button className="create-btn" type="button" onClick={() => setCreateOpen(true)}>
              + Create a game
            </button>
          </div>

          <div className="lob__cols-label" aria-hidden="true">
            <span>Room</span>
            <span>Blinds</span>
            <span>Buy-in</span>
            <span>7-2 game</span>
            <span>Seats</span>
          </div>

          {error && <p className="error" role="alert">{error}</p>}
          {tables === null && !error && <p className="lob__empty">Shuffling up…</p>}
          {tables?.map((t) => (
            <Link key={t.id} to={`/table/${t.id}`} className="room-row">
              <span className="room-row__name">{t.name}</span>
              <span className="room-row__stake">{fmt(t.smallBlind)} / {fmt(t.bigBlind)}</span>
              <span className="room-row__buyin">{fmt(t.minBuyIn)} – {fmt(t.maxBuyIn)}</span>
              <span className={`room-row__72 ${t.sevenDeuce ? 'room-row__72--on' : ''}`}>
                {t.sevenDeuce ? 'On' : 'Off'}
              </span>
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
          <BalanceCard token={token} user={user} onUser={onUser} />
          <StatsCard token={token} />
          <LeaderboardCard token={token} user={user} />
          <JoinByCode token={token} />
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
