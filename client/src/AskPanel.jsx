// "Ask the match": type a question about the match so far, get an answer worked out by the server.
import { useState } from 'react';
import { api } from './api.js';

const MAX_LENGTH = 300;

export default function AskPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null); // { question, answer }
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);

  async function ask(event) {
    event.preventDefault();
    const q = question.trim();
    if (!q) return;
    setAsking(true);
    setError('');
    try {
      const data = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: q } });
      setAnswer({ question: q, answer: data.answer });
      setQuestion('');
    } catch (err) {
      setError(err.message);
    } finally {
      setAsking(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="ask-title">
      <h2 id="ask-title">Ask the match</h2>
      <form onSubmit={ask}>
        <label htmlFor="ask-text" className="visually-hidden">Your question</label>
        <div className="row">
          <input
            id="ask-text"
            value={question}
            maxLength={MAX_LENGTH}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Who is the top scorer?"
            autoComplete="off"
          />
          <button type="submit" disabled={asking || !question.trim()}>{asking ? 'Asking…' : 'Ask'}</button>
        </div>
      </form>
      <p className="hint">About the balls bowled so far: score, top scorer, a player, extras, the chase…</p>
      {error && <p role="alert" className="error">{error}</p>}
      {/* aria-live: screen readers read the answer when it appears. */}
      <div aria-live="polite">
        {answer && (
          <div className="answer">
            <p className="answer-q">{answer.question}</p>
            <p>{answer.answer}</p>
          </div>
        )}
      </div>
    </section>
  );
}
