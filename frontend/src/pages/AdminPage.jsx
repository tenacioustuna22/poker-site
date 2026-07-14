import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import {
  getAdminOverview,
  adminSetMember,
  adminSetBanned,
  adminSetPaused,
  adminAdjust,
  adminCreateInvite,
  adminResetCode,
} from '../api';
import { fmt } from '../money';
import './lobby.css';
import './admin.css';

const when = (iso) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const idleDays = (iso) => (iso ? (Date.now() - new Date(iso)) / 86400000 : Infinity);

// How long since the site last heard from them, at the coarsest useful grain:
// the question this answers is "is this account still alive", not "when exactly".
function lastSeen(iso) {
  if (!iso) return 'never';
  const days = idleDays(iso);
  if (days < 1 / 24) return 'now';
  if (days < 1) return `${Math.floor(days * 24)}h ago`;
  if (days < 30) return `${Math.floor(days)}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

const IDLE_DAYS = 30;

// Every player lands in exactly one bucket, so the order here is the
// precedence: losing access outranks going quiet, and going quiet outranks
// whether the membership happens to be paid up.
function bucketOf(p) {
  if (p.banned_at) return 'banned';
  if (idleDays(p.last_active_at) >= IDLE_DAYS) return 'inactive';
  return p.is_admin || p.is_member ? 'active' : 'needs';
}

const BUCKETS = [
  { key: 'needs', label: 'Needs membership' },
  { key: 'active', label: 'Active' },
  { key: 'inactive', label: 'Inactive' },
  { key: 'banned', label: 'Banned' },
];

const TABS = [
  ['players', 'Players'],
  ['invites', 'Invites'],
  ['money', 'Money'],
];

// Membership is a term now, not a switch — the cell reads as time left.
function memberStatus(p) {
  if (!p.member_until) return { cls: '', label: 'not a member' };
  const until = new Date(p.member_until);
  if (until > new Date()) {
    const days = Math.max(1, Math.ceil((until - Date.now()) / 86400000));
    return { cls: 'admin__memberState--on', label: `${days}d left` };
  }
  return {
    cls: 'admin__memberState--lapsed',
    label: `expired ${until.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
  };
}

