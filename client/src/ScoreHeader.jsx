// The score header. The score is the largest thing on the page. It shows the teams, score,
// overs, run rates, the chase as a progress bar, both batters, the bowler, this over's balls
// and the Live badge.
// Once the header has scrolled out of view, a 64 px bar with just the score stays
// at the top (it is a separate bar, so the page never jumps while you scroll).
import { useEffect, useRef, useState } from 'react';
import Chip from './Chip.jsx';

const BADGE = {
  live: { text: 'Live', cls: 'badge-live' },
  connecting: { text: 'Connecting…', cls: 'badge-wait' },
  reconnecting: { text: 'Reconnecting…', cls: 'badge-wait' },
  offline: { text: 'Offline', cls: 'badge-off' },
  error: { text: 'Offline', cls: 'badge-off' },
};

const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// true once the element has scrolled out of view at the top.
function useScrolledPast(ref) {
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (!ref.current) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      setPast(!entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref]);
  return past;
}

export default function ScoreHeader({ view, status, error, offlineSavedAt, onRetry }) {
  const badge = BADGE[status] ?? BADGE.connecting;
  const ref = useRef(null);
  const scrolledPast = useScrolledPast(ref);

  if (!view) {
    return (
      <header className={`score-header${error ? '' : ' is-loading'}`} aria-label="Score" ref={ref}>
        <div className="score-inner">
          {error ? (
            <div className="alert" role="alert">
              {error}
              <button type="button" className="btn btn-secondary btn-small" onClick={onRetry}>Try again</button>
            </div>
          ) : (
            // The same two blocks as the loaded header, each as tall as it will be (see
            // .is-loading in styles.css), so nothing below jumps when the score arrives.
            <>
              <div className="score-main" aria-busy="true" aria-label="Loading the score">
                <span className="skeleton w-60" />
                <span className="skeleton huge w-40" />
                <span className="skeleton w-80" />
              </div>
              <div className="score-side" aria-hidden="true">
                <span className="skeleton side-card" />
              </div>
            </>
          )}
        </div>
      </header>
    );
  }

  const { match, live } = view;
  const batter = (name) => live.batters.find((b) => b.name === name);
  const bowler = live?.bowlers.find((b) => b.name === live.bowler);
  const scoreText = live ? `${live.score.runs}/${live.score.wickets}` : '';

  return (
    <>
      <header className="score-header" aria-label="Score" ref={ref}>
        <div className="score-inner">
          <div className="score-main">
            <div className="score-top">
              {live ? (
                <p className="teams" title={`${live.battingTeam} v ${live.bowlingTeam}`}>
                  <strong>{live.battingTeam}</strong> <span className="vs">v {live.bowlingTeam}</span>
                </p>
              ) : (
                <p className="teams" title={`${match.teams[0]} v ${match.teams[1]}`}>
                  <strong>{match.teams[0]}</strong> <span className="vs">v {match.teams[1]}</span>
                </p>
              )}
              {live?.freeHitNext && <span className="free-hit">Free hit</span>}
              {live && <span className="innings">Innings {live.innings}</span>}
              <span className={`badge ${badge.cls}`}>
                {offlineSavedAt ? <>Offline · {time(offlineSavedAt)}<span className="visually-hidden"> (last updated)</span></> : badge.text}
              </span>
            </div>

            {!live ? (
              <p className="about-to-start">The match is about to start.</p>
            ) : (
              <>
                <div className="score-line">
                  {/* key: a new score is a new element, so it plays the short score animation */}
                  <p className="score" key={scoreText}>
                    {scoreText}
                    <span className="visually-hidden"> runs for {live.score.wickets} wickets</span>
                  </p>
                  <p className="overs">{live.score.overs}<span> overs</span></p>
                  <dl className="stats">
                    <div><dt>Run rate</dt><dd>{live.score.runRate.toFixed(2)}</dd></div>
                    {live.requiredRunRate !== null && (
                      <div><dt>Required</dt><dd>{live.requiredRunRate.toFixed(2)}</dd></div>
                    )}
                    {live.firstInnings && (
                      <div>
                        <dt title={live.firstInnings.battingTeam}>{live.firstInnings.battingTeam}</dt>
                        <dd>{live.firstInnings.runs}/{live.firstInnings.wickets}</dd>
                      </div>
                    )}
                  </dl>
                </div>
                {live.result ? (
                  <p className="result">{live.result}</p>
                ) : live.target !== null ? (
                  <div className="chase">
                    <p className="chase-text">
                      <span><strong>{live.runsNeeded} needed</strong> from {live.ballsLeft} {live.ballsLeft === 1 ? 'ball' : 'balls'}</span>
                      <span className="chase-target">Target {live.target}</span>
                    </p>
                    <div className="progress" aria-hidden="true">
                      <span style={{ width: `${Math.min(100, (live.score.runs / live.target) * 100)}%` }} />
                    </div>
                  </div>
                ) : (
                  <p className="chase-text first-innings">First innings · setting a target</p>
                )}
              </>
            )}
            {error && (
              <div className="alert" role="alert">
                {error}
                <button type="button" className="btn btn-secondary btn-small" onClick={onRetry}>Try again</button>
              </div>
            )}
          </div>

          {live && (
            <div className="score-side">
              {[live.striker, live.nonStriker].map((name, i) => {
                const b = name && batter(name);
                return (
                  <p className="person" key={i}>
                    <span className="person-who">
                      <span className={`strike-dot${i === 0 && name ? ' on' : ''}`} aria-hidden="true" />
                      <span className="person-name" title={name}>{name ?? '—'}</span>
                      {i === 0 && name && <span className="visually-hidden">, on strike</span>}
                    </span>
                    {b && <span className="person-stat"><strong>{b.runs}</strong> ({b.balls})</span>}
                  </p>
                );
              })}
              <p className="person bowler-line">
                <span className="person-who">
                  <span className="person-role">Bowling</span>
                  <span className="person-name" title={live.bowler}>{live.bowler}</span>
                </span>
                {bowler && <span className="person-stat"><strong>{bowler.wickets}-{bowler.runs}</strong> ({bowler.overs})</span>}
              </p>
              <div className="over-strip">
                <span className="over-label">This over</span>
                <ul className="chips" aria-label="This over">
                  {live.thisOver.length === 0 && <li className="over-label">No balls yet</li>}
                  {live.thisOver.map((chip, i) => (
                    <li key={i}><Chip text={chip} fresh={i === live.thisOver.length - 1} /></li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* The small score bar. aria-hidden: it repeats the header, which stays readable. */}
      {live && (
        <div className={`score-compact${scrolledPast ? ' shown' : ''}`} aria-hidden="true">
          <span className="compact-team" title={live.battingTeam}>{live.battingTeam}</span>
          <span className="compact-score" key={scoreText}>{scoreText}</span>
          <span className="compact-overs">{live.score.overs} ov</span>
          {live.target !== null && !live.result && <span className="compact-need">{live.runsNeeded} off {live.ballsLeft}</span>}
          <span className={`badge ${badge.cls}`}>{badge.text}</span>
        </div>
      )}
    </>
  );
}
