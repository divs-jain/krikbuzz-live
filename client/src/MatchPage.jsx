// The match screen. The score header is always at the top. Below it:
// - phone and tablet: one panel at a time (Live, Predict, Chat, Ask), picked with the bottom bar
// - laptop (960 px and wider): the ball-by-ball feed on the left, Predict, Chat and Ask on the right
// Everything is fed by one live connection (useMatchFeed).
import { useEffect, useRef, useState } from 'react';
import { useMatchFeed } from './useMatchFeed.js';
import ScoreHeader from './ScoreHeader.jsx';
import LiveFeed from './LiveFeed.jsx';
import PredictionPanel from './PredictionPanel.jsx';
import Leaderboard from './Leaderboard.jsx';
import ChatPanel from './ChatPanel.jsx';
import AskPanel from './AskPanel.jsx';
import { LiveIcon, PredictIcon, ChatIcon, AskIcon } from './icons.jsx';

const TABS = [
  { id: 'live', label: 'Live', Icon: LiveIcon },
  { id: 'predict', label: 'Predict', Icon: PredictIcon },
  { id: 'chat', label: 'Chat', Icon: ChatIcon },
  { id: 'ask', label: 'Ask', Icon: AskIcon },
];

// true when the screen is at least 960 px wide; updates when the window is resized.
function useWide() {
  const query = '(min-width: 960px)';
  const [wide, setWide] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setWide(list.matches);
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, []);
  return wide;
}

export default function MatchPage({ matchId = 'demo', user, onLogin }) {
  const feed = useMatchFeed(matchId);
  const { view, status, error, leaderboard, commentary, summary, chat, connection, offlineSavedAt, retryNow } = feed;
  const [me, setMe] = useState(null); // my rank and points, from /predictions/mine
  const [tab, setTab] = useState('live');
  const wide = useWide();

  // On a laptop the feed is always shown, so the side shows Predict when "Live" is picked.
  const sideTab = wide && tab === 'live' ? 'predict' : tab;
  const shown = (id) => (id === 'live' ? wide || tab === 'live' : sideTab === id);

  // A dot on Chat when new messages arrive while the chat is not shown.
  const [unread, setUnread] = useState(false);
  const seenChat = useRef(0);
  useEffect(() => {
    if (shown('chat')) {
      seenChat.current = chat.length;
      setUnread(false);
    } else if (chat.length > seenChat.current) {
      setUnread(true);
    }
  }); // after every render: cheap, and it always sees the latest tab and messages

  function pick(id) {
    setTab(id);
    window.scrollTo({ top: 0 });
  }

  const tabButton = (t, className) => (
    <button
      key={t.id}
      type="button"
      className={className}
      aria-current={sideTab === t.id || (className === 'nav-item' && tab === t.id) ? 'page' : undefined}
      onClick={() => pick(t.id)}
    >
      {className === 'nav-item' ? (
        <span className="nav-pill"><t.Icon /><span>{t.label}</span></span>
      ) : (
        <span>{t.label}</span>
      )}
      {t.id === 'chat' && unread && <span className="unread-dot" aria-label="new messages" />}
    </button>
  );

  return (
    <div className="match">
      <ScoreHeader view={view} status={status} error={error} offlineSavedAt={offlineSavedAt} onRetry={retryNow} />

      <div className="live-column" hidden={!shown('live')}>
        <div className="panels">
          <div className="panel">
            <LiveFeed view={view} commentary={commentary} summary={summary} error={error} />
          </div>
        </div>
      </div>

      <div className="side-column" hidden={!wide && tab === 'live'}>
        <nav className="side-tabs" aria-label="Match sections">
          {TABS.slice(1).map((t) => tabButton(t, 'side-tab'))}
        </nav>
        <div className="panels">
          <div className="panel" hidden={!shown('predict')}>
            {view ? (
              <PredictionPanel matchId={matchId} view={view} user={user} onLogin={onLogin} onStanding={setMe} />
            ) : (
              error ? (
                <section className="section predict-card" aria-labelledby="predict-title">
                  <div className="section-head"><h2 id="predict-title">Predict the next over</h2></div>
                  <p className="hint">Predictions open as soon as the match loads.</p>
                </section>
              ) : (
                <section className="section predict-card" aria-label="Loading predictions" aria-busy="true">
                  <span className="skeleton w-60" /><span className="skeleton tall" />
                </section>
              )
            )}
            <Leaderboard matchId={matchId} live={leaderboard} me={user ? me : null} user={user} />
          </div>
          <div className="panel" hidden={!shown('chat')}>
            <ChatPanel matchId={matchId} user={user} onLogin={onLogin} live={chat} connection={connection} visible={shown('chat')} />
          </div>
          <div className="panel" hidden={!shown('ask')}>
            <AskPanel matchId={matchId} />
          </div>
        </div>
      </div>

      <nav className="bottom-nav" aria-label="Match sections">
        {TABS.map((t) => tabButton(t, 'nav-item'))}
      </nav>
    </div>
  );
}
