// The top bar plus one screen. No router library: one "view" variable decides.
import { useEffect, useState } from 'react';
import { api, getToken, clearToken } from './api.js';
import LoginPage from './LoginPage.jsx';
import SignupPage from './SignupPage.jsx';
import MatchPage from './MatchPage.jsx';

export default function App() {
  // view: 'match' | 'login' | 'signup'
  const [view, setView] = useState('match');
  const [user, setUser] = useState(null);
  const [checkingLogin, setCheckingLogin] = useState(Boolean(getToken()));

  // On page load: if a token is saved, ask the server who it belongs to.
  useEffect(() => {
    if (!getToken()) return;
    api('/api/auth/me')
      .then((data) => setUser(data.user))
      .catch(() => clearToken()) // expired or invalid: just show "Log in"
      .finally(() => setCheckingLogin(false));
  }, []); // [] = run once, when the page first appears

  function handleLoggedIn(newUser) {
    setUser(newUser);
    setView('match');
  }

  function handleLogout() {
    clearToken();
    setUser(null);
  }

  return (
    <>
      {/* Skip link: the first Tab press shows it, so keyboard users can jump past the top bar. */}
      <a className="skip-link" href="#main">Skip to content</a>
      <header className="top-bar">
        <button type="button" className="brand" onClick={() => setView('match')}>
          Krikbuzz Live
        </button>
        {checkingLogin ? null : user ? (
          <span className="who">
            {user.name} ({user.role}){' '}
            <button type="button" className="link" onClick={handleLogout}>Log out</button>
          </span>
        ) : (
          view === 'match' && (
            <button type="button" className="link" onClick={() => setView('login')}>Log in</button>
          )
        )}
      </header>

      {view === 'login' && (
        <LoginPage onLoggedIn={handleLoggedIn} onShowSignup={() => setView('signup')} />
      )}
      {view === 'signup' && (
        <SignupPage onLoggedIn={handleLoggedIn} onShowLogin={() => setView('login')} />
      )}
      {view === 'match' && (
        <main id="main" className="page">
          <MatchPage user={user} onLogin={() => setView('login')} />
        </main>
      )}
    </>
  );
}
