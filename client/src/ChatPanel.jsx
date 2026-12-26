// Match chat: the last 50 messages, then new ones as they arrive over the WebSocket.
// Messages sent while we were disconnected are not replayed, so after every (re)connect
// we load the last 50 again and merge them by id.
import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const MAX_LENGTH = 300;

export default function ChatPanel({ matchId, user, onLogin, live, connection }) {
  const [messages, setMessages] = useState([]); // oldest first, no duplicates
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef(null);

  // Load (again) after every connect: the first one and each reconnect.
  useEffect(() => {
    if (connection === 0) return;
    api(`/api/matches/${matchId}/chat`)
      .then((data) => {
        setMessages((old) => merge(old, data.messages));
        setLoadError('');
      })
      .catch(() => setLoadError("Couldn't load the chat. It will try again when the connection is back."))
      .finally(() => setLoading(false));
  }, [matchId, connection]);

  // New messages from the WebSocket.
  useEffect(() => {
    if (live.length) setMessages((old) => merge(old, live));
  }, [live]);

  // Keep the newest message in view.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages]);

  async function send(event) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    setSendError('');
    try {
      const { message } = await api(`/api/matches/${matchId}/chat`, { method: 'POST', body: { text: trimmed } });
      setMessages((old) => merge(old, [message]));
      setText('');
    } catch (err) {
      setSendError(err.message); // 429: too fast, 422: blocked, others: the server's message
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="chat-title">
      <h2 id="chat-title">Chat</h2>
      {loading && connection > 0 && <p role="status">Loading chat…</p>}
      {loadError && <p role="alert" className="error">{loadError}</p>}
      {!loading && messages.length === 0 && !loadError && <p>No messages yet. Say hello!</p>}
      {messages.length > 0 && (
        // tabIndex 0: keyboard users can focus the list and scroll it with the arrow keys.
        <ol className="chat-list" ref={listRef} tabIndex={0} aria-label="Chat messages">
          {messages.map((m) => (
            <li key={m.id}>
              <span className="chat-name">{m.name}</span> {m.text}
            </li>
          ))}
        </ol>
      )}

      {user ? (
        <form onSubmit={send} className="chat-form">
          <label htmlFor="chat-text" className="visually-hidden">Message</label>
          <div className="row">
            <input
              id="chat-text"
              value={text}
              maxLength={MAX_LENGTH}
              onChange={(e) => setText(e.target.value)}
              placeholder="Say something about the match"
              aria-describedby="chat-count"
              autoComplete="off"
            />
            <button type="submit" disabled={sending || !text.trim()}>Send</button>
          </div>
          <p id="chat-count" className="hint">{text.length}/{MAX_LENGTH}</p>
          {sendError && <p role="alert" className="error">{sendError}</p>}
        </form>
      ) : (
        <p>
          <button type="button" className="link" onClick={onLogin}>Log in</button> to chat.
        </p>
      )}
    </section>
  );
}

// Adds new messages to old ones, without duplicates, ordered by id, keeping the newest 100.
function merge(old, incoming) {
  const byId = new Map(old.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-100);
}
