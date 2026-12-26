import { useState } from 'react';
import { api, saveToken } from './api.js';
import PasswordField from './PasswordField.jsx';

function friendly(err) {
  if (err.status === 409) return 'An account with this email already exists. Log in instead.';
  return err.message;
}

export default function SignupPage({ onLoggedIn, onShowLogin }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await api('/api/auth/signup', { method: 'POST', body: { name, email, password } });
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
          <h1>Create account</h1>
          <p className="hint">Join to predict overs and chat with other fans.</p>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="signup-name">Name</label>
            <input id="signup-name" className="input" autoComplete="name" required maxLength={50}
              aria-describedby="signup-name-hint" value={name} onChange={(e) => setName(e.target.value)} />
            <p id="signup-name-hint" className="hint">Shown on the leaderboard and in chat</p>
          </div>
          <div className="field">
            <label htmlFor="signup-email">Email</label>
            <input id="signup-email" className="input" type="email" autoComplete="email" required
              value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="signup-password">Password</label>
            <PasswordField id="signup-password" autoComplete="new-password" minLength={8}
              describedBy="signup-password-hint" value={password} onChange={(e) => setPassword(e.target.value)} />
            <p id="signup-password-hint" className="hint">At least 8 characters</p>
          </div>
          {error && <p role="alert" className="alert">{error}</p>}
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? 'Creating account…' : 'Create account'}
          </button>
        </form>
        <p className="auth-foot">
          Already have an account?{' '}
          <button type="button" className="btn-link" onClick={onShowLogin}>Log in</button>
        </p>
      </div>
    </main>
  );
}
