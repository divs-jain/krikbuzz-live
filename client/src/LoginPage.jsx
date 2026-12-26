import { useState } from 'react';
import { api, saveToken } from './api.js';

export default function LoginPage({ onLoggedIn, onShowSignup }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event) {
    event.preventDefault(); // stop the browser from reloading the page
    setError('');
    setLoading(true);
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: { email, password } });
      saveToken(data.token);
      onLoggedIn(data.user);
    } catch (err) {
      setError(err.message);
      setLoading(false);
    }
  }

  return (
    <main id="main" className="page">
      <h1>Log in</h1>
      <form onSubmit={handleSubmit}>
        <label htmlFor="login-email">Email</label>
        <input
          id="login-email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />

        <label htmlFor="login-password">Password</label>
        <input
          id="login-password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />

        {/* role="alert": screen readers read the error out as soon as it appears */}
        {error && <p role="alert" className="error">{error}</p>}

        <button type="submit" disabled={loading}>
          {loading ? 'Logging in…' : 'Log in'}
        </button>
      </form>

      <p>
        New here?{' '}
        <button type="button" className="link" onClick={onShowSignup}>
          Create an account
        </button>
      </p>
    </main>
  );
}
