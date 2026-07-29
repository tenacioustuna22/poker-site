const API_URL =
  import.meta.env.VITE_API_URL ?? (import.meta.env.PROD ? '' : 'http://localhost:4000');

async function request(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

export const register = (username, password, invite) =>
  request('/api/auth/register', { method: 'POST', body: { username, password, invite } });

export const login = (username, password, code) =>
  request('/api/auth/login', { method: 'POST', body: { username, password, code } });

export const getMe = (token) => request('/api/users/me', { token });

// Without a token these fall back to the public, read-only shop-window
// endpoints — same shapes, minus anything that identifies a player.
export const getTables = (token) =>
  request(token ? '/api/tables' : '/api/public/tables', { token });

export const getStakes = (token) => request('/api/tables/stakes', { token });

export const getStats = (token) => request('/api/users/me/stats', { token });

export const getHands = (token) => request('/api/users/me/hands', { token });

export const getPlayerStats = (token, playerId) =>
  request(`/api/users/${playerId}/stats`, { token });

export const setStatsPublic = (token, on) =>
  request('/api/users/me/stats-public', { method: 'POST', body: { on }, token });

export const getLeaderboard = (token) =>
  request(token ? '/api/users/leaderboard' : '/api/public/leaderboard', { token });

export const createTable = (token, body) =>
  request('/api/tables', { method: 'POST', body, token });

export const findTableByCode = (token, code) =>
  request(`/api/tables/code/${encodeURIComponent(code)}`, { token });

export const getTransactions = (token) => request('/api/users/me/transactions', { token });

export const renewMembership = (token) =>
  request('/api/users/me/renew-membership', { method: 'POST', body: {}, token });

export const getAdminOverview = (token) => request('/api/admin/overview', { token });

export const adminSetMember = (token, playerId, member) =>
  request(`/api/admin/players/${playerId}/member`, { method: 'POST', body: { member }, token });

export const adminAdjust = (token, playerId, amount, note) =>
  request(`/api/admin/players/${playerId}/adjust`, { method: 'POST', body: { amount, note }, token });

export const adminSetBanned = (token, playerId, banned) =>
  request(`/api/admin/players/${playerId}/ban`, { method: 'POST', body: { banned }, token });

export const adminSetPaused = (token, on) =>
  request('/api/admin/pause', { method: 'POST', body: { on }, token });

export const adminCreateInvite = (token) =>
  request('/api/admin/invites', { method: 'POST', body: {}, token });

export const adminResetCode = (token, playerId) =>
  request(`/api/admin/players/${playerId}/reset-code`, { method: 'POST', body: {}, token });

export const forgotPassword = (username) =>
  request('/api/auth/forgot', { method: 'POST', body: { username } });

export const resetPassword = (token, password) =>
  request('/api/auth/reset', { method: 'POST', body: { token, password } });

export const changePassword = (token, currentPassword, newPassword) =>
  request('/api/auth/change-password', { method: 'POST', body: { currentPassword, newPassword }, token });

export const logoutAll = (token) =>
  request('/api/auth/logout-all', { method: 'POST', body: {}, token });

export const setup2fa = (token) => request('/api/auth/2fa/setup', { method: 'POST', body: {}, token });

export const enable2fa = (token, code) =>
  request('/api/auth/2fa/enable', { method: 'POST', body: { code }, token });

export const disable2fa = (token, code) =>
  request('/api/auth/2fa/disable', { method: 'POST', body: { code }, token });

export const getNotes = (token) => request('/api/notes', { token });

export const saveNote = (token, subjectId, note) =>
  request(`/api/notes/${subjectId}`, { method: 'PUT', body: { note }, token });
