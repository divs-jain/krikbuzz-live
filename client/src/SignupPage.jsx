import { useState } from 'react';
import { api, saveToken } from './api.js';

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
      const data = await api('/api/auth/signup', {
        method: 'POST',
        body: { name, email, password },
      });
      saveToken(data.token);
      onLoggedIn(data.user);
    } catch (err) {
      setError(err.message);
      setLoading(false);
    }
  }

  return (
    <main id="main" className="page">
      <h1>Create account</h1>
      <form onSubmit={handleSubmit}>
        <label htmlFor="signup-name">Name</label>
        <input
          id="signup-name"
          autoComplete="name"
          required
          maxLength={50}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />

        <label htmlFor="signup-email">Email</label>
        <input
          id="signup-email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />

        <label htmlFor="signup-password">Password</label>
        <input
          id="signup-password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
          aria-describedby="signup-password-hint"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <p id="signup-password-hint" className="hint">At least 8 characters</p>

        {error && <p role="alert" className="error">{error}</p>}

        <button type="submit" disabled={loading}>
          {loading ? 'Creating account…' : 'Create account'}
        </button>
      </form>

      <p>
        Already have an account?{' '}
        <button type="button" className="link" onClick={onShowLogin}>
          Log in
        </button>
      </p>
    </main>
  );
}
