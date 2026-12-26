// "Ask the match": type, tap a suggestion or speak a question about the match so far.
// The server works the answer out from the stored balls; the AI never invents numbers.
import { useRef, useState } from 'react';
import { api } from './api.js';
import { MicIcon } from './icons.jsx';

const MAX_LENGTH = 300;
const SUGGESTIONS = [
  "What's the score?",
  'Who is the top scorer?',
  'Who is the best bowler?',
  'How many runs are needed?',
  'How many extras?',
  'Who won the last match?',
];

// Voice: the browser's Web Speech API turns speech into text. Not every browser has it
// (Chrome, Edge and Safari do, Firefox does not), so the button only appears where it exists.
// Chrome sends the audio to Google's servers to recognise it (see README).
const SpeechRecognition = typeof window !== 'undefined'
  ? window.SpeechRecognition || window.webkitSpeechRecognition
  : undefined;

export default function AskPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState([]); // newest first: { question, answer, refused }
  const [error, setError] = useState(null); // { message, question }
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);
  const recognition = useRef(null);

  async function send(text) {
    const q = text.trim();
    if (!q || asking) return;
    setAsking(true);
    setError(null);
    try {
      const data = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: q } });
      setHistory((h) => [{ question: q, answer: data.answer, refused: data.function === 'none' }, ...h].slice(0, 4));
      setQuestion('');
    } catch (err) {
      setError({
        message: err.status === 429 ? "That's a lot of questions. Wait a minute and try again." : err.message,
        question: q,
      });
    } finally {
      setAsking(false);
    }
  }

  function listen() {
    if (listening) {
      recognition.current?.stop();
      return;
    }
    const r = new SpeechRecognition();
    r.lang = 'en-IN';
    r.interimResults = false;
    r.onresult = (event) => {
      const heard = event.results[0][0].transcript.slice(0, MAX_LENGTH);
      setQuestion(heard);
      send(heard);
    };
    r.onerror = (event) => {
      setError({ message: event.error === 'not-allowed' ? 'Microphone access was refused.' : "Didn't catch that. Try again or type it.", question: null });
    };
    r.onend = () => setListening(false);
    recognition.current = r;
    setError(null);
    setListening(true);
    r.start();
  }

  return (
    <section className="section" aria-labelledby="ask-title">
      <h2 id="ask-title">Ask the match</h2>
      <p className="hint">Questions about the balls bowled so far. Answers come from the stored data.</p>
      <form onSubmit={(e) => { e.preventDefault(); send(question); }}>
        <label htmlFor="ask-text" className="visually-hidden">Your question</label>
        <div className="row">
          <input
            id="ask-text"
            className="input"
            value={question}
            maxLength={MAX_LENGTH}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Who is the top scorer?"
            autoComplete="off"
          />
          {SpeechRecognition && (
            <button type="button" className="mic" onClick={listen} aria-pressed={listening}
              aria-label={listening ? 'Stop listening' : 'Ask by voice'}>
              <MicIcon />
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={asking || !question.trim()}>
            {asking ? 'Asking…' : 'Ask'}
          </button>
        </div>
      </form>
      <div className="suggestions" aria-label="Suggested questions">
        {SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="suggestion" disabled={asking} onClick={() => send(s)}>{s}</button>
        ))}
      </div>
      {listening && <p role="status">Listening… ask your question.</p>}
      {error && (
        <div className="alert" role="alert">
          {error.message}
          {error.question && <button type="button" className="btn btn-secondary" onClick={() => send(error.question)}>Try again</button>}
        </div>
      )}
      {/* aria-live on the answers only: the newest answer is read out when it appears. */}
      <div aria-live="polite">
        {history.length === 0 && !asking ? (
          <p className="empty"><strong>Ask anything about this match</strong>Tap a suggestion to start.</p>
        ) : (
          <ul className="qa">
            {asking && <li aria-busy="true"><span className="skeleton w-60" /><span className="skeleton tall" /></li>}
            {history.map((item, i) => (
              <li key={history.length - i}>
                <p className="qa-q">{item.question}</p>
                <p className={`qa-a${item.refused ? ' refused' : ''}`}>
                  <span className="qa-label">{item.refused ? "Can't answer that" : 'Answer'}</span>
                  {item.answer}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
