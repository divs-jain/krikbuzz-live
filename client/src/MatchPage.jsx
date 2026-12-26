// The match screen: scoreboard, commentary, Ask, predictions, leaderboard and chat, all fed
// by one live connection (useMatchFeed).
import { useState } from 'react';
import { useMatchFeed } from './useMatchFeed.js';
import Scoreboard from './Scoreboard.jsx';
import SummaryCard from './SummaryCard.jsx';
import AskPanel from './AskPanel.jsx';
import PredictionPanel from './PredictionPanel.jsx';
import Leaderboard from './Leaderboard.jsx';
import ChatPanel from './ChatPanel.jsx';

export default function MatchPage({ matchId = 'demo', user, onLogin }) {
  const { view, status, error, leaderboard, commentary, summary, chat, connection, offlineSavedAt } = useMatchFeed(matchId);
  const [me, setMe] = useState(null); // my rank and points, from /predictions/mine

  return (
    <div className="layout">
      <div className="column">
        <Scoreboard view={view} status={status} error={error} commentary={commentary} offlineSavedAt={offlineSavedAt} />
        <SummaryCard summary={summary} />
      </div>
      <div className="column">
        {view && (
          <PredictionPanel matchId={matchId} view={view} user={user} onLogin={onLogin} onStanding={setMe} />
        )}
        <AskPanel matchId={matchId} />
        <Leaderboard top={leaderboard} me={user ? me : null} user={user} />
        <ChatPanel matchId={matchId} user={user} onLogin={onLogin} live={chat} connection={connection} />
      </div>
    </div>
  );
}
