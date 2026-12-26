// The match screen: scoreboard, prediction panel and leaderboard, all from one live feed.
import { useState } from 'react';
import { useMatchFeed } from './useMatchFeed.js';
import Scoreboard from './Scoreboard.jsx';
import PredictionPanel from './PredictionPanel.jsx';
import Leaderboard from './Leaderboard.jsx';

export default function MatchPage({ matchId = 'demo', user, onLogin }) {
  const { view, status, error, leaderboard } = useMatchFeed(matchId);
  const [me, setMe] = useState(null); // my rank and points, from /predictions/mine

  return (
    <>
      <Scoreboard view={view} status={status} error={error} />
      {view && (
        <PredictionPanel matchId={matchId} view={view} user={user} onLogin={onLogin} onStanding={setMe} />
      )}
      <Leaderboard top={leaderboard} me={user ? me : null} user={user} />
    </>
  );
}
