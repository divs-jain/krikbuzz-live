// Live scoreboard. Until step 4 (WebSocket) it asks the server every 3 seconds,
// and stops asking while the browser tab is hidden, to save bandwidth.
import { useEffect, useState } from 'react';
import { api } from './api.js';

const REFRESH_MS = 3000;

export default function Scoreboard({ matchId = 'demo' }) {
  const [view, setView] = useState(null); // the last good scoreboard
  const [error, setError] = useState('');

  useEffect(() => {
    let timer = null;
    let stopped = false;

    async function load() {
      try {
        const data = await api(`/api/matches/${matchId}`);
        if (stopped) return;
        setView(data);
        setError('');
      } catch {
        if (!stopped) setError("Can't reach the match. Retrying…");
      }
      if (!stopped && document.visibilityState === 'visible') {
        timer = setTimeout(load, REFRESH_MS);
      }
    }

    // When the tab becomes visible again, refresh at once and restart the 3-second loop.
    function handleVisibility() {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') load();
    }

    load();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      // React runs this when the page is closed or replaced: stop the timer.
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [matchId]);

  if (!view) {
    return error ? <p role="alert" className="error">{error}</p> : <p role="status">Loading match…</p>;
  }

  const { match, live, recentBalls, previousResult } = view;

  return (
    <section aria-labelledby="match-title">
      <h1 id="match-title">{match.teams[0]} v {match.teams[1]}</h1>
      {error && <p role="alert" className="error">{error}</p>}

      {!live ? (
        <p>The match is about to start.</p>
      ) : (
        <>
          <div className="score-card">
            <p className="batting-team">
              {live.battingTeam} · Innings {live.innings}
            </p>
            {/* Only this line is announced by screen readers when it changes. */}
            <p className="score" aria-live="polite">
              {live.score.runs}/{live.score.wickets}{' '}
              <span className="overs">({live.score.overs} ov)</span>
            </p>
            <p className="rates">
              Run rate {live.score.runRate.toFixed(2)}
              {live.requiredRunRate !== null && ` · Required ${live.requiredRunRate.toFixed(2)}`}
            </p>
            {live.target !== null && !live.result && (
              <p className="target">
                Target {live.target} · Need {live.runsNeeded} from {live.ballsLeft} balls
              </p>
            )}
            {live.firstInnings && (
              <p className="first-innings">
                {live.firstInnings.battingTeam}: {live.firstInnings.runs}/{live.firstInnings.wickets} (
                {live.firstInnings.overs} ov)
              </p>
            )}
            {live.result && <p className="result">{live.result}</p>}
            {live.freeHitNext && <p className="free-hit">Free hit next ball</p>}
          </div>

          <dl className="players">
            <div><dt>On strike</dt><dd>{live.striker ?? '—'}</dd></div>
            <div><dt>Non-striker</dt><dd>{live.nonStriker ?? '—'}</dd></div>
            <div><dt>Bowler</dt><dd>{live.bowler}</dd></div>
          </dl>

          <h2>This over</h2>
          <ul className="chips" aria-label="Balls in this over">
            {live.thisOver.map((chip, i) => (
              <li key={i} className={`chip chip-${chipKind(chip)}`}>{chip}</li>
            ))}
          </ul>

          <h2>Recent balls</h2>
          <ol className="recent" reversed>
            {[...recentBalls].reverse().map((ball) => (
              <li key={ball.seq}>
                <span className="ball-over">{ball.over - 1}.{ball.ballInOver}</span>{' '}
                {describe(ball)}
              </li>
            ))}
          </ol>
        </>
      )}

      {previousResult && <p className="previous">Last match: {previousResult}</p>}
    </section>
  );
}

function chipKind(chip) {
  if (chip === 'W') return 'wicket';
  if (chip === '4' || chip === '6') return 'boundary';
  if (/[a-zA-Z]/.test(chip)) return 'extra';
  return 'run';
}

// One line of plain text per ball (step 7 adds AI commentary).
function describe(ball) {
  const who = `${ball.bowler} to ${ball.striker}`;
  if (ball.isWicket) return `${who}, OUT (${ball.wicketKind})!`;
  if (ball.extraType === 'wide') return `${who}, wide`;
  if (ball.extraType === 'no_ball') return `${who}, no-ball${ball.runsBat ? `, ${ball.runsBat} off the bat` : ''}`;
  if (ball.extraType === 'bye') return `${who}, ${ball.extraRuns} bye${ball.extraRuns > 1 ? 's' : ''}`;
  if (ball.runsBat === 0) return `${who}, no run`;
  if (ball.runsBat === 4) return `${who}, FOUR`;
  if (ball.runsBat === 6) return `${who}, SIX`;
  return `${who}, ${ball.runsBat} run${ball.runsBat > 1 ? 's' : ''}`;
}
