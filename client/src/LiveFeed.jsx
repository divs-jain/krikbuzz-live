// Ball by ball for the current innings, newest first, as a timeline grouped by over.
// Each ball: its chip on the left, the commentary as the main text and the plain facts below.
// Fours, sixes and wickets get a tinted card.
//
// On a laptop only the list scrolls (inside the card). If you have scrolled down to read
// older balls, a new ball must not move what you are reading: we remember the ball at the
// top of your view and keep it in the same place, and show a "New ball" button instead.
import { useLayoutEffect, useRef, useState } from 'react';
import Chip from './Chip.jsx';
import { ballChipText, describe, overText } from './balls.js';
import { overRuns } from '../../shared/predictions.js';

// Balls of the current innings, newest over first: [{ over, runs, balls: newest first }]
function overGroups(loopBalls) {
  const last = loopBalls.at(-1);
  if (!last) return [];
  const groups = new Map();
  for (const ball of loopBalls) {
    if (ball.innings !== last.innings) continue;
    if (!groups.has(ball.over)) groups.set(ball.over, []);
    groups.get(ball.over).push(ball);
  }
  return [...groups.entries()]
    .map(([over, balls]) => ({ over, runs: overRuns(balls), balls: [...balls].reverse() }))
    .reverse();
}

export default function LiveFeed({ view, commentary, summary, error }) {
  const scroller = useRef(null);
  const anchor = useRef(null); // { seq, offset }: the ball at the top of the view while scrolled down
  const [scrolledDown, setScrolledDown] = useState(false);
  const [newBall, setNewBall] = useState(false);
  const newestSeq = view?.lastSeq;
  const shownSeq = useRef(newestSeq);

  function onScroll() {
    const el = scroller.current;
    const down = el.scrollTop > 24;
    setScrolledDown(down);
    if (!down) {
      setNewBall(false);
      anchor.current = null;
      return;
    }
    // Remember the first ball that is (partly) visible, and where it is.
    for (const item of el.querySelectorAll('[data-seq]')) {
      if (item.offsetTop + item.offsetHeight > el.scrollTop) {
        anchor.current = { seq: item.dataset.seq, offset: item.offsetTop - el.scrollTop };
        break;
      }
    }
  }

  // After every update: if scrolled down, put the remembered ball back where it was.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && scrolledDown && anchor.current) {
      const item = el.querySelector(`[data-seq="${anchor.current.seq}"]`);
      if (item) el.scrollTop = item.offsetTop - anchor.current.offset;
    }
    if (newestSeq !== shownSeq.current) {
      if (scrolledDown) setNewBall(true);
      shownSeq.current = newestSeq;
    }
  });

  function backToTop() {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.current.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    setNewBall(false);
  }

  if (!view) {
    return (
      <section className="section feed-card" aria-labelledby="feed-title">
        <div className="section-head"><h2 id="feed-title">Ball by ball</h2></div>
        {error ? (
          <p className="empty"><strong>No balls to show yet</strong>They appear as soon as the match loads.</p>
        ) : (
          <div aria-busy="true" aria-label="Loading balls" className="feed-loading">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="skeleton-row">
                <span className="skeleton circle" />
                <span className="skeleton-lines"><span className="skeleton w-80" /><span className="skeleton w-40" /></span>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  const groups = overGroups(view.loopBalls);
  const newest = view.loopBalls.at(-1);

  return (
    <section className="section feed-card" aria-labelledby="feed-title">
      <div className="section-head">
        <h2 id="feed-title">Ball by ball</h2>
        {view.previousResult && (
          <p className="previous" title={`Last match: ${view.previousResult}`}>Last match: {view.previousResult}</p>
        )}
      </div>
      {newBall && (
        <button type="button" className="jump-new" onClick={backToTop}>↑ New ball</button>
      )}
      <div className="feed-scroll scroller" ref={scroller} onScroll={onScroll}
        tabIndex={0} role="region" aria-label="Balls of this innings, newest first">
        {summary && <SummaryCard summary={summary} />}
        {groups.length === 0 ? (
          <p className="empty"><strong>No balls yet</strong>The first ball is about to be bowled.</p>
        ) : (
          <ol className="timeline">
            {groups.map((group) => [
              <li key={`over-${group.over}`} className="tl-divider">
                Over {group.over} · {group.runs} {group.runs === 1 ? 'run' : 'runs'}
              </li>,
              ...group.balls.map((ball) => {
                const tag = ball.isWicket ? 'wicket' : ball.runsBat === 6 ? 'six' : ball.runsBat === 4 ? 'four' : null;
                const line = commentary[ball.seq];
                const fresh = ball.seq === newest.seq && !scrolledDown;
                return (
                  <li key={ball.seq} data-seq={ball.seq} className={`tl-item${tag ? ` tl-${tag}` : ''}${fresh ? ' fresh' : ''}`}>
                    <div className="tl-mark"><Chip text={ballChipText(ball)} /></div>
                    <div className="tl-body">
                      {tag && <span className={`tag tag-${tag}`}>{tag.toUpperCase()}</span>}
                      <p className="tl-main">{line ? line.text : describe(ball)}</p>
                      <p className="tl-meta">
                        <span className="tl-over">{overText(ball)}</span>
                        <span className="visually-hidden"> overs. </span>
                        {line ? describe(ball) : null}
                      </p>
                    </div>
                  </li>
                );
              }),
            ])}
          </ol>
        )}
      </div>
    </section>
  );
}

function SummaryCard({ summary }) {
  return (
    <section className="summary" aria-labelledby="summary-title">
      <p className="kicker">Innings {summary.innings} summary</p>
      <h3 id="summary-title">{summary.battingTeam}</h3>
      <p className="summary-text">{summary.text}</p>
      <ol className="highlights">
        {summary.highlights.map((h, i) => <li key={i}>{h}</li>)}
      </ol>
    </section>
  );
}
