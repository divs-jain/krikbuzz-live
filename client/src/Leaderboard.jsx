// Top 20 fans by prediction points (all loops of this match), with my row highlighted.
// Loads once, then the server pushes a new top 20 over the WebSocket when it changes.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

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

  return (
    <section className="section" aria-labelledby="board-title">
      <h2 id="board-title">Leaderboard</h2>
      {top === null && error ? (
        <div className="alert" role="alert">
          Couldn't load the leaderboard.
          <button type="button" className="btn btn-secondary" onClick={load}>Try again</button>
        </div>
      ) : top === null ? (
        <div aria-busy="true" aria-label="Loading the leaderboard">
          {[0, 1, 2].map((i) => <span key={i} className="skeleton" />)}
        </div>
      ) : top.length === 0 ? (
        <p className="empty"><strong>No points yet</strong>Predict an over to get on the board.</p>
      ) : (
        <table className="board">
          <caption className="visually-hidden">Top 20 fans by prediction points</caption>
          <thead>
            <tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col">Points</th></tr>
          </thead>
          <tbody>
            {top.map((row, i) => {
              const tied = top[i - 1]?.rank === row.rank || top[i + 1]?.rank === row.rank;
              return (
                <tr key={`${row.rank}-${row.name}-${i}`} className={isMe(row) ? 'me' : undefined}>
                  <td>{tied ? `=${row.rank}` : row.rank}</td>
                  <td>{row.name}{isMe(row) && <span className="you"> (you)</span>}</td>
                  <td>{row.points}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {user && me && !meInTop && <p className="notice">You: #{me.rank} with {me.points} points</p>}
      {user && !me && top !== null && <p className="hint">Your points appear after your first scored prediction.</p>}
    </section>
  );
}
