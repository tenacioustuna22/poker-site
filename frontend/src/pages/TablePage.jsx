import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { connectSocket, emitWithAck } from '../socket';
import { fmt } from '../money';
import { sounds, isMuted, setMuted } from '../sounds';
import { getNotes, saveNote, getPlayerStats } from '../api';
import { presetsFor, clampRaise } from '../betSizing';
import { ProfileModal, HandHistoryModal } from '../components/ProfileModal.jsx';
import './table.css';

// The turn arriving replaces the pre-select buttons with the live ones. A
// click already on its way to the old set would otherwise land on whatever
// took that spot and commit chips nobody meant to commit. A third of a second
// is below deliberate reaction time, so anything inside it came from the
// layout that just vanished, not from a decision.
const TURN_SHIELD_MS = 333;

// Seats sit on an ellipse around the felt, me at the bottom (90°), the rest
// evenly spaced — symmetric for any table size. The portrait ring is pulled
// inboard so bubbles stay on a narrow screen.
const ringSlots = (n, compact) =>
  Array.from({ length: n }, (_, i) => {
    const a = (Math.PI / 180) * (90 + (i * 360) / n);
    const c = Math.cos(a);
    // Portrait squares the ring off sideways (superellipse) so diagonal
    // seats hug the rail instead of crowding the centered hole cards.
    return compact
      ? [50 + 42 * Math.sign(c) * Math.sqrt(Math.abs(c)), 54.5 + 46.5 * Math.sin(a)]
      : [50 + 47 * c, 50 + 49 * Math.sin(a)];
  });
const lerp = (a, b, t) => a + (b - a) * t;
const toward = ([x, y], t) => [lerp(x, 50, t), lerp(y, 50, t)];

const POT_POS = [50, 24];
const slotAt = (i, rot, n, slots) => slots[(i - rot + n) % n];
const betPosAt = (i, rot, n, slots) => toward(slotAt(i, rot, n, slots), 0.52);

// Where a seat's dealer and blind chips sit: tucked just inside the rail and
// nudged sideways along it, so they land beside their player. Pulling them
// straight toward the middle instead would put them on the seat's line to the
// pot — the line the player's bet already uses, and the line that runs through
// the pot itself at the top seat, which is how the big blind ended up sitting
// on top of the pot total.
const chipSpot = (slot) => {
  const [sx, sy] = slot;
  const vx = (sx - 50) / 47;
  const vy = (sy - 50) / 49;
  const len = Math.hypot(vx, vy) || 1;
  const [x, y] = toward(slot, 0.14);
  return [x - (vy / len) * 12, y + (vx / len) * 9];
};

function useCompact() {
  const [compact, setCompact] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const onChange = (e) => setCompact(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return compact;
}
const REDUCED_MOTION =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const SUIT_GLYPH = { s: '♠', h: '♥', d: '♦', c: '♣' };

// The words players use at a table, not the engine's action names.
const ACTION_LABEL = {
  check: 'Check',
  call: 'Call',
  bet: 'Bet',
  raise: 'Raise to',
  allin: 'All-in',
  fold: 'Fold',
};

function PlayingCard({ code, big = false }) {
  if (!code) {
    return <span className={`pcard pcard--back ${big ? 'pcard--big' : ''}`} aria-label="Face-down card" />;
  }
  const rankChar = code.slice(0, -1);
  const rank = rankChar === 'T' ? '10' : rankChar;
  const suit = code.slice(-1);
  const red = suit === 'h' || suit === 'd';
  return (
    <span className={`pcard ${red ? 'pcard--red' : ''} ${big ? 'pcard--big' : ''}`} aria-label={`${rank} of ${suit}`}>
      <b>{rank}</b>
      <i>{SUIT_GLYPH[suit]}</i>
    </span>
  );
}

// Board cards animate in relative to their own arrival, so each card's delay
// is pinned when it is dealt and never recomputed — a re-render mid-flip
// (the clock ticks every 200ms) must not touch an in-flight animation.
function useDealDelays(cards, stepMs) {
  const ref = useRef({ key: '', delays: [] });
  const key = cards.join(' ');
  if (ref.current.key !== key) {
    const prevCards = ref.current.key ? ref.current.key.split(' ') : [];
    const grew = cards.length > prevCards.length && prevCards.every((c, i) => cards[i] === c);
    // A lone turn or river card gets a breath before it flips; multi-card
    // reveals already pace themselves through the stagger.
    const lead = grew && cards.length - prevCards.length === 1 ? 600 : 0;
    const delays = cards.map((_, i) =>
      grew && i < prevCards.length
        ? ref.current.delays[i]
        : lead + (i - (grew ? prevCards.length : 0)) * stepMs
    );
    ref.current = { key, delays };
  }
  return ref.current.delays;
}

// Ticks only while someone is on the clock.
function useNow(active) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

const pct = (n, of) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '—');

function PlayerStats({ token, userId, nickname }) {
  const [data, setData] = useState(null);

  useEffect(() => {
    getPlayerStats(token, userId)
      .then(setData)
      .catch((err) => setData({ error: err.message }));
  }, [token, userId]);

  if (!data) return <p className="pstats__note">Looking up their stats…</p>;
  if (data.error) return <p className="pstats__note">{data.error}</p>;
  if (data.locked === 'you') {
    return (
      <p className="pstats__note">
        You are currently set to private. Make your stats public from your lobby profile to see
        other players’.
      </p>
    );
  }
  if (data.locked === 'them') {
    return <p className="pstats__note">Private — {nickname} doesn’t share their stats.</p>;
  }

  const s = data.stats;
  return (
    <>
      <div className="profile__grid">
        <div className="profile__stat">
          <span className="profile__value">{pct(s.hands_participated, s.hands_played)}</span>
          <span className="profile__label" title="Hands where they voluntarily put chips in preflop">VPIP</span>
        </div>
        <div className="profile__stat">
          <span className="profile__value">{pct(s.pfr_n, s.hands_played)}</span>
          <span className="profile__label" title="Hands they opened with a raise preflop">PFR</span>
        </div>
        <div className="profile__stat">
          <span className="profile__value">{pct(s.cbet_n, s.cbet_opp_n)}</span>
          <span className="profile__label" title="How often they bet the flop after raising preflop">C-bet</span>
        </div>
        <div className="profile__stat">
          <span className="profile__value">{pct(s.showdown_n, s.saw_flop_n)}</span>
          <span className="profile__label" title="How often they reached showdown after seeing the flop">WTSD</span>
        </div>
      </div>
      <p className="pstats__note">Over {s.hands_played} hand{s.hands_played === 1 ? '' : 's'} dealt in.</p>
    </>
  );
}

