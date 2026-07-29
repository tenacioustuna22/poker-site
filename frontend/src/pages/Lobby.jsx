import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  getTables,
  getStakes,
  getStats,
  getLeaderboard,
  createTable,
  findTableByCode,
  getTransactions,
  renewMembership,
} from '../api';
import { fmt } from '../money';
import SeatMap from '../components/SeatMap.jsx';
import { ProfileModal, HandHistoryModal } from '../components/ProfileModal.jsx';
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
          <button className="chip-btn chip-btn--brass create__submit" type="submit" disabled={busy || !ready}>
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

function StatsCard({ token, user }) {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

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
      <button type="button" className="stats-card__history" onClick={() => setHistoryOpen(true)}>
        Hand history
      </button>
      {historyOpen && (
        <HandHistoryModal token={token} user={user} onClose={() => setHistoryOpen(false)} />
      )}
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

// The velvet rope: what a signed-out visitor sees where a member's wallet
// sits. Two face-down cards — the hand they haven't been dealt yet.
function GuestCard() {
  return (
    <div className="rail-card guest-card">
      <div className="guest-card__cards" aria-hidden="true">
        <span className="guest-card__card guest-card__card--l" />
        <span className="guest-card__card guest-card__card--r" />
      </div>
      <p className="rail-card__label">Guest</p>
      <p className="guest-card__head">Watch any table. Play when you're in.</p>
      <p className="guest-card__note">
        This is a private club — an invite from the host gets you a seat.
      </p>
      <Link className="guest-card__signin" to="/login">Sign in</Link>
      <Link className="guest-card__invite" to="/login">Redeem an invite code</Link>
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
        <div className={`lb__row ${user && r.id === user.id ? 'lb__row--me' : ''}`} key={r.id ?? r.username}>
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
  const guest = !user;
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
        {!guest && <p className="lob__notice">Transactions will be handled daily around 9pm PST.</p>}
        <div className="lob__bar-right">
          {guest ? (
            <Link className="lob__user" to="/login">Sign in</Link>
          ) : (
            <>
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
            </>
          )}
        </div>
      </header>

      <div className="lob__cols">
        <main className="lob__main" aria-label="Cash game tables">
          <div className="lob__head">
            <div>
              <p className="lob__head-note">Cash games · No Limit Hold ’Em</p>
            </div>
            {!guest && (
              <button className="create-btn" type="button" onClick={() => setCreateOpen(true)}>
                + Create a game
              </button>
            )}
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
          {guest ? (
            <GuestCard />
          ) : (
            <>
              <BalanceCard token={token} user={user} onUser={onUser} />
              <StatsCard token={token} user={user} />
            </>
          )}
          <LeaderboardCard token={token} user={user} />
          {!guest && <JoinByCode token={token} />}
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
