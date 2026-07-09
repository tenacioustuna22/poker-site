import { useEffect, useState } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { getMe } from './api';
import Landing from './pages/Landing.jsx';
import Lobby from './pages/Lobby.jsx';
import TablePage from './pages/TablePage.jsx';
import ResetPage from './pages/ResetPage.jsx';
import AdminPage from './pages/AdminPage.jsx';

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem('token'));
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(localStorage.getItem('token')));

  useEffect(() => {
    if (!token) return;
    getMe(token)
      .then(({ user }) => setUser(user))
      .catch(() => {
        localStorage.removeItem('token');
        setToken(null);
      })
      .finally(() => setChecking(false));
  }, [token]);

  function handleAuthed(newToken, newUser) {
    localStorage.setItem('token', newToken);
    setToken(newToken);
    setUser(newUser);
    setChecking(false);
  }

  function signOut() {
    localStorage.removeItem('token');
    setToken(null);
    setUser(null);
  }

  if (checking) {
    return (
      <main className="stage">
        <div className="stage__felt" aria-hidden="true" />
      </main>
    );
  }

  return (
    <Routes>
      <Route
        path="/"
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
                localStorage.setItem('token', t);
                setToken(t);
              }}
            />
          ) : (
            <Navigate to="/" replace />
          )
        }
      />
      <Route
        path="/admin"
        element={
          token && user ? <AdminPage token={token} user={user} /> : <Navigate to="/" replace />
        }
      />
      <Route
        path="/table/:tableId"
        element={
          token && user ? (
            <TablePage token={token} user={user} onUser={setUser} />
          ) : (
            <Navigate to="/" replace />
          )
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