function AdjustModal({ token, player, onDone, onClose }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(sign) {
    setError('');
    setBusy(true);
    try {
      await adminAdjust(token, player.id, sign * Number(amount), note);
      onDone();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Adjust ${player.username}`}>
      <div className="modal__card">
        <p className="rail-card__label">Adjust balance</p>
        <h2 className="profile__name">{player.username}</h2>
        <p className="modal__note">
          Holds {Number(player.token_balance).toFixed(2)} tokens
          {Number(player.chips_in_play) > 0 ? ` plus ${fmt(player.chips_in_play)} in chips at a table` : ''}.
          Use <b>+ Give</b> to hand out tokens and <b>− Remove</b> when someone cashes out with
          you. Every change lands in their transaction history.
        </p>
        <label className="field create__field">
          <span className="field__label">Amount (tokens)</span>
          <input
            className="field__input"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            autoFocus
          />
        </label>
        <label className="field create__field">
          <span className="field__label">Note (optional)</span>
          <input
            className="field__input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={200}
            placeholder="paid me $20 cash"
          />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="admin__adjustActions">
          <button type="button" className="chip-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="chip-btn admin__debit"
            disabled={busy || !(Number(amount) > 0)}
            onClick={() => submit(-1)}
          >
            − Remove
          </button>
          <button
            type="button"
            className="chip-btn chip-btn--brass"
            disabled={busy || !(Number(amount) > 0)}
            onClick={() => submit(1)}
          >
            + Give
          </button>
        </div>
      </div>
    </div>
  );
}

function PlayerRow({ p, banning, onBanIntent, onBan, onMember, onAdjust, onReset }) {
  return (
    <div className="admin__grid">
      <span className="admin__name">
        <b className="admin__uname">{p.username}</b>
        {p.is_admin && <i className="admin__tag">host</i>}
        {p.banned_at && (
          <i className="admin__tag admin__tag--banned" title={`Banned ${when(p.banned_at)}`}>
            banned
          </i>
        )}
        {p.reset_requested_at && (
          <i className="admin__tag admin__tag--reset" title={`Asked ${when(p.reset_requested_at)}`}>
            reset?
          </i>
        )}
      </span>
      <span className="admin__num">{Number(p.token_balance).toFixed(2)}</span>
      <span className="admin__num">{Number(p.chips_in_play) > 0 ? fmt(p.chips_in_play) : '—'}</span>
      <span
        className={`admin__seen ${idleDays(p.last_active_at) >= IDLE_DAYS ? 'admin__seen--cold' : ''}`}
        title={p.last_login_at ? `Last signed in ${when(p.last_login_at)}` : 'Has never signed in'}
      >
        {lastSeen(p.last_active_at)}
      </span>
      <span className="admin__memberCell">
        {p.is_admin ? (
          <span className="admin__memberState">always</span>
        ) : (
          <>
            <span className={`admin__memberState ${memberStatus(p).cls}`}>
              {memberStatus(p).label}
            </span>
            <span className="admin__memberBtns">
              <button type="button" className="admin__member" onClick={() => onMember(p, true)}>
                +1 month
              </button>
              {p.member_until && (
                <button
                  type="button"
                  className="admin__member admin__member--off"
                  onClick={() => onMember(p, false)}
                >
                  Revoke
                </button>
              )}
            </span>
          </>
        )}
      </span>
      <span className="admin__actions">
        {banning === p.id ? (
          <>
            <button type="button" className="lob__signout admin__ban" onClick={() => onBan(p, true)}>
              Confirm ban
            </button>
            <button type="button" className="lob__signout" onClick={() => onBanIntent(null)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button type="button" className="lob__signout" onClick={() => onAdjust(p)}>
              Adjust
            </button>
            <button type="button" className="lob__signout" onClick={() => onReset(p)}>
              Reset
            </button>
            {!p.is_admin &&
              (p.banned_at ? (
                <button type="button" className="lob__signout" onClick={() => onBan(p, false)}>
                  Unban
                </button>
              ) : (
                <button
                  type="button"
                  className="lob__signout admin__ban"
                  onClick={() => onBanIntent(p.id)}
                >
                  Ban
                </button>
              ))}
          </>
        )}
      </span>
    </div>
  );
}

export default function AdminPage({ token, user }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [adjusting, setAdjusting] = useState(null);
  const [freshCode, setFreshCode] = useState('');
  const [freshReset, setFreshReset] = useState(null);
  const [banning, setBanning] = useState(null);
  const [tab, setTab] = useState('players');
  const [search, setSearch] = useState('');
  const [pausing, setPausing] = useState(false);
  // The two lists the host acts on are open; the two they only consult are not.
  const [shut, setShut] = useState({ inactive: true, banned: true });

  const load = () =>
    getAdminOverview(token)
      .then(setData)
      .catch((err) => setError(err.message));

  useEffect(() => {
    if (user.is_admin) load();
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!user.is_admin) return <Navigate to="/lobby" replace />;

  async function setMembership(p, on) {
    try {
      await adminSetMember(token, p.id, on);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function togglePause(on) {
    try {
      await adminSetPaused(token, on);
      setPausing(false);
      load();
    } catch (err) {
      setError(err.message);
      setPausing(false);
    }
  }

  async function setBanned(p, banned) {
    try {
      await adminSetBanned(token, p.id, banned);
      setBanning(null);
      load();
    } catch (err) {
      setError(err.message);
      setBanning(null);
    }
  }

  async function newResetCode(p) {
    try {
      const { code, username } = await adminResetCode(token, p.id);
      setFreshReset({ code, username });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function newInvite() {
    try {
      const { code } = await adminCreateInvite(token);
      setFreshCode(code);
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  const q = search.trim().toLowerCase();
  const hits = (data?.players ?? []).filter((p) => !q || p.username.toLowerCase().includes(q));
  const grouped = { needs: [], active: [], inactive: [], banned: [] };
  for (const p of hits) grouped[bucketOf(p)].push(p);

  return (
    <div className="lob">
      <div className="stage__felt" aria-hidden="true" />
      <header className="lob__bar">
        <div className="brand">
          <span className="brand__pip" aria-hidden="true">♠</span>
          <span className="brand__name">No Rake Club · Host</span>
        </div>
        <div className="lob__bar-right">
          <Link className="lob__signout" to="/lobby">‹ Lobby</Link>
        </div>
      </header>

      <div className="admin">
        {error && <p className="error" role="alert">{error}</p>}
        {!data && !error && <p className="lob__empty">Opening the books…</p>}

        {data?.halt && (
          <section className="admin__halted" role="alert">
            <p className="admin__haltedTitle">The club is halted — nobody can play</p>
            <p className="admin__haltedWhy">{data.halt.reason}</p>
            <p className="admin__haltedWhen">Stopped {when(data.halt.at)}. No money has been lost.</p>
            <pre className="admin__haltedFix">
{`nssm stop NoRakeClub
cd C:\\poker\\backend
npm run repair-balances            # see what drifted
npm run repair-balances -- --fix   # rebuild from the ledger, lift the halt
nssm start NoRakeClub`}
            </pre>
          </section>
        )}

        {data && !data.halt && data.audit?.silentHours > 2 && (
          <section className="admin__stale" role="alert">
            <p className="admin__staleTitle">
              The audit has not run for {Math.floor(data.audit.silentHours)} hours
            </p>
            <p className="admin__staleWhy">
              Nothing is watching the books. Play continues for now, but the club stops itself
              after six hours of silence. Check the <b>PokerAudit</b> scheduled task.
            </p>
          </section>
        )}

        {data && (
          <>
            <div className="admin__supply">
              <div className="admin__stat">
                <b>{Number(data.supply.granted).toFixed(2)}</b>
                <span>tokens issued, net</span>
              </div>
              <div className="admin__stat">
                <b>{Number(data.supply.inBalances).toFixed(2)}</b>
                <span>in balances</span>
              </div>
              <div className="admin__stat">
                <b>{Number(data.supply.onTables).toFixed(2)}</b>
                <span>on tables as chips</span>
              </div>
            </div>

            <div className="admin__bar">
              <div className="admin__tabs" role="tablist">
                {TABS.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={tab === key}
                    className={`admin__tab ${tab === key ? 'admin__tab--on' : ''}`}
                    onClick={() => setTab(key)}
                  >
                    {label}
                    {key === 'players' && <i className="admin__tabCount">{data.players.length}</i>}
                  </button>
                ))}
              </div>
              <span className="admin__pauseCtl">
                {data.paused ? (
                  <>
                    <i className="admin__pausedNote">Paused since {when(data.paused)}</i>
                    <button type="button" className="lob__signout" onClick={() => togglePause(false)}>
                      Resume play
                    </button>
                  </>
                ) : pausing ? (
                  <>
                    <button
                      type="button"
                      className="lob__signout admin__ban"
                      onClick={() => togglePause(true)}
                    >
                      Confirm pause
                    </button>
                    <button type="button" className="lob__signout" onClick={() => setPausing(false)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button type="button" className="lob__signout" onClick={() => setPausing(true)}>
                    Pause club
                  </button>
                )}
              </span>
            </div>

            {tab === 'players' && (
              <>
                <div className="admin__search">
                  <input
                    type="search"
                    className="admin__searchInput"
                    placeholder="Search players…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="Search players"
                  />
                  {q && (
                    <span className="admin__searchCount">
                      {hits.length} {hits.length === 1 ? 'match' : 'matches'}
                    </span>
                  )}
                </div>

                {freshReset && (
                  <p className="admin__freshCode">
                    Reset code for {freshReset.username}: <b>{freshReset.code}</b> — share it
                    privately; it works once and expires in an hour.
                  </p>
                )}

                {q && hits.length === 0 && <p className="lob__empty">Nobody matches that.</p>}

                {BUCKETS.map(({ key, label }) => {
                  const rows = grouped[key];
                  // A search reaches into every bucket, so they all open: a hit
                  // hiding inside a collapsed section is a search that lied.
                  const open = q ? true : !shut[key];
                  if (q && rows.length === 0) return null;
                  return (
                    <section className="admin__card" key={key}>
                      <button
                        type="button"
                        className="admin__sectionHead"
                        aria-expanded={open}
                        onClick={() => setShut((s) => ({ ...s, [key]: !s[key] }))}
                      >
                        <span className="admin__sectionTitle">{label}</span>
                        <span className="admin__sectionCount">{rows.length}</span>
                        <span className="admin__chev" aria-hidden="true">{open ? '−' : '+'}</span>
                      </button>

                      {open && rows.length === 0 && <p className="lob__empty">Nobody here.</p>}
                      {open && rows.length > 0 && (
                        <>
                          <div className="admin__grid admin__grid--head" aria-hidden="true">
                            <span>Player</span><span>Balance</span><span>At tables</span>
                            <span>Last seen</span><span>Member</span><span></span>
                          </div>
                          {rows.map((p) => (
                            <PlayerRow
                              key={p.id}
                              p={p}
                              banning={banning}
                              onBanIntent={setBanning}
                              onBan={setBanned}
                              onMember={setMembership}
                              onAdjust={setAdjusting}
                              onReset={newResetCode}
                            />
                          ))}
                        </>
                      )}
                    </section>
                  );
                })}
              </>
            )}

            {tab === 'invites' && (
              <section className="admin__card">
                <div className="admin__inviteHead">
                  <p className="code-form__label">Invites</p>
                  <button type="button" className="create-btn admin__newInvite" onClick={newInvite}>
                    + New invite
                  </button>
                </div>
                {freshCode && (
                  <p className="admin__freshCode">
                    Share this code: <b>{freshCode}</b>
                  </p>
                )}
                <div className="admin__invites">
                  {data.invites.length === 0 && <p className="lob__empty">No invites yet.</p>}
                  {data.invites.map((i) => (
                    <span
                      key={i.code}
                      className={`admin__invite ${i.used_at ? 'admin__invite--used' : ''}`}
                      title={i.used_at ? `Used by ${i.used_by}` : `Created ${when(i.created_at)}`}
                    >
                      {i.code}
                      {i.used_by && <i> → {i.used_by}</i>}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {tab === 'money' && (
              <section className="admin__card">
                <p className="code-form__label">Recent adjustments</p>
                <p className="admin__archiveNote">
                  The full history lives in the audit books; this is the last handful.
                </p>
                {data.adjustments.length === 0 && <p className="lob__empty">None yet.</p>}
                {data.adjustments.map((a) => (
                  <div className="admin__grid admin__grid--feed" key={a.id}>
                    <span className="admin__name">{a.username}</span>
                    <span
                      className={`admin__num ${Number(a.amount) > 0 ? 'hist__net--up' : 'hist__net--down'}`}
                    >
                      {Number(a.amount) > 0 ? '+' : ''}
                      {Number(a.amount).toFixed(2)}
                    </span>
                    <span className="admin__note">{a.note ?? ''}</span>
                    <span className="hist__when">{when(a.created_at)}</span>
                  </div>
                ))}
              </section>
            )}
          </>
        )}
      </div>

      {adjusting && (
        <AdjustModal
          token={token}
          player={adjusting}
          onClose={() => setAdjusting(null)}
          onDone={() => {
            setAdjusting(null);
            load();
          }}
        />
      )}
    </div>
  );
}
