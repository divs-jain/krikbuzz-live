// "Ask the match": type, tap a suggestion or speak a question about the match so far.
// The server works the answer out from the stored balls; the AI never invents numbers.
import { useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { MicIcon, SendIcon, SparkIcon } from './icons.jsx';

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
  const [history, setHistory] = useState([]); // oldest first: { id, question, answer, refused }
  const [error, setError] = useState(null); // { message, question }
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);
  const recognition = useRef(null);
  const listRef = useRef(null);

  // Keep the newest answer in view.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [history, asking]);

  async function send(text) {
    const q = text.trim();
    if (!q || asking) return;
    setAsking(true);
    setError(null);
    try {
      const data = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: q } });
      setHistory((h) => [...h, { id: Date.now(), question: q, answer: data.answer, refused: data.function === 'none' }].slice(-10));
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
    <section className="section ask-card" aria-labelledby="ask-title">
      <div className="section-head">
        <h2 id="ask-title">Ask the match</h2>
        <span className="hint">Answers come from the stored balls</span>
      </div>

      {/* aria-live: the newest question and answer are read out when they appear. */}
      <div className="ask-list scroller" ref={listRef} tabIndex={0} role="region" aria-label="Questions and answers" aria-live="polite">
        {history.length === 0 && !asking ? (
          <div className="empty ask-empty">
            <span className="empty-icon"><SparkIcon /></span>
            <strong>Ask anything about this match</strong>
            Scores, top scorers, best bowlers, extras. Tap a suggestion below to start.
          </div>
        ) : (
          <ul className="qa">
            {history.map((item) => (
              <li key={item.id}>
                <p className="qa-q">{item.question}</p>
                <p className={`qa-a${item.refused ? ' refused' : ''}`}>
                  <span className="qa-label">{item.refused ? "Can't answer that" : 'Answer'}</span>
                  {item.answer}
                </p>
              </li>
            ))}
            {asking && (
              <li aria-busy="true" aria-label="Working out the answer">
                <p className="qa-a typing"><span /><span /><span /></p>
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="ask-bottom">
        {listening && <p role="status" className="hint">Listening… ask your question.</p>}
        {error && (
          <div className="alert" role="alert">
            {error.message}
            {error.question && <button type="button" className="btn btn-secondary btn-small" onClick={() => send(error.question)}>Try again</button>}
          </div>
        )}
        <div className="suggestions scroller-x" role="group" aria-label="Suggested questions">
          {SUGGESTIONS.map((q) => (
            <button key={q} type="button" className="suggestion" disabled={asking} onClick={() => send(q)}>{q}</button>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); send(question); }}>
          <div className="pill-input">
            <label htmlFor="ask-text" className="visually-hidden">Your question</label>
            <input
              id="ask-text"
              value={question}
              maxLength={MAX_LENGTH}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about this match"
              autoComplete="off"
            />
            {SpeechRecognition && (
              <button type="button" className="icon-btn mic" onClick={listen} aria-pressed={listening}
                aria-label={listening ? 'Stop listening' : 'Ask by voice'}>
                <MicIcon />
              </button>
            )}
            <button type="submit" className="icon-btn send" disabled={asking || !question.trim()} aria-label="Ask">
              <SendIcon />
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
