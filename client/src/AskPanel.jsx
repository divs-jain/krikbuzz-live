// "Ask the match": type a question about the match so far, get an answer worked out by the server.
import { useRef, useState } from 'react';
import { api } from './api.js';

const MAX_LENGTH = 300;

// Voice: the browser's Web Speech API turns speech into text. Not every browser has it
// (Chrome and Safari do, Firefox does not), so the button only appears where it exists.
// Chrome sends the audio to Google's servers to recognise it (see README).
const SpeechRecognition = typeof window !== 'undefined'
  ? window.SpeechRecognition || window.webkitSpeechRecognition
  : undefined;

export default function AskPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null); // { question, answer }
  const [error, setError] = useState('');
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);
  const recognition = useRef(null);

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
      send(heard); // ask at once
    };
    r.onerror = (event) => {
      setError(event.error === 'not-allowed' ? 'Microphone access was refused.' : "Didn't catch that. Try again or type it.");
    };
    r.onend = () => setListening(false);
    recognition.current = r;
    setError('');
    setListening(true);
    r.start();
  }

  function ask(event) {
    event.preventDefault();
    send(question);
  }

  async function send(text) {
    const q = text.trim();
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
          {SpeechRecognition && (
            <button type="button" className="mic" onClick={listen} aria-pressed={listening}
              aria-label={listening ? 'Stop listening' : 'Ask by voice'}>
              {listening ? 'Stop' : 'Speak'}
            </button>
          )}
        </div>
      </form>
      <p className="hint">About the balls bowled so far: score, top scorer, a player, extras, the chase…</p>
      {listening && <p role="status">Listening… ask your question.</p>}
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
