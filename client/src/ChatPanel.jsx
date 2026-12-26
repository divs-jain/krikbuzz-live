// Match chat: the last 50 messages, then new ones as they arrive over the WebSocket.
// Messages sent while we were disconnected are not replayed, so after every (re)connect
// we load the last 50 again and merge them by id.
// It only scrolls to the newest message when you are already at the bottom; if you are
// reading older messages, a "New messages" button appears instead.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { initials } from './names.js';
import { SendIcon, ChatsIcon } from './icons.jsx';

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
    <section className="section chat-card" aria-labelledby="chat-title">
      <div className="section-head">
        <h2 id="chat-title">Fan chat</h2>
        {status === 'ready' && messages.length > 0 && <span className="hint">{messages.length} recent</span>}
      </div>
      {status === 'loading' ? (
        <div className="chat-box" aria-busy="true" aria-label="Loading chat">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton-row"><span className="skeleton circle" /><span className={`skeleton ${i === 1 ? 'w-40' : 'w-60'} tall`} /></div>
          ))}
        </div>
      ) : status === 'error' ? (
        <div className="chat-box">
          <div className="alert" role="alert">
            Couldn't load the chat.
            <button type="button" className="btn btn-secondary btn-small" onClick={load}>Try again</button>
          </div>
        </div>
      ) : (
        <div className="chat-box">
          {/* No aria-live here: screen readers would read every message out. */}
          <ol className="chat-list scroller" ref={listRef} onScroll={onScroll} tabIndex={0} aria-label="Chat messages, oldest first">
            {messages.length === 0 && (
              <li className="empty chat-empty">
                <span className="empty-icon"><ChatsIcon /></span>
                <strong>No messages yet</strong>Be the first to say something about the match.
              </li>
            )}
            {messages.map((m) => {
              const mine = mineIds.has(m.id);
              return (
                <li key={m.id} className={`message${mine ? ' mine' : ''}`}>
                  {!mine && <span className="avatar" aria-hidden="true">{initials(m.name)}</span>}
                  <div className="bubble">
                    <span className="bubble-name" title={m.name}>{mine ? 'You' : m.name}</span>
                    {m.text}
                  </div>
                </li>
              );
            })}
          </ol>
          {unseen && <button type="button" className="new-messages" onClick={jumpToNewest}>New messages ↓</button>}
        </div>
      )}

      {user ? (
        <form onSubmit={send} className="chat-form">
          <div className="pill-input">
            <label htmlFor="chat-text" className="visually-hidden">Message</label>
            <input
              id="chat-text"
              value={text}
              maxLength={MAX_LENGTH}
              onChange={(e) => setText(e.target.value)}
              placeholder="Say something about the match"
              aria-describedby="chat-count"
              autoComplete="off"
            />
            <button type="submit" className="icon-btn send" disabled={sending || !text.trim()} aria-label="Send message">
              <SendIcon />
            </button>
          </div>
          <p id="chat-count" className={`counter${left <= 30 ? ' near' : ''}`}>{left} characters left</p>
          {sendError && <p role="alert" className="alert">{sendError}</p>}
        </form>
      ) : (
        <div className="chat-login">
          <p>Log in to join the chat.</p>
          <button type="button" className="btn btn-primary btn-small" onClick={onLogin}>Log in</button>
        </div>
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
