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

export const register = (username, password) =>
  request('/api/auth/register', { method: 'POST', body: { username, password } });

export const login = (username, password, code) =>
  request('/api/auth/login', { method: 'POST', body: { username, password, code } });

export const getMe = (token) => request('/api/users/me', { token });

export const getTables = (token) => request('/api/tables', { token });

export const getStats = (token) => request('/api/users/me/stats', { token });

export const getHands = (token) => request('/api/users/me/hands', { token });

export const createTable = (token, body) =>
  request('/api/tables', { method: 'POST', body, token });

export const findTableByCode = (token, code) =>
  request(`/api/tables/code/${encodeURIComponent(code)}`, { token });

export const getWallet = (token) => request('/api/wallet', { token });

export const getTransactions = (token) => request('/api/wallet/transactions', { token });

export const requestDeposit = (token, amount) =>
  request('/api/wallet/deposits', { method: 'POST', body: { amount }, token });

export const requestWithdrawal = (token, amount, address) =>
  request('/api/wallet/withdrawals', { method: 'POST', body: { amount, address }, token });

export const getSubscription = (token) => request('/api/subscription', { token });

export const subscriptionAction = (token, action, plan) =>
  request(`/api/subscription/${action}`, { method: 'POST', body: plan ? { plan } : {}, token });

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

export const deposit = (token, amount) =>
  request('/api/users/deposit', { method: 'POST', body: { amount }, token });
