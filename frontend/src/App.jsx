import { useCallback, useEffect, useState } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { getMe } from './api';
import Landing from './pages/Landing.jsx';
import Lobby from './pages/Lobby.jsx';
import TablePage from './pages/TablePage.jsx';
import ResetPage from './pages/ResetPage.jsx';
import AdminPage from './pages/AdminPage.jsx';

const IDLE_LIMIT_MS = 60 * 60 * 1000;

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('token'));
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(sessionStorage.getItem('token')));

  const signOut = useCallback(() => {
    sessionStorage.removeItem('token');
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    if (!token) return;
    getMe(token)
      .then(({ user }) => setUser(user))
      .catch(() => {
        sessionStorage.removeItem('token');
        setToken(null);
      })
      .finally(() => setChecking(false));
  }, [token]);

  // Sign the player out after an hour with no interaction. A wall-clock
  // timestamp (not a single timeout) so a slept/backgrounded tab still expires.
  useEffect(() => {
    if (!token) return;
    let lastActive = Date.now();
    const bump = () => {
      lastActive = Date.now();
    };
    const check = () => {
      if (Date.now() - lastActive > IDLE_LIMIT_MS) signOut();
    };
    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, 30 * 1000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, bump));
      document.removeEventListener('visibilitychange', check);
      clearInterval(timer);
    };
  }, [token, signOut]);

  function handleAuthed(newToken, newUser) {
    sessionStorage.setItem('token', newToken);
    setToken(newToken);
    setUser(newUser);
    setChecking(false);
  }

  if (checking) {
    return (
      <main className="stage">
        <div className="stage__felt" aria-hidden="true" />
      </main>
    );
  }

  // Anyone may walk the floor: the lobby and the tables render in a
  // read-only guest mode without a token. Signing in lives at /login, and
  // playing — or anything else with a name or a chip attached — requires it.
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/lobby" replace />} />
      <Route
        path="/login"
        element={token ? <Navigate to="/lobby" replace /> : <Landing onAuthed={handleAuthed} />}
      />
      <Route path="/reset" element={<ResetPage />} />
      <Route
        path="/lobby"
        element={
          token && user ? (
            <Lobby
              token={token}
              user={user}
              onUser={setUser}
              onSignOut={signOut}
              onToken={(t) => {
                sessionStorage.setItem('token', t);
                setToken(t);
              }}
            />
          ) : (
            <Lobby token={null} user={null} onUser={() => {}} onSignOut={() => {}} onToken={() => {}} />
          )
        }
      />
      <Route
        path="/admin"
        element={
          token && user ? <AdminPage token={token} user={user} /> : <Navigate to="/login" replace />
        }
      />
      <Route
        path="/table/:tableId"
        element={
          token && user ? (
            <TablePage
              token={token}
              user={user}
              onUser={setUser}
              onSignOut={signOut}
              onToken={(t) => {
                sessionStorage.setItem('token', t);
                setToken(t);
              }}
            />
          ) : (
            <TablePage
              token={null}
              user={{ id: -1, username: null, token_balance: 0 }}
              onUser={() => {}}
              onSignOut={() => {}}
              onToken={() => {}}
            />
          )
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
