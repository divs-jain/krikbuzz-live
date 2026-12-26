// Live scoreboard. MatchPage gives it the data from useMatchFeed (WebSocket).

const STATUS_TEXT = {
  connecting: 'Connecting…',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  offline: 'Offline',
  error: 'Offline',
};

export default function Scoreboard({ view, status, error, commentary = {}, offlineSavedAt = null }) {
  if (!view) {
    return error ? <p role="alert" className="error">{error}</p> : <p role="status" className="loading">Loading match…</p>;
  }

  const { match, live, recentBalls, previousResult } = view;

  return (
    <section aria-labelledby="match-title">
      <h1 id="match-title">{match.teams[0]} v {match.teams[1]}</h1>
      {/* role="status": screen readers announce changes politely, without interrupting. */}
      <p role="status" className={`feed-status feed-${status}`}>
        {STATUS_TEXT[status]}
        {offlineSavedAt && ` · last updated ${new Date(offlineSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
      </p>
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

          <h2>Commentary</h2>
          <ol className="recent" reversed>
            {[...recentBalls].reverse().map((ball) => (
              <li key={ball.seq}>
                <span className="ball-over">{ball.over - 1}.{ball.ballInOver}</span>{' '}
                <span className="ball-what">{describe(ball)}</span>
                {/* Commentary arrives a moment after its ball, as a separate message. */}
                {commentary[ball.seq] && <span className="line">{commentary[ball.seq].text}</span>}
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

// The facts of one ball in plain text; its commentary line is shown under it.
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
