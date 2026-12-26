// Top 20 fans by prediction points (all loops of this match), with my row highlighted.
// Loads once, then the server pushes a new top 20 over the WebSocket when it changes.
// On a laptop the card fills the space below Predict and only the list scrolls.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { initials } from './names.js';
import { TrophyIcon } from './icons.jsx';

export default function Leaderboard({ matchId, live, me, user }) {
  const [loaded, setLoaded] = useState(null);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    setError(false);
    api(`/api/matches/${matchId}/leaderboard`)
      .then((data) => setLoaded(data.leaderboard))
      .catch(() => setError(true));
  }, [matchId]);
  useEffect(load, [load]);

  const top = live ?? loaded;
  const isMe = (row) => user && me && row.name === user.name && row.rank === me.rank && row.points === me.points;
  const meInTop = top?.some(isMe);

  let body;
  if (top === null && error) {
    body = (
      <div className="alert" role="alert">
        Couldn't load the leaderboard.
        <button type="button" className="btn btn-secondary btn-small" onClick={load}>Try again</button>
      </div>
    );
  } else if (top === null) {
    body = (
      <div aria-busy="true" aria-label="Loading the leaderboard">
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton-row"><span className="skeleton circle" /><span className="skeleton w-60" /></div>
        ))}
      </div>
    );
  } else {
    body = (
      <div className="board-scroll scroller" tabIndex={0} role="region" aria-label="Leaderboard, top 20">
        {top.length > 0 && (
          <ol className="board">
            {top.map((row, i) => {
              const tied = top[i - 1]?.rank === row.rank || top[i + 1]?.rank === row.rank;
              const mine = isMe(row);
              return (
                <li key={`${row.rank}-${row.name}-${i}`} className={`board-row${mine ? ' me' : ''}${row.rank === 1 ? ' first' : ''}`}>
                  <span className="board-rank"><span className="visually-hidden">Rank </span>{tied ? `=${row.rank}` : row.rank}</span>
                  <span className="avatar" aria-hidden="true">{initials(row.name)}</span>
                  <span className="board-name" title={row.name}>{row.name}{mine && <span className="you"> (you)</span>}</span>
                  <span className="board-points">{row.points}<span className="visually-hidden"> points</span></span>
                </li>
              );
            })}
          </ol>
        )}
        {top.length < 8 && (
          <div className="board-foot">
            <span className="board-foot-icon"><TrophyIcon /></span>
            <p>
              <strong>{top.length === 0 ? 'No points yet' : 'Room at the top'}</strong>
              Predict an over to join the board.
            </p>
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="section board-card" aria-labelledby="board-title">
      <div className="section-head">
        <h2 id="board-title">Leaderboard</h2>
        <span className="hint">Top 20</span>
      </div>
      {body}
      {user && me && !meInTop && <p className="notice">You: #{me.rank} with {me.points} points</p>}
    </section>
  );
}
