// One helper for every call to our server.
// It adds the login token, sends JSON, and turns error responses into a message to show.

const TOKEN_KEY = 'krikbuzz_token';

// localStorage: small storage in the browser that survives a page reload.
export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}
export function saveToken(token) {
  localStorage.setItem(TOKEN_KEY, token);
}
export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('No connection. Check your internet and try again.');
  }

  const data = await res.json().catch(() => ({})); // empty object if the reply isn't JSON
  if (!res.ok) {
    const error = new Error(data.error || `Something went wrong (${res.status})`);
    error.status = res.status;
    throw error;
  }
  return data;
}