function PlayerModal({ seat, token, note, canKick, chatMuted, busy, error, onSaveNote, onToggleMute, onKick, onClose }) {
  const [draft, setDraft] = useState(note ?? '');
  const [saved, setSaved] = useState(false);
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`About ${seat.nickname}`}>
      <div className="modal__card">
        <p className="rail-card__label">Player</p>
        <h2 className="profile__name">{seat.nickname}</h2>
        <PlayerStats token={token} userId={seat.userId} nickname={seat.nickname} />
        <label className="field create__field">
          <span className="field__label">Your private note</span>
          <textarea
            className="field__input player__note"
            value={draft}
            maxLength={500}
            rows={3}
            placeholder="Only you can see this."
            onChange={(e) => { setDraft(e.target.value); setSaved(false); }}
          />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        {saved && <p className="profile__ok" role="status">Note saved.</p>}
        <div className="modal__actions">
          <button type="button" className="chip-btn" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button
            type="button"
            className="chip-btn chip-btn--brass"
            disabled={busy || draft === (note ?? '')}
            onClick={async () => { await onSaveNote(draft); setSaved(true); }}
          >
            Save note
          </button>
        </div>
        <div className="player__tools">
          <button type="button" className="chip-btn" onClick={onToggleMute}>
            {chatMuted ? 'Unmute their chat' : 'Mute their chat'}
          </button>
          {canKick && (
            <button type="button" className="chip-btn player__kick" disabled={busy} onClick={onKick}>
              Remove from table
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Seat({ seat, slot, isMe, isActor, handPlayer, showdown, onTake, canTake, dealOrder, timeLow, hasNote, onInspect, isStraddler, canStraddle, onToggleStraddle, won }) {
  const [x, y] = slot;
  const style = { left: `${x}%`, top: `${y}%` };

  if (!seat) {
    return (
      <div className="seat seat--open" style={style}>
        {canTake ? (
          <button type="button" className="seat__take" onClick={onTake}>
            Take this seat
          </button>
        ) : (
          <span className="seat__openLabel">Open</span>
        )}
      </div>
    );
  }

  const folded = handPlayer?.folded;
  const inHand = handPlayer && !folded;
  // A player who chose to show after the hand gets their cards back on the
  // felt even if they folded them — face up where they picked, backs where
  // they didn't.
  const shown = handPlayer?.shown;
  const showCards = !isMe && (inHand || shown);
  const holes = handPlayer?.hole;

  return (
    <div
      className={`seat ${isMe ? 'seat--me' : ''} ${folded || seat.sittingOut ? 'seat--dim' : ''}`}
      style={style}
    >
      {showCards && (
        <span className="seat__cards" style={{ '--deal-delay': `${dealOrder * 90}ms` }}>
          {showdown && holes ? (
            <>
              <PlayingCard code={holes[0]} />
              <PlayingCard code={holes[1]} />
            </>
          ) : shown ? (
            <>
              <PlayingCard code={shown[0] ?? undefined} />
              <PlayingCard code={shown[1] ?? undefined} />
            </>
          ) : (
            <>
              <PlayingCard />
              <PlayingCard />
            </>
          )}
        </span>
      )}
      <div
        className={`seat__bubble ${isActor ? 'seat__bubble--actor' : ''} ${isActor && timeLow ? 'seat__bubble--low' : ''} ${!isMe && onInspect ? 'seat__bubble--click' : ''}`}
        onClick={!isMe && onInspect ? onInspect : undefined}
        onKeyDown={!isMe && onInspect ? (e) => e.key === 'Enter' && onInspect() : undefined}
        role={!isMe && onInspect ? 'button' : undefined}
        tabIndex={!isMe && onInspect ? 0 : undefined}
        title={!isMe && onInspect ? `About ${seat.nickname}` : undefined}
      >
        <span className="seat__avatar" aria-hidden="true">
          {seat.nickname.slice(0, 2).toUpperCase()}
        </span>
        <span className="seat__meta">
          <span className="seat__name">{seat.nickname}</span>
          <span className="seat__stack">
            {fmt(seat.chips)}
            {won != null && <b className="seat__won">+{fmt(won)}</b>}
          </span>
        </span>
        {hasNote && <span className="seat__notedot" title="You have a note on this player" />}
        {isMe && canStraddle && (
          <button
            type="button"
            className={`seat__straddleBtn ${seat.straddleNext ? 'seat__straddleBtn--on' : ''}`}
            aria-pressed={seat.straddleNext}
            title="Post a live straddle (2× the big blind) when it's your turn under the gun next hand"
            onClick={onToggleStraddle}
          >
            Straddle
          </button>
        )}
      </div>
      {handPlayer?.lastAction && !handPlayer.folded && !isMe && (
        <span className={`seat__tag seat__tag--did seat__tag--${handPlayer.lastAction.action}`}>
          {ACTION_LABEL[handPlayer.lastAction.action]}
          {handPlayer.lastAction.amount != null && ` ${fmt(handPlayer.lastAction.amount)}`}
        </span>
      )}
      {seat.sittingOut && <span className="seat__tag">Sitting out</span>}
      {!seat.connected && !seat.sittingOut && <span className="seat__tag">Away</span>}
      {handPlayer?.allIn && !folded && <span className="seat__tag seat__tag--allin">All-in</span>}
      {isStraddler && !folded && !handPlayer?.allIn && (
        <span className="seat__tag seat__tag--straddle">Straddle</span>
      )}
    </div>
  );
}

// The slider alone could not say "24.50" — it steps in whole dollars, and
// the amount was read-only text. The field and the slider drive the same
// number: typing is left alone until you leave the box (clamping mid-keystroke
// makes "5" on the way to "50" impossible), then it settles into range.
function AmountModal({ title, note, min, max, initial, submitLabel, onSubmit, onClose, error, busy }) {
  const [chips, setChips] = useState(initial);
  const [draft, setDraft] = useState((initial / 100).toFixed(2));
  const clamp = (v) => Math.max(min, Math.min(max, v));

  const fromSlider = (v) => {
    const n = clamp(Number(v));
    setChips(n);
    setDraft((n / 100).toFixed(2));
  };
  const onType = (raw) => {
    setDraft(raw);
    const cents = Math.round(Number(raw.replace(/[^0-9.]/g, '')) * 100);
    if (Number.isFinite(cents) && cents > 0) setChips(cents);
  };
  const settle = () => {
    const n = clamp(chips);
    setChips(n);
    setDraft((n / 100).toFixed(2));
  };
  const outOfRange = chips !== clamp(chips);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal__card">
        <h2 className="modal__title">{title}</h2>
        <p className="modal__note">{note}</p>
        <label className="modal__amountBox">
          <span className="modal__amountCur">$</span>
          <input
            className="modal__amountInput"
            type="text"
            inputMode="decimal"
            value={draft}
            onChange={(e) => onType(e.target.value)}
            onBlur={settle}
            onKeyDown={(e) => e.key === 'Enter' && settle()}
            aria-label="Amount"
          />
        </label>
        <input
          className="modal__slider"
          type="range"
          min={min}
          max={max}
          step={100}
          value={clamp(chips)}
          onChange={(e) => fromSlider(e.target.value)}
          aria-label="Amount slider"
        />
        <div className="modal__range">
          <span>{fmt(min)}</span>
          <span>{fmt(max)}</span>
        </div>
        {outOfRange && (
          <p className="modal__warn" role="status">
            Between {fmt(min)} and {fmt(max)} — it will settle there.
          </p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal__actions">
          <button type="button" className="act act--ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="act act--brass" onClick={() => onSubmit(clamp(chips))} disabled={busy}>
            {busy ? 'One moment…' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// The shot clock: the actor's countdown, big enough to see from across the
// room, riding just above the action dock — outside the felt, never under a
// thumb. The seconds numeral and a draining fuse-bar go ember-red for the
// final five. The extra-time button winds the clock back up to 15 seconds —
// never past it, so it only unlocks once you're under 15 — from a budget of
// four presses that refills each hand.
function TurnClock({ acting, secondsLeft, remainingMs, busy, onTime }) {
  const frac = acting.total > 0 ? Math.max(0, Math.min(1, remainingMs / acting.total)) : 0;
  const low = secondsLeft <= 5;
  const presses = Math.floor((acting.bank ?? 0) / 15000);
  return (
    <div
      className={`turnclock ${low ? 'turnclock--low' : ''}`}
      role="timer"
      aria-label={`${secondsLeft} seconds to act${acting.timeBank ? ' (extra time)' : ''}`}
    >
      <span className="turnclock__secs">
        {acting.timeBank ? `+${secondsLeft}` : secondsLeft}
        <i>s</i>
      </span>
      <span className="turnclock__track" aria-hidden="true">
        <span className="turnclock__fill" style={{ width: `${frac * 100}%` }} />
      </span>
      {onTime && presses > 0 && (
        <button
          type="button"
          className="dock__time turnclock__bank"
          disabled={busy || secondsLeft > 15}
          title={
            secondsLeft > 15
              ? `Winds the clock back up to 15s once you're under 15 — ${presses} press${presses === 1 ? '' : 'es'} left this hand`
              : `Back up to 15s — ${presses} press${presses === 1 ? '' : 'es'} left this hand`
          }
          onClick={onTime}
        >
          +15s
        </button>
      )}
    </div>
  );
}

export default function TablePage({ token, user, onUser, onToken, onSignOut }) {
  const { tableId } = useParams();
  const navigate = useNavigate();
  const socketRef = useRef(null);
  const compact = useCompact();
  const [st, setSt] = useState(null);
  const [toast, setToast] = useState('');
  const [joinError, setJoinError] = useState('');
  const [notice, setNotice] = useState('');
  const [drain, setDrain] = useState(null);
  const [runout, setRunout] = useState(null);
  const [won, setWon] = useState(null);
  const [buySeat, setBuySeat] = useState(null);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [leaveWarn, setLeaveWarn] = useState(false);
  const [modalError, setModalError] = useState('');
  const [busy, setBusy] = useState(false);
  const [raiseTo, setRaiseTo] = useState(0);
  const [raiseDraft, setRaiseDraft] = useState('');
  const [sizing, setSizing] = useState(false);
  const [preselect, setPreselect] = useState(null);
  const armedCall = useRef(0);
  const turnArrivedAt = useRef(0);
  const [muted, setMutedState] = useState(isMuted());
  const [chat, setChat] = useState([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [chatDraft, setChatDraft] = useState('');
  const chatOpenRef = useRef(false);
  const chatListRef = useRef(null);
  const [flights, setFlights] = useState([]);
  const flightSeq = useRef(0);
  const ovalRef = useRef(null);
  const prevStRef = useRef(null);
  const [notes, setNotes] = useState({});
  const [profileOpen, setProfileOpen] = useState(false);
  const [inspect, setInspect] = useState(null);
  const [inspectError, setInspectError] = useState('');
  const [mutedUsers, setMutedUsers] = useState(
    () => new Set(JSON.parse(localStorage.getItem('nrc-muted-users') ?? '[]'))
  );
  const seatCount = st?.seats.length ?? 8;
  const slots = useMemo(() => ringSlots(seatCount, compact), [seatCount, compact]);

  useEffect(() => {
    const socket = connectSocket(token);
    socketRef.current = socket;
    socket.on('table:state', setSt);
    socket.on('server:draining', (p) => setDrain({ deadline: p?.deadline ?? null }));
    socket.on('server:voided', () => setDrain({ voided: true }));
    socket.on('chat:message', (m) => {
      if (m.tableId !== Number(tableId)) return;
      setChat((c) => [...c.slice(-99), m]);
      if (!m.system && !chatOpenRef.current) setUnread((u) => u + 1);
    });
    socket.on('table:afkCashOut', () => {
      setNotice('You sat out for a while, so your chips went back to your token balance.');
    });
    socket.on('table:membershipLapsed', ({ pending }) => {
      setNotice(
        pending
          ? 'Your membership has expired — you’ll be cashed out to your balance after this hand.'
          : 'Your membership has expired. Your chips went back to your token balance.'
      );
    });
    socket.on('table:kicked', ({ pending }) => {
      setNotice(
        pending
          ? 'The host is removing you — you’ll be cashed out when this hand ends.'
          : 'The host removed you from this table. Your chips went back to your balance.'
      );
    });
    let firstConnect = true;
    socket.on('connect', () => {
      if (!firstConnect) setToast('Reconnected — dealing you back in.');
      firstConnect = false;
      emitWithAck(socket, 'table:join', { tableId: Number(tableId) })
        .then((res) => {
          setSt(res.state);
          setChat(res.chat ?? []);
          setJoinError('');
        })
        .catch((err) => {
          // With no state to render, a toast would flash over the loading
          // screen and vanish — a refused door needs a door, not a whisper.
          setJoinError(err.message);
          setToast(err.message);
        });
    });
    return () => socket.disconnect();
  }, [token, tableId]);

  // Everything that reacts to the previous state → new state transition:
  // sounds, chips sweeping to the pot on a street change, and the pot
  // sliding out to the winners.
  useEffect(() => {
    const prev = prevStRef.current;
    prevStRef.current = st;
    if (!st) return;
    const ph = prev?.hand;
    const ch = st.hand;
    if (!ch) return;

    const justCompleted = ch.phase === 'complete' && (!ph || ph.phase !== 'complete');
    if (ch.phase === 'acting' && (!ph || ph.phase === 'complete')) sounds.deal();
    else if (ph && ch.phase !== 'complete' && ch.street !== ph.street) sounds.deal();
    else if (ph && ch.secondBoard && !ph.secondBoard) sounds.deal();
    if (ch.phase === 'acting' && ph?.phase === 'acting') {
      const betGrew = ch.players.some((p) => {
        const before = ph.players.find((x) => x.id === p.id);
        return before && p.streetContributed > before.streetContributed;
      });
      if (betGrew) sounds.chips();
      if (ch.actor === user.id && ph.actor !== user.id) sounds.turn();
    }
    if (justCompleted) sounds.win();

    if (REDUCED_MOTION || !ph || !prev) return;
    const n = st.seats.length;
    const myIdx = st.seats.findIndex((s) => s && s.userId === user.id);
    const rot = myIdx !== -1 ? myIdx : 0;
    const spawn = [];

    const streetAdvanced =
      (ch.phase === 'acting' && ph.phase === 'acting' && ch.street !== ph.street) ||
      (ph.phase === 'acting' && (ch.phase === 'ritOffer' || ch.phase === 'runout')) ||
      justCompleted;
    if (streetAdvanced) {
      for (const p of ph.players) {
        if (p.streetContributed <= 0) continue;
        const idx = prev.seats.findIndex((s) => s && s.userId === p.id);
        if (idx !== -1) spawn.push({ from: betPosAt(idx, rot, n, slots), to: POT_POS, delay: 0 });
      }
    }
    if (justCompleted && ch.result) {
      for (const w of ch.result.winners ?? []) {
        const idx = st.seats.findIndex((s) => s && s.userId === w.playerId);
        if (idx !== -1) {
          spawn.push({ from: POT_POS, to: toward(slotAt(idx, rot, n, slots), 0.12), delay: 450 });
        }
      }
    }
    if (spawn.length === 0) return;
    const rect = ovalRef.current?.getBoundingClientRect();
    if (!rect) return;
    const items = spawn.map((s) => ({
      id: ++flightSeq.current,
      left: s.from[0],
      top: s.from[1],
      dx: ((s.to[0] - s.from[0]) / 100) * rect.width,
      dy: ((s.to[1] - s.from[1]) / 100) * rect.height,
      delay: s.delay,
    }));
    setFlights((f) => [...f, ...items]);
    const ids = new Set(items.map((i) => i.id));
    setTimeout(() => setFlights((f) => f.filter((x) => !ids.has(x.id))), 1400);
  }, [st]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    chatOpenRef.current = chatOpen;
    if (chatOpen) setUnread(0);
  }, [chatOpen]);

  useEffect(() => {
    if (!token) return;
    getNotes(token)
      .then(({ notes }) => setNotes(notes))
      .catch(() => {});
  }, [token]);

  function toggleChatMute(userId) {
    setMutedUsers((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      localStorage.setItem('nrc-muted-users', JSON.stringify([...next]));
      return next;
    });
  }

  useEffect(() => {
    if (chatOpen && chatListRef.current) {
      chatListRef.current.scrollTop = chatListRef.current.scrollHeight;
    }
  }, [chat, chatOpen]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(''), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  // No token means a guest at the rail: they watch the same felt with seat
  // names anonymized by the server, and every control that could touch a
  // chip — or a member's name — stays off the page.
  const guest = !token;
  const mySeatIdx = st ? st.seats.findIndex((s) => s && s.userId === user.id) : -1;
  const seated = mySeatIdx !== -1;
  const hand = st?.hand;
  const handRunning = hand && hand.phase !== 'complete';
  const legal = st?.legal;
  // A boolean on purpose: `legal` is a fresh object on every broadcast, and
  // the sizing panel's reset effect keys on this. Left as the object, any
  // table event mid-decision — a top-up, a spectator joining, the host
  // pausing — would slam the raise panel shut and zero the amount. Same
  // disease as table chatter resetting the actor's clock, sizing edition.
  const myTurn = Boolean(handRunning && hand.actor === user.id && legal);
  const showdown = hand?.phase === 'complete' && hand.result?.reason === 'showdown';
  const result = hand?.phase === 'complete' ? hand.result : null;

  // Layout, not passive: a passive effect flushes after paint, so a click
  // arriving in the same frame as the buttons would beat the stamp and sail
  // straight through the shield. This runs in the commit that draws them.
  useLayoutEffect(() => {
    if (myTurn) turnArrivedAt.current = Date.now();
  }, [myTurn]);

  const minRaise = legal?.raise ? legal.raise.minTo : 0;
  useEffect(() => {
    // The sizing panel never outlives the decision it was opened for.
    setSizing(false);
    if (myTurn && legal?.raise) {
      setRaiseTo(legal.raise.minTo);
      setRaiseDraft(String(legal.raise.minTo / 100));
    }
  }, [myTurn, minRaise]); // eslint-disable-line react-hooks/exhaustive-deps

  // A pre-selected action fires shortly after the turn arrives — the beat
  // makes it readable that the turn came to you. It lives only in this
  // browser, so opponents can never see what is queued. A "Call X" armed at
  // one price is dropped if a raise changes it, and acting by hand first
  // cancels it.
  useEffect(() => {
    if (!myTurn || !preselect) return;
    const selected = preselect;
    const timer = setTimeout(() => {
      setPreselect(null);
      if (legal.check) return void commit({ type: 'check' });
      if (selected === 'check-fold') return void commit({ type: 'fold' });
      if (selected === 'call-any' && legal.call) return void commit({ type: 'call' });
      if (selected === 'check-call' && legal.call === armedCall.current) {
        return void commit({ type: 'call' });
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [st, preselect]); // eslint-disable-line react-hooks/exhaustive-deps

  const iFolded = Boolean(handRunning && hand.players.find((p) => p.id === user.id)?.folded);
  const actingPhase = hand?.phase === 'acting';
  useEffect(() => {
    if (!actingPhase || iFolded) setPreselect(null);
  }, [actingPhase, iFolded]);

  // Only cards that just arrived animate in; on a fresh join the whole board
  // deals through in sequence. Running it twice, the second board shares the
  // cards dealt before the all-in, so only its fresh tail is animated.
  const sharedCount = hand?.sharedCount ?? 0;
  const boardDelays = useDealDelays(hand?.board ?? [], 450);
  const rit2Delays = useDealDelays(
    hand?.secondBoard ? hand.secondBoard.slice(sharedCount) : [],
    450
  );

  // The label under your cards ("ace high", "two pair") must not know things
  // you haven't seen yet: the engine's state lands the instant a street is
  // dealt, a full beat before the cards finish flipping on the felt. Updating
  // the tag immediately spoils the runout — you read "pair" under your avatar
  // before the flop is even face up. So when the board grew, the new label
  // waits out the deal animation; everything else (a fresh hand, a fold)
  // updates at once.
  const [shownLabel, setShownLabel] = useState(null);
  const boardCount = (hand?.board.length ?? 0) + (hand?.secondBoard?.length ?? 0);
  const prevBoardCount = useRef(0);
  const handLabel = hand?.handLabel ?? null;
  useEffect(() => {
    const added = boardCount - prevBoardCount.current;
    prevBoardCount.current = boardCount;
    if (added <= 0 || REDUCED_MOTION) {
      setShownLabel(handLabel);
      return;
    }
    // One card flips after a 600ms breath; a multi-card street staggers in.
    // Either way the label lands just after the last card does.
    const wait = added === 1 ? 1500 : 1800;
    const t = setTimeout(() => setShownLabel(handLabel), wait);
    return () => clearTimeout(t);
  }, [handLabel, boardCount]);

  const acting = handRunning ? st.acting : null;
  const clockNow = useNow(Boolean(acting));
  const remainingMs = acting ? Math.max(0, acting.deadline - clockNow) : 0;
  const secondsLeft = Math.ceil(remainingMs / 1000);

  // A restart waits for the hand, but only for so long. Saying "after this
  // hand" states a certainty the server does not have: when the wait runs out
  // the hand is voided back to its last boundary, and a table that was told
  // its chips were safe played a real pot for nothing. So the notice counts
  // the deadline down, and says plainly what happens when it lands.
  const drainNow = useNow(Boolean(drain && !drain.voided));
  const drainNotice = (() => {
    if (!drain) return null;
    if (drain.voided) {
      return 'That hand was voided by the restart. Every stack is back to where the hand started — nothing was lost.';
    }
    if (!handRunning) return 'The room is restarting between hands — your chips are safe.';
    if (!drain.deadline) {
      return 'The room is restarting. If this hand does not finish in time it will be voided, and every stack returns to where the hand started.';
    }
    const left = Math.max(0, drain.deadline - drainNow);
    if (left === 0) {
      return 'Time is up — this hand is being voided. Every stack returns to where the hand started.';
    }
    const mins = Math.floor(left / 60000);
    const secs = Math.floor((left % 60000) / 1000);
    return `Restarting: if this hand is not finished in ${mins}:${String(secs).padStart(2, '0')} it will be voided, and every stack returns to where the hand started.`;
  })();

  // The stack number jumps when a pot lands, but a number that was 19.80 and
  // is now 20.10 doesn't announce itself. Say the size of the win next to it
  // for a few seconds. Keyed on the phase flipping to complete, so the steady
  // stream of broadcasts during the result doesn't restart the timer.
  const handPhase = hand?.phase ?? null;
  useEffect(() => {
    if (handPhase !== 'complete') return setWon(null);
    const winners = (result?.winners ?? []).filter((w) => w.amount > 0);
    if (winners.length === 0) return;
    setWon(new Map(winners.map((w) => [w.playerId, w.amount])));
    const id = setTimeout(() => setWon(null), 3500);
    return () => clearTimeout(id);
  }, [handPhase]); // eslint-disable-line react-hooks/exhaustive-deps

  const nickname = useMemo(() => {
    const bySeat = new Map(st?.seats.filter(Boolean).map((s) => [s.userId, s.nickname]) ?? []);
    return (id) => bySeat.get(id) ?? 'a player';
  }, [st]);

  async function send(event, payload, { onDone } = {}) {
    setBusy(true);
    setModalError('');
    try {
      const res = await emitWithAck(socketRef.current, event, { tableId: Number(tableId), ...payload });
      if (res.balance !== undefined) onUser({ ...user, token_balance: res.balance });
      onDone?.(res);
    } catch (err) {
      if (buySeat !== null || topUpOpen) setModalError(err.message);
      else setToast(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Everyone folded, so the board stopped early. Asking what was coming is a
  // private question: the answer rides back on this one ack and is never
  // emitted to the room, so nobody can needle the player who folded.
  async function showRunout() {
    try {
      const res = await emitWithAck(socketRef.current, 'table:runout', { tableId: Number(tableId) });
      setRunout(res.board);
    } catch (err) {
      setToast(err.message);
    }
  }

  // Committing an action, no questions asked. Everything that reaches here has
  // already been deliberate: a panel the player opened, or a choice they armed
  // before the turn arrived.
  const commit = (action) => {
    setPreselect(null);
    return send('table:act', { action });
  };

  // The dock buttons are the only ones that appear under a cursor already on
  // its way somewhere else, so they are the only ones shielded. Guarding every
  // path into an action was over-broad: it also blocked the confirm inside the
  // bet sizer, which can only be reached by opening a panel and choosing an
  // amount first — three deliberate acts that no stray click performs.
  const act = (action) => {
    if (Date.now() - turnArrivedAt.current < TURN_SHIELD_MS) return;
    return commit(action);
  };

  function leaveTable() {
    send('table:leave', {}, { onDone: () => navigate('/lobby') });
  }

  // Heading to the lobby gives up the seat — with a warning mid-hand, where
  // the seat is held (and reclaimable by coming back) until the hand ends.
  function backToLobby() {
    if (!seated) return navigate('/lobby');
    const inLiveHand = handRunning && me && !me.folded;
    if (inLiveHand) return setLeaveWarn(true);
    leaveTable();
  }

  function sendChat(e) {
    e.preventDefault();
    const text = chatDraft.trim();
    if (!text) return;
    setChatDraft('');
    emitWithAck(socketRef.current, 'chat:send', { tableId: Number(tableId), text }).catch((err) =>
      setToast(err.message)
    );
  }

  if (!st) {
    return (
      <div className="tbl">
        <div className="stage__felt" aria-hidden="true" />
        {joinError ? (
          <div className="tbl__blocked" role="alert">
            <p className="tbl__blocked-msg">{joinError}</p>
            <p className="tbl__blocked-links">
              <Link to="/lobby">‹ Back to the lobby</Link>
              {guest && <Link to="/login">Sign in</Link>}
            </p>
          </div>
        ) : (
          <p className="tbl__loading">Pulling up a chair…</p>
        )}
      </div>
    );
  }

  const n = st.seats.length;
  const rot = seated ? mySeatIdx : 0;
  const slotFor = (i) => slots[(i - rot + n) % n];
  const handPlayerOf = (userId) => hand?.players.find((p) => p.id === userId) ?? null;
  const me = handPlayerOf(user.id);
  const myToCall = handRunning && me
    ? Math.max(0, Math.min(hand.currentBet - me.streetContributed, me.stack))
    : 0;

  // The engine's pot is everything contributed all hand, including the chips
  // still sitting in front of players on this street — and those are drawn on
  // the felt as well, so showing the raw total counted them twice and made the
  // pot read far bigger than it was. The number in the middle is what has been
  // swept in; the bets join it when the street ends, which is exactly what the
  // chip-sweep animation already showed. Once the hand is over there are no
  // bets left in front, so the middle is the whole pot.
  const streetOut = hand ? hand.players.reduce((sum, p) => sum + p.streetContributed, 0) : 0;
  const potInMiddle = hand ? (handRunning ? hand.pot - streetOut : hand.pot) : 0;

  // Everything the preset buttons need to price a raise. Sizing works off the
  // true total — the pot as it will stand once these bets are collected — which
  // is what makes a pot-sized raise "call, then raise by what's then in there".
  const raiseState = legal?.raise
    ? {
        pot: hand.pot,
        currentBet: hand.currentBet,
        toCall: myToCall,
        minTo: legal.raise.minTo,
        maxTo: legal.raise.maxTo,
      }
    : null;
  const presets = raiseState ? presetsFor(raiseState) : [];
  const raiseAmount = raiseState ? clampRaise(raiseTo, raiseState) : 0;

  function setAmount(to) {
    const next = clampRaise(to, raiseState);
    setRaiseTo(next);
    setRaiseDraft(String(next / 100));
  }

  // Sizing always opens at the cheapest legal raise — slider hard left — so the
  // amount never carries over from the last decision.
  function openSizing() {
    setAmount(legal.raise.minTo);
    setSizing(true);
  }

  function togglePreselect(kind) {
    if (preselect === kind) return setPreselect(null);
    if (kind === 'check-call') armedCall.current = myToCall;
    setPreselect(kind);
  }
  const board = hand?.board ?? [];
  const actorName = handRunning && hand.actor !== user.id ? nickname(hand.actor) : null;
  const activeCount = st.seats.filter((s) => s && !s.sittingOut).length;
  const sitOut = seated && st.seats[mySeatIdx].sittingOut;

  return (
    <div className="tbl">
      <div className="stage__felt" aria-hidden="true" />

      <header className="tbl__bar">
        <div className="tbl__bar-left">
          <button type="button" className="tbl__back" onClick={backToLobby}>‹ Lobby</button>
          <span className="tbl__name">{st.name}</span>
          <span className="tbl__blinds">{fmt(st.smallBlind)} / {fmt(st.bigBlind)}</span>
          {st.sevenDeuce && (
            <span
              className="tbl__blinds tbl__blinds--code"
              title="Win a pot holding 7-2 offsuit and everyone at the table pays you a big blind"
            >
              7-2 game
            </span>
          )}
          {st.isPrivate && st.inviteCode && (
            <span className="tbl__blinds tbl__blinds--code" title="Share this code to invite players">
              Private · {st.inviteCode}
            </span>
          )}
          {st.watchers > 0 && (
            <span className="tbl__blinds" title="People watching without a seat">
              👁 {st.watchers}
            </span>
          )}
        </div>
        <div className="tbl__bar-right">
          {guest && (
            <Link className="tbl__mini tbl__mini--signin" to="/login">
              Sign in to play
            </Link>
          )}
          {!guest && !seated && (
            <button
              type="button"
              className="tbl__mini"
              title="Your profile and settings"
              onClick={() => setProfileOpen(true)}
            >
              Profile
            </button>
          )}
          <button
            type="button"
            className="tbl__mini"
            aria-pressed={muted}
            title={muted ? 'Unmute table sounds' : 'Mute table sounds'}
            onClick={() => {
              setMuted(!muted);
              setMutedState(!muted);
            }}
          >
            {muted ? '🔇' : '🔊'}
          </button>
          {st.isHost && (
            <button
              type="button"
              className="tbl__mini"
              onClick={() => send(st.tablePausedUntil ? 'table:resume' : 'table:pause', {})}
            >
              {st.tablePausedUntil ? 'Resume table' : 'Pause table'}
            </button>
          )}
          {seated && (
            <>
              {!sitOut && (
                <button
                  type="button"
                  className="tbl__mini"
                  aria-pressed={st.seats[mySeatIdx].sitOutNext}
                  title={
                    st.seats[mySeatIdx].sitOutNext
                      ? "You'll sit out after this hand — click to stay in"
                      : 'Skip the next hand — handy for adding chips'
                  }
                  onClick={() => send('table:sitOut', { on: !st.seats[mySeatIdx].sitOutNext })}
                >
                  {st.seats[mySeatIdx].sitOutNext ? 'Stay in' : 'Sit out'}
                </button>
              )}
              <button
              type="button"
              className="tbl__mini"
              onClick={() => { setModalError(''); setTopUpOpen(true); }}
              disabled={st.seats[mySeatIdx].chips >= st.maxBuyIn}
            >
              Add chips
            </button>
              <button
                type="button"
                className="tbl__mini"
                title="Your profile and settings"
                onClick={() => setProfileOpen(true)}
              >
                Profile
              </button>
              <button type="button" className="tbl__mini tbl__mini--leave" onClick={leaveTable}>
                Leave table
              </button>
            </>
          )}
        </div>
      </header>

      <div className="tbl__felt-area">
        <div className="oval" ref={ovalRef}>
          <div className="oval__brand" aria-hidden="true">♠ No Rake Club</div>

          {flights.map((f) => (
            <span
              key={f.id}
              className="oval__chipfly"
              aria-hidden="true"
              style={{
                left: `${f.left}%`,
                top: `${f.top}%`,
                '--dx': `${f.dx}px`,
                '--dy': `${f.dy}px`,
                animationDelay: `${f.delay}ms`,
              }}
            />
          ))}

          {hand && (
            <>
              {/* Once the hand is over the pot has been awarded, and the
                  result banner says who took it — so the blob steps aside and
                  the banner takes this spot rather than stacking two ways of
                  saying the same number. */}
              {!result && (
                <div className={`oval__pot ${hand.ritTwice ? 'oval__pot--high' : ''}`}>
                  <span className="oval__pot-label">Pot</span>
                  <span className="oval__pot-amount">{fmt(potInMiddle)}</span>
                </div>
              )}
              {/* One board container whatever the hand does. Running it twice
                  used to swap in a second, split container — which remounted
                  every card already on the felt and re-dealt them before the
                  fresh streets arrived. Same div, conditional class: the
                  shared cards keep their keys and never animate twice; only
                  the genuinely new columns mount. (At the moment the split
                  begins, every dealt card is shared — the all-in froze the
                  board — so nothing else changes shape.) */}
              <div className={`oval__board ${hand.ritTwice ? 'oval__board--split' : ''}`}>
                {(hand.ritTwice ? board.slice(0, sharedCount) : board).map((c, i) => (
                  <span
                    className="oval__board-card"
                    key={`${c}-${i}`}
                    style={{ animationDelay: `${boardDelays[i] ?? 0}ms` }}
                  >
                    <PlayingCard code={c} big />
                  </span>
                ))}
                {hand.ritTwice &&
                  Array.from({ length: 5 - sharedCount }, (_, k) => {
                    const i = sharedCount + k;
                    const c1 = board[i];
                    const c2 = hand.secondBoard?.[i];
                    return (
                      <span className="oval__ritcol" key={`col-${i}`}>
                        {c1 ? (
                          <span
                            className="oval__board-card"
                            style={{ animationDelay: `${boardDelays[i] ?? 0}ms` }}
                          >
                            <PlayingCard code={c1} big />
                          </span>
                        ) : (
                          <span className="oval__board-slot" aria-hidden="true" />
                        )}
                        {c2 ? (
                          <span
                            className="oval__board-card oval__board-card--run2"
                            style={{ animationDelay: `${rit2Delays[k] ?? 0}ms` }}
                          >
                            <PlayingCard code={c2} big />
                          </span>
                        ) : (
                          <span className="oval__board-slot" aria-hidden="true" />
                        )}
                      </span>
                    );
                  })}
              </div>
            </>
          )}

          {!hand && (
            <p className="oval__idle">
              {activeCount >= 2 ? 'Shuffling up — next hand is moments away.' : 'Waiting for one more player.'}
            </p>
          )}

          {result && (
            <div className="oval__result" role="status">
              {result.ranTwice && <p className="oval__result-tag">Ran it twice</p>}
              {result.winners.map((w) => (
                <p key={w.playerId} className="oval__result-line">
                  <b>{nickname(w.playerId)}</b> wins {fmt(w.amount)}
                  {w.hand ? ` — ${w.hand}` : ''}
                </p>
              ))}
              {result.bounties?.map((b) => (
                <p key={`b-${b.playerId}`} className="oval__result-line oval__result-line--bounty">
                  <b>{nickname(b.playerId)}</b> showed{' '}
                  {b.hole
                    .map((c) => c.slice(0, -1).replace('T', '10') + SUIT_GLYPH[c.slice(-1)])
                    .join(' ')}{' '}
                  — collects a {fmt(b.total)} bounty
                </p>
              ))}
              {st.runoutOffer && seated && (
                <button type="button" className="oval__runout" onClick={showRunout}>
                  See Runout
                </button>
              )}
            </div>
          )}

          {/* Street bets, placed between each seat and the pot */}
          {handRunning &&
            hand.players.map((p) => {
              const seatIdx = st.seats.findIndex((s) => s && s.userId === p.id);
              if (seatIdx === -1 || p.streetContributed === 0) return null;
              const slot = slotFor(seatIdx);
              const [bx, by] = toward(slot, slot[1] > 90 ? 0.68 : 0.52);
              return (
                <span className="oval__bet" key={p.id} style={{ left: `${bx}%`, top: `${by}%` }}>
                  {fmt(p.streetContributed)}
                </span>
              );
            })}

          {(() => {
            const chips = [];
            if (st.button >= 0 && st.seats[st.button]) {
              chips.push({ seat: st.button, label: 'D', cls: 'oval__dealer' });
            }
            if (st.sbSeat >= 0 && st.seats[st.sbSeat]) {
              chips.push({ seat: st.sbSeat, label: 'SB', cls: 'oval__dealer oval__dealer--sb' });
            }
            if (st.bbSeat >= 0 && st.seats[st.bbSeat]) {
              chips.push({ seat: st.bbSeat, label: 'BB', cls: 'oval__dealer oval__dealer--bb' });
            }
            const bySeat = new Map();
            for (const c of chips) {
              if (!bySeat.has(c.seat)) bySeat.set(c.seat, []);
              bySeat.get(c.seat).push(c);
            }
            return [...bySeat.entries()].flatMap(([seat, group]) => {
              const slot = slotFor(seat);
              // The viewer's own corner is the crowded one — big hole cards and
              // the hand label live there — so their chips keep the deeper tuck
              // toward the middle, clear of both.
              const atBottom = slot[1] > 90;
              const [dx, dy] = atBottom ? toward(slot, 0.5) : chipSpot(slot);
              return group.map((c, gi) => {
                // Heads-up the button is also the small blind, so two chips share
                // a seat. They spread by a share of the table's width, which on a
                // phone is a few pixels — nowhere near a chip — so the button hid
                // behind the blind until this widened for the portrait felt.
                const fan = (gi - (group.length - 1) / 2) * (compact ? 6.5 : 1.6);
                return (
                  <span
                    key={c.label}
                    className={c.cls}
                    style={{ left: `${dx + (atBottom ? -10 : 0) + fan}%`, top: `${dy}%` }}
                    aria-hidden="true"
                  >
                    {c.label}
                  </span>
                );
              });
            });
          })()}

          {st.seats.map((seat, i) => (
            <Seat
              key={i}
              seat={seat}
              slot={slotFor(i)}
              isMe={i === mySeatIdx}
              isActor={handRunning && seat && hand.actor === seat.userId}
              handPlayer={seat ? handPlayerOf(seat.userId) : null}
              showdown={showdown}
              canTake={!guest && !seated}
              dealOrder={(i - rot + n) % n}
              timeLow={Boolean(acting) && secondsLeft <= 5}
              isStraddler={Boolean(
                handRunning && hand.street === 'preflop' && seat && hand.straddler === seat.userId
              )}
              hasNote={seat ? Boolean(notes[seat.userId]) : false}
              won={seat ? (won?.get(seat.userId) ?? null) : null}
              onInspect={!guest && seat ? () => { setInspectError(''); setInspect(seat.userId); } : undefined}
              onTake={() => { setModalError(''); setBuySeat(i); }}
              canStraddle={i === mySeatIdx && st.nextStraddleSeat === i}
              onToggleStraddle={() => send('table:straddle', { on: !seat.straddleNext })}
            />
          ))}

          {/* Your own cards stay on the felt after a fold — dimmed and tagged,
              because knowing what you threw away is half the fun of watching
              the board run out. Once the hand is over, each card becomes a
              button: tap to turn it face up for the table, one or both. The
              wrapper is a button even mid-hand (just inert) so the cards never
              remount — a remount would replay the deal animation. */}
          {me && me.hole && (
            <div className={`tbl__myCards ${me.folded ? 'tbl__myCards--folded' : ''}`}>
              {me.folded && <span className="tbl__foldedTag">Folded</span>}
              {[0, 1].map((i) => {
                // Betting over = safe to show: the all-in runout (and the
                // run-it-twice offer) count, not just the finished hand.
                const canShow = hand.phase !== 'acting';
                const isShown = Boolean(me.shown?.[i]);
                return (
                  <button
                    key={i}
                    type="button"
                    className={`tbl__hole ${isShown ? 'tbl__hole--shown' : ''}`}
                    disabled={!canShow || isShown || busy}
                    onClick={() => send('table:show', { cards: [i] })}
                    aria-label={
                      isShown
                        ? 'This card is face up for the table'
                        : canShow
                          ? 'Show this card to the table'
                          : undefined
                    }
                  >
                    <PlayingCard code={me.hole[i]} big />
                    {canShow && <span className="tbl__showTag">{isShown ? 'Shown' : 'Show'}</span>}
                  </button>
                );
              })}
            </div>
          )}
          {me && !me.folded && shownLabel && (
            <span className="tbl__myHand" role="status">{shownLabel}</span>
          )}
        </div>
      </div>

      <footer className="tbl__dock">
        {acting &&
          (myTurn ||
            (hand?.phase === 'ritOffer' &&
              hand.ritOffer?.players.includes(user.id) &&
              !hand.ritOffer?.decided.includes(user.id))) && (
            <TurnClock
              acting={acting}
              secondsLeft={secondsLeft}
              remainingMs={remainingMs}
              busy={busy}
              onTime={hand?.phase === 'acting' ? () => send('table:time', {}) : null}
            />
          )}
        {!seated && (
          <p className="tbl__hint">
            {guest ? (
              <>You're watching as a guest — <Link className="tbl__hint-link" to="/login">sign in</Link> to take a seat.</>
            ) : (
              'Pick an open seat to join the game.'
            )}
          </p>
        )}
        {sitOut && (
          <div className="dock__actions">
            <span className="tbl__hint">You're sitting out.</span>
            <button
              type="button"
              className="act act--brass"
              disabled={busy || st.seats[mySeatIdx].chips < st.bigBlind}
              title={
                st.seats[mySeatIdx].chips < st.bigBlind
                  ? 'Add chips first — your stack is under a big blind'
                  : undefined
              }
              onClick={() => send('table:sitIn', {})}
            >
              Deal me back in
            </button>
          </div>
        )}
        {seated && !handRunning && !sitOut && (
          <p className="tbl__hint">
            {activeCount >= 2 ? 'Next hand is on the way…' : 'Waiting for another player to sit down.'}
          </p>
        )}
        {hand?.phase === 'ritOffer' && (() => {
          const offer = hand.ritOffer ?? { players: [], decided: [] };
          const mine = offer.players.includes(user.id) && !offer.decided.includes(user.id);
          if (!mine) {
            return <p className="tbl__hint">Deciding whether to run it once or twice…</p>;
          }
          return (
            <div className="dock__actions" role="group" aria-label="Run it once or twice?">
              <button
                type="button"
                className="act act--flat"
                disabled={busy}
                onClick={() => send('table:rit', { twice: false })}
              >
                Run it once
              </button>
              <button
                type="button"
                className="act act--brass"
                disabled={busy}
                onClick={() => send('table:rit', { twice: true })}
              >
                Run it twice
              </button>
            </div>
          );
        })()}
        {hand?.phase === 'runout' && <p className="tbl__hint">Running it out…</p>}
        {seated && hand?.phase === 'acting' && !myTurn && me && !me.folded && !me.allIn && (
          <div className="preselect" role="group" aria-label="Pre-select your next action">
            <span className="tbl__hint">Waiting on {actorName}…</span>
            <button
              type="button"
              className={`preselect__btn ${preselect === 'check-fold' ? 'preselect__btn--on' : ''}`}
              aria-pressed={preselect === 'check-fold'}
              onClick={() => togglePreselect('check-fold')}
            >
              Check/Fold
            </button>
            <button
              type="button"
              className={`preselect__btn ${preselect === 'check-call' ? 'preselect__btn--on' : ''}`}
              aria-pressed={preselect === 'check-call'}
              onClick={() => togglePreselect('check-call')}
            >
              {myToCall > 0 ? `Call ${fmt(myToCall)}` : 'Check'}
            </button>
            <button
              type="button"
              className={`preselect__btn ${preselect === 'call-any' ? 'preselect__btn--on' : ''}`}
              aria-pressed={preselect === 'call-any'}
              onClick={() => togglePreselect('call-any')}
            >
              Call any
            </button>
          </div>
        )}
        {seated && hand?.phase === 'acting' && !myTurn && !sitOut && (!me || me.folded || me.allIn) && (
          <p className="tbl__hint">{me && !me.folded ? `Waiting on ${actorName}…` : 'Hand in progress.'}</p>
        )}
        {myTurn && !sizing && (
          <div className="dock__actions">
            <button type="button" className="act act--fold" onClick={() => act({ type: 'fold' })} disabled={busy}>
              Fold
            </button>
            {legal.check && (
              <button type="button" className="act act--flat" onClick={() => act({ type: 'check' })} disabled={busy}>
                Check
              </button>
            )}
            {legal.call && (
              <button type="button" className="act act--flat" onClick={() => act({ type: 'call' })} disabled={busy}>
                Call {fmt(legal.call)}
              </button>
            )}
            {legal.raise && (
              <button type="button" className="act act--brass" disabled={busy} onClick={openSizing}>
                {legal.call ? 'Raise' : 'Bet'}
              </button>
            )}
          </div>
        )}

        {myTurn && sizing && legal.raise && (
          <div className="sizer" role="group" aria-label="Choose your bet size">
            <div className="sizer__presets">
              {presets.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  className={`sizer__preset ${raiseTo === p.to ? 'sizer__preset--on' : ''}`}
                  aria-pressed={raiseTo === p.to}
                  onClick={() => setAmount(p.to)}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="sizer__slide">
              <button
                type="button"
                className="sizer__step"
                aria-label="Less"
                disabled={raiseAmount <= legal.raise.minTo}
                onClick={() => setAmount(raiseAmount - st.bigBlind)}
              >
                −
              </button>
              <input
                className="dock__slider"
                type="range"
                min={legal.raise.minTo}
                max={legal.raise.maxTo}
                step={st.smallBlind}
                value={raiseAmount}
                onChange={(e) => setAmount(Number(e.target.value))}
                aria-label="Bet size"
              />
              <button
                type="button"
                className="sizer__step"
                aria-label="More"
                disabled={raiseAmount >= legal.raise.maxTo}
                onClick={() => setAmount(raiseAmount + st.bigBlind)}
              >
                +
              </button>
              <input
                className="sizer__amount"
                inputMode="decimal"
                onFocus={(e) => e.target.select()}
                value={raiseDraft}
                onChange={(e) => {
                  setRaiseDraft(e.target.value);
                  const cents = Math.round(Number(e.target.value) * 100);
                  if (Number.isFinite(cents) && cents > 0) setRaiseTo(cents);
                }}
                aria-label="Bet size in tokens"
              />
            </div>

            {/* The shot clock (and its +15s) rides above the dock, so it stays
                in reach while sizing — backing out to the dock to buy time
                would cost the seconds you were trying to buy. */}
            <div className="sizer__confirm">
              <button type="button" className="act act--ghost" onClick={() => setSizing(false)}>
                ‹ Back
              </button>
              {/* Changing your mind about raising shouldn't cost you a trip back
                  to the dock — but it does put chips in, so it lives down here
                  with the other button that commits, never up among the sizes. */}
              {legal.call && (
                <button
                  type="button"
                  className="act act--flat"
                  disabled={busy}
                  onClick={() => commit({ type: 'call' })}
                >
                  Call {fmt(legal.call)}
                </button>
              )}
              <button
                type="button"
                className="act act--brass"
                disabled={busy}
                onClick={() => commit({ type: 'raise', to: raiseAmount })}
              >
                {legal.call ? 'Raise to' : 'Bet'} {fmt(raiseAmount)}
              </button>
            </div>
          </div>
        )}
      </footer>

      {toast && <p className="tbl__toast" role="alert">{toast}</p>}
      {drainNotice && <p className="tbl__toast tbl__toast--notice" role="status">{drainNotice}</p>}
      {!drainNotice && notice && <p className="tbl__toast tbl__toast--notice" role="status">{notice}</p>}
      {st?.paused && !notice && !drainNotice && (
        <p className="tbl__toast tbl__toast--notice" role="status">
          The host has paused the club — the current hand finishes, and play resumes when the
          host says so. Your chips are safe, and you can leave any time.
        </p>
      )}
      {st?.tablePausedUntil && !st?.paused && !notice && !drainNotice && (
        <p className="tbl__toast tbl__toast--notice" role="status">
          {st.hand && st.hand.phase !== 'complete'
            ? 'The host is pausing the table — this hand finishes, then a short break.'
            : 'The table is on a break — back within 3 minutes, or when the host resumes. Your chips are safe, and you can leave any time.'}
        </p>
      )}

      {runout && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="The run-out that never came">
          <div className="modal__card modal__card--board">
            <p className="rail-card__label">Never dealt</p>
            <h2 className="modal__title">Runout</h2>
            <div className="runout__board">
              {runout.map((c, i) => (
                <PlayingCard key={`${c}-${i}`} code={c} big />
              ))}
            </div>
            <div className="modal__actions">
              <button type="button" className="act act--brass" onClick={() => setRunout(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {leaveWarn && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="You're still in this hand">
          <div className="modal__card">
            <h2 className="modal__title">You're still in this hand</h2>
            <p className="modal__note">
              Head to the lobby anyway and you'll be folded when the action reaches you. Your
              seat is held until this hand ends — come back before then and it's yours again.
            </p>
            <div className="modal__actions">
              <button type="button" className="act act--ghost" onClick={() => setLeaveWarn(false)}>
                Stay
              </button>
              <button
                type="button"
                className="act act--brass"
                disabled={busy}
                onClick={() => {
                  setLeaveWarn(false);
                  leaveTable();
                }}
              >
                Go to lobby
              </button>
            </div>
          </div>
        </div>
      )}

      {guest ? null : (
      <div className="chat">
        {chatOpen ? (
          <div className="chat__panel">
            <div className="chat__head">
              <span>Table talk</span>
              <button
                type="button"
                className="chat__hide"
                aria-label="Hide chat"
                onClick={() => setChatOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="chat__list" ref={chatListRef}>
              {chat.length === 0 && (
                <p className="chat__empty">Say hello</p>
              )}
              {chat.filter((m) => !mutedUsers.has(m.userId)).map((m, i) =>
                m.system ? (
                  <p className="chat__msg chat__msg--sys" key={`${m.at}-${i}`}>{m.text}</p>
                ) : (
                  <p className="chat__msg" key={`${m.at}-${i}`}>
                    <b className={m.userId === user.id ? 'chat__me' : ''}>{m.username}</b> {m.text}
                  </p>
                )
              )}
            </div>
            <form className="chat__form" onSubmit={sendChat}>
              <input
                className="chat__input"
                value={chatDraft}
                onChange={(e) => setChatDraft(e.target.value)}
                maxLength={200}
                placeholder="Table talk…"
                aria-label="Chat message"
              />
              <button className="chat__send" type="submit" disabled={!chatDraft.trim()}>
                Send
              </button>
            </form>
          </div>
        ) : (
          <button type="button" className="chat__toggle" onClick={() => setChatOpen(true)}>
            Chat
            {unread > 0 && <i className="chat__badge">{unread}</i>}
          </button>
        )}
      </div>
      )}

      {inspect !== null && (() => {
        const seat = st.seats.find((s) => s && s.userId === inspect);
        if (!seat) return null;
        return (
          <PlayerModal
            seat={seat}
            token={token}
            note={notes[inspect] ?? ''}
            canKick={st.isHost}
            chatMuted={mutedUsers.has(inspect)}
            busy={busy}
            error={inspectError}
            onClose={() => setInspect(null)}
            onToggleMute={() => toggleChatMute(inspect)}
            onSaveNote={async (draft) => {
              try {
                const { note } = await saveNote(token, inspect, draft);
                setNotes((prev) => {
                  const next = { ...prev };
                  if (note) next[inspect] = note;
                  else delete next[inspect];
                  return next;
                });
              } catch (err) {
                setInspectError(err.message);
              }
            }}
            onKick={() =>
              send('table:kick', { userId: inspect }, { onDone: () => setInspect(null) })
            }
          />
        );
      })()}

      {profileOpen === true && (
        <ProfileModal
          token={token}
          user={user}
          onUser={onUser}
          onToken={onToken}
          onSignOut={onSignOut}
          onClose={() => setProfileOpen(false)}
          onHistory={() => setProfileOpen('history')}
        />
      )}
      {profileOpen === 'history' && (
        <HandHistoryModal token={token} user={user} onClose={() => setProfileOpen(false)} />
      )}

      {buySeat !== null && (
        <AmountModal
          title={`Buy in — seat ${buySeat + 1}`}
          note={`You have ${Number(user.token_balance).toFixed(2)} tokens. Chips convert back to tokens when you leave.`}
          min={st.minBuyIn}
          max={st.maxBuyIn}
          initial={Math.min(st.maxBuyIn, st.minBuyIn * 2)}
          submitLabel="Take seat"
          busy={busy}
          error={modalError}
          onClose={() => setBuySeat(null)}
          onSubmit={(chips) =>
            send('table:sit', { seatIdx: buySeat, buyIn: chips }, { onDone: () => setBuySeat(null) })
          }
        />
      )}

      {topUpOpen && seated && (
        <AmountModal
          title="Add chips"
          note={`You have ${Number(user.token_balance).toFixed(2)} tokens. Top-ups apply between hands.`}
          min={100}
          max={Math.max(100, st.maxBuyIn - st.seats[mySeatIdx].chips)}
          initial={Math.max(100, st.maxBuyIn - st.seats[mySeatIdx].chips)}
          submitLabel="Add chips"
          busy={busy}
          error={modalError}
          onClose={() => setTopUpOpen(false)}
          onSubmit={(chips) => send('table:topUp', { chips }, { onDone: () => setTopUpOpen(false) })}
        />
      )}
    </div>
  );
}
