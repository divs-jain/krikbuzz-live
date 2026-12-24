// Step 1 page: asks the server /api/health and shows the answer.
// It proves the browser -> server connection works, locally and on Render.
import { useEffect, useState } from 'react';

export default function App() {
  // 'loading' | 'ok' | 'error'
  const [status, setStatus] = useState('loading');

  useEffect(() => {
    fetch('/api/health')
      .then((res) => res.json())
      .then((data) => setStatus(data.status === 'ok' ? 'ok' : 'error'))
      .catch(() => setStatus('error'));
  }, []); // [] = run once, when the page first appears

  const text = {
    loading: 'Checking server…',
    ok: 'Server: ok',
    error: 'Server: not reachable',
  }[status];

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 16 }}>
      <h1>Krikbuzz Live</h1>
      {/* role="status" makes screen readers announce the text when it changes */}
      <p role="status">{text}</p>
    </main>
  );
}
