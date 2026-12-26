import { useState } from 'react';
import { api, saveToken } from './api.js';
import PasswordField from './PasswordField.jsx';

// Server messages made friendlier for people.
function friendly(err) {
  if (err.status === 401) return 'Wrong email or password. Check them and try again.';
  if (err.status === 429) return 'Too many failed tries. Wait a few minutes, then try again.';
  return err.message;
}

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
      setError(friendly(err));
      setLoading(false);
    }
  }

  return (
    <main id="main" className="auth">
      <div className="auth-card">
        <div className="auth-head">
          <h1>Log in</h1>
          <p className="hint">Welcome back. Log in to predict overs and chat.</p>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="login-email">Email</label>
            <input id="login-email" className="input" type="email" autoComplete="email" required
              value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="login-password">Password</label>
            <PasswordField id="login-password" autoComplete="current-password"
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {/* role="alert": screen readers read the error out as soon as it appears */}
          {error && <p role="alert" className="alert">{error}</p>}
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? 'Logging in…' : 'Log in'}
          </button>
        </form>
        <p className="auth-foot">
          New here?{' '}
          <button type="button" className="btn-link" onClick={onShowSignup}>Create an account</button>
        </p>
      </div>
    </main>
  );
}
