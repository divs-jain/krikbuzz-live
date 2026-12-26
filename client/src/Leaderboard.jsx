// Top 20 fans by prediction points (all loops of this match), plus my own rank.
export default function Leaderboard({ top, me, user }) {
  const isMe = (row) => user && me && row.name === user.name && row.rank === me.rank && row.points === me.points;
  const meInTop = top?.some(isMe);

  return (
    <section className="panel" aria-labelledby="board-title">
      <h2 id="board-title">Leaderboard</h2>
      {top === null ? (
        <p role="status">Loading leaderboard…</p>
      ) : top.length === 0 ? (
        <p>No points yet. Predict an over to get on the board.</p>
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
      {user && me && !meInTop && (
        <p className="my-rank">You: #{me.rank}, {me.points} points</p>
      )}
      {user && !me && <p className="my-rank">Your points appear after your first scored prediction.</p>}
    </section>
  );
}
