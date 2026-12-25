// Chooses which screen to show. No router library: one "view" variable decides.
import { useEffect, useState } from 'react';
import { api, getToken, clearToken } from './api.js';
import LoginPage from './LoginPage.jsx';
import SignupPage from './SignupPage.jsx';

export default function App() {
  // view: 'loading' | 'login' | 'signup' | 'home'
  const [view, setView] = useState(getToken() ? 'loading' : 'login');
  const [user, setUser] = useState(null);

  // On page load: if a token is saved, ask the server who it belongs to.
  useEffect(() => {
    if (!getToken()) return;
    api('/api/auth/me')
      .then((data) => {
        setUser(data.user);
        setView('home');
      })
      .catch(() => {
        clearToken(); // expired or invalid: log in again
        setView('login');
      });
  }, []); // [] = run once, when the page first appears

  function handleLoggedIn(newUser) {
    setUser(newUser);
    setView('home');
  }

  function handleLogout() {
    clearToken();
    setUser(null);
    setView('login');
  }

  if (view === 'loading') {
    return (
      <main className="page">
        <p role="status">Loading…</p>
      </main>
    );
  }
  if (view === 'signup') {
    return <SignupPage onLoggedIn={handleLoggedIn} onShowLogin={() => setView('login')} />;
  }
  if (view === 'login') {
    return <LoginPage onLoggedIn={handleLoggedIn} onShowSignup={() => setView('signup')} />;
  }

  return (
    <main className="page">
      <h1>Krikbuzz Live</h1>
      <p>
        Logged in as <strong>{user.name}</strong> ({user.role})
      </p>
      <button type="button" onClick={handleLogout}>Log out</button>
    </main>
  );
}
