// The score header: always visible at the top of the match. Teams, score, overs, rates, the
// chase, both batters, the bowler, this over's balls and the Live badge.
import Chip from './Chip.jsx';

const BADGE = {
  live: { text: 'LIVE', cls: 'badge-live' },
  connecting: { text: 'Connecting…', cls: 'badge-wait' },
  reconnecting: { text: 'Reconnecting…', cls: 'badge-wait' },
  offline: { text: 'Offline', cls: 'badge-off' },
  error: { text: 'Offline', cls: 'badge-off' },
};

const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export default function ScoreHeader({ view, status, error, offlineSavedAt, onRetry }) {
  const badge = BADGE[status] ?? BADGE.connecting;

  if (!view) {
    return (
      <header className="score-header on-navy" aria-label="Score">
        <div className="score-inner">
          {error ? (
            <p className="header-alert" role="alert">
              {error}
              <button type="button" className="btn" onClick={onRetry}>Try again</button>
            </p>
          ) : (
            <div aria-busy="true" aria-label="Loading the score">
              <span className="skeleton w-60" />
              <span className="skeleton tall w-40" />
              <span className="skeleton w-80" />
            </div>
          )}
        </div>
      </header>
    );
  }

  const { match, live } = view;
  const batter = (name) => live.batters.find((b) => b.name === name);
  const bowler = live?.bowlers.find((b) => b.name === live.bowler);

  return (
    <header className="score-header on-navy" aria-label="Score">
      <div className="score-inner">
        <div className="score-main">
          <div className="score-top">
            <p className="teams" title={`${match.teams[0]} v ${match.teams[1]}`}>{match.teams[0]} v {match.teams[1]}</p>
            <span className={`badge ${badge.cls}`}>{badge.text}</span>
          </div>

          {!live ? (
            <p className="chase">The match is about to start.</p>
          ) : (
            <>
              <div className="score-line">
                <p className="batting" title={live.battingTeam}>{live.battingTeam} · Innings {live.innings}</p>
                <p className="score">
                  {live.score.runs}/{live.score.wickets}
                  <span className="visually-hidden"> runs for {live.score.wickets} wickets</span>
                </p>
                <p className="overs">{live.score.overs} ov</p>
              </div>
              <p className="rates">
                <span>Run rate <strong>{live.score.runRate.toFixed(2)}</strong></span>
                {live.requiredRunRate !== null && <span>Required <strong>{live.requiredRunRate.toFixed(2)}</strong></span>}
                {live.firstInnings && (
                  <span>{live.firstInnings.battingTeam} <strong>{live.firstInnings.runs}/{live.firstInnings.wickets}</strong></span>
                )}
              </p>
              {live.result ? (
                <p className="result">{live.result}</p>
              ) : live.target !== null ? (
                <p className="chase">
                  Target {live.target} · Need {live.runsNeeded} from {live.ballsLeft} {live.ballsLeft === 1 ? 'ball' : 'balls'}
                </p>
              ) : null}
              {live.freeHitNext && <p className="free-hit">Free hit next ball</p>}
            </>
          )}
          {offlineSavedAt && <p className="offline-note">Offline · last updated {time(offlineSavedAt)}</p>}
          {error && <p className="header-alert" role="alert">{error}</p>}
        </div>

        {live && (
          <div className="score-side">
            <div className="people">
              {[live.striker, live.nonStriker].map((name, i) => {
                const b = name && batter(name);
                return (
                  <p className="person" key={i}>
                    <span className="person-who">
                      <span className="person-name" title={name}>{name ?? '—'}</span>
                      {i === 0 && name && <span className="strike"><span aria-hidden="true">*</span><span className="visually-hidden">on strike</span></span>}
                    </span>
                    {b && <span className="person-stat">{b.runs} ({b.balls})</span>}
                  </p>
                );
              })}
              <p className="bowler-line">
                <span className="person-name" title={live.bowler}>Bowling: {live.bowler}</span>
                {bowler && <span className="person-stat">{bowler.wickets}-{bowler.runs} ({bowler.overs})</span>}
              </p>
            </div>
            <div className="over-strip">
              <span className="over-label">This over</span>
              <ul className="chips" aria-label="This over">
                {live.thisOver.length === 0 && <li className="over-label">—</li>}
                {live.thisOver.map((chip, i) => (
                  <li key={i}><Chip text={chip} fresh={i === live.thisOver.length - 1} /></li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
