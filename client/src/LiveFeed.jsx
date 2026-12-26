// Ball by ball: each ball's chip, what happened, and its commentary. Newest first.
import Chip from './Chip.jsx';
import { ballChipText, describe, overText } from './balls.js';

export default function LiveFeed({ view, commentary, summary, error }) {
  if (!view) {
    return (
      <section className="section" aria-labelledby="feed-title">
        <h2 id="feed-title">Ball by ball</h2>
        {error ? (
          <p className="empty"><strong>No balls to show yet</strong>They appear as soon as the match loads.</p>
        ) : (
          <div aria-busy="true" aria-label="Loading balls">
            {[0, 1, 2, 3].map((i) => <span key={i} className={`skeleton ${i % 2 ? 'w-60' : 'w-80'}`} />)}
          </div>
        )}
      </section>
    );
  }

  const balls = [...view.recentBalls].reverse();
  return (
    <>
      {summary && <SummaryCard summary={summary} />}
      <section className="section" aria-labelledby="feed-title">
        <h2 id="feed-title">Ball by ball</h2>
        {balls.length === 0 ? (
          <p className="empty"><strong>No balls yet</strong>The first ball is about to be bowled.</p>
        ) : (
          <ol className="feed">
            {balls.map((ball, i) => {
              const chip = ballChipText(ball);
              const tag = ball.isWicket ? 'wicket' : ball.runsBat === 6 ? 'six' : ball.runsBat === 4 ? 'four' : null;
              const line = commentary[ball.seq];
              return (
                <li key={ball.seq} className={`feed-item${i === 0 ? ' fresh' : ''}${tag === 'wicket' ? ' out' : tag ? ' big' : ''}`}>
                  <span className="feed-over">{overText(ball)}</span>
                  <Chip text={chip} />
                  <div className="feed-text">
                    <p className="feed-what">
                      {tag && <span className={`tag tag-${tag}`}>{tag.toUpperCase()}</span>}
                      {describe(ball)}
                    </p>
                    {line && <p className="feed-line">{line.text}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {view.previousResult && <p className="previous">Last match: {view.previousResult}</p>}
      </section>
    </>
  );
}

function SummaryCard({ summary }) {
  return (
    <section className="section summary" aria-labelledby="summary-title">
      <p className="kicker">Innings {summary.innings} summary</p>
      <h2 id="summary-title">{summary.battingTeam}</h2>
      <p>{summary.text}</p>
      <ol>
        {summary.highlights.map((h, i) => <li key={i}>{h}</li>)}
      </ol>
    </section>
  );
}
