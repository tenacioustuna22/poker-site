const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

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

export const login = (username, password) =>
  request('/api/auth/login', { method: 'POST', body: { username, password } });

export const getMe = (token) => request('/api/users/me', { token });

export const getTables = (token) => request('/api/tables', { token });

export const getStats = (token) => request('/api/users/me/stats', { token });

export const createTable = (token, body) =>
  request('/api/tables', { method: 'POST', body, token });

export const findTableByCode = (token, code) =>
  request(`/api/tables/code/${encodeURIComponent(code)}`, { token });

export const deposit = (token, amount) =>
  request('/api/users/deposit', { method: 'POST', body: { amount }, token });
