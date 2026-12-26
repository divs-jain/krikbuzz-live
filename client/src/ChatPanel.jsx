// Match chat: the last 50 messages, then new ones as they arrive over the WebSocket.
// Messages sent while we were disconnected are not replayed, so after every (re)connect
// we load the last 50 again and merge them by id.
// It only scrolls to the newest message when you are already at the bottom; if you are
// reading older messages, a "New messages" button appears instead.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';

const MAX_LENGTH = 300;
const MINE_KEY = 'krikbuzz_my_chat_ids'; // ids of messages sent from this browser, to show them on the right

function loadMineIds() {
  try {
    return new Set(JSON.parse(localStorage.getItem(MINE_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

function friendly(err) {
  if (err.status === 429) return "You're sending messages too fast. Wait a few seconds and try again.";
  if (err.status === 422) return 'That message was blocked. Please keep the chat friendly.';
  if (err.status === 401) return 'Please log in again to chat.';
  return err.message;
}

export default function ChatPanel({ matchId, user, onLogin, live, connection, visible }) {
  const [messages, setMessages] = useState([]); // oldest first, no duplicates
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState('');
  const [sending, setSending] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [mineIds, setMineIds] = useState(loadMineIds);
  const listRef = useRef(null);
  const atBottom = useRef(true);

  const load = useCallback(() => {
    api(`/api/matches/${matchId}/chat`)
      .then((data) => {
        setMessages((old) => merge(old, data.messages));
        setStatus('ready');
      })
      .catch(() => setStatus((s) => (s === 'ready' ? s : 'error')));
  }, [matchId]);

  // Load when the page opens, and again after every (re)connect.
  useEffect(load, [connection, load]);

  // New messages from the WebSocket.
  useEffect(() => {
    if (live.length) setMessages((old) => merge(old, live));
  }, [live]);

  // Keep the newest message in view, but only if the reader is already at the bottom.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (atBottom.current) list.scrollTop = list.scrollHeight;
    else setUnseen(true);
  }, [messages]);

  // A hidden list has no height, so it could not scroll then: scroll when it is shown.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (visible && list && atBottom.current) list.scrollTop = list.scrollHeight;
  }, [visible, status]);

  function onScroll() {
    const list = listRef.current;
    atBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    if (atBottom.current) setUnseen(false);
  }

  function jumpToNewest() {
    const list = listRef.current;
    list.scrollTop = list.scrollHeight;
    atBottom.current = true;
    setUnseen(false);
  }

  async function send(event) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    setSending(true);
    setSendError('');
    try {
      const { message } = await api(`/api/matches/${matchId}/chat`, { method: 'POST', body: { text: trimmed } });
      const ids = new Set(mineIds).add(message.id);
      setMineIds(ids);
      localStorage.setItem(MINE_KEY, JSON.stringify([...ids].slice(-200)));
      atBottom.current = true; // my own message: always show it
      setMessages((old) => merge(old, [message]));
      setText('');
    } catch (err) {
      setSendError(friendly(err));
    } finally {
      setSending(false);
    }
  }

  const left = MAX_LENGTH - text.length;

  return (
    <section className="section" aria-labelledby="chat-title">
      <h2 id="chat-title">Fan chat</h2>
      {status === 'loading' ? (
        <div aria-busy="true" aria-label="Loading chat">
          {[0, 1, 2].map((i) => <span key={i} className={`skeleton ${i === 1 ? 'w-60' : 'w-80'}`} />)}
        </div>
      ) : status === 'error' ? (
        <div className="alert" role="alert">
          Couldn't load the chat.
          <button type="button" className="btn btn-secondary" onClick={load}>Try again</button>
        </div>
      ) : (
        <div className="chat-box">
          {/* No aria-live here: screen readers would read every message out. */}
          <ol className="chat-list" ref={listRef} onScroll={onScroll} tabIndex={0} aria-label="Chat messages">
            {messages.length === 0 && <li className="empty"><strong>No messages yet</strong>Be the first to say something.</li>}
            {messages.map((m) => {
              const mine = mineIds.has(m.id);
              return (
                <li key={m.id} className={`bubble${mine ? ' mine' : ''}`}>
                  <span className="bubble-name">{mine ? 'You' : m.name}</span>
                  {m.text}
                </li>
              );
            })}
          </ol>
          {unseen && <button type="button" className="new-messages" onClick={jumpToNewest}>New messages ↓</button>}
        </div>
      )}

      {user ? (
        <form onSubmit={send} className="chat-form">
          <label htmlFor="chat-text" className="visually-hidden">Message</label>
          <div className="row">
            <input
              id="chat-text"
              className="input"
              value={text}
              maxLength={MAX_LENGTH}
              onChange={(e) => setText(e.target.value)}
              placeholder="Say something about the match"
              aria-describedby="chat-count"
              autoComplete="off"
            />
            <button type="submit" className="btn btn-primary" disabled={sending || !text.trim()}>Send</button>
          </div>
          <p id="chat-count" className={`counter${left <= 30 ? ' near' : ''}`}>{left} characters left</p>
          {sendError && <p role="alert" className="alert">{sendError}</p>}
        </form>
      ) : (
        <p>
          <button type="button" className="btn-link" onClick={onLogin}>Log in</button> to join the chat.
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
