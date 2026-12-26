// Predict the runs of the next over: three big buttons, then the locked state and the result.
import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import { CheckIcon } from './icons.jsx';
import { BUCKETS, nextPredictableOver, endsOver, overStatus } from '../../shared/predictions.js';

const LABELS = { '0-5': '0–5', '6-10': '6–10', '11+': '11+' };
const RETRIES = 3; // after an over ends, ask again this many times if it is not scored yet

function samePosition(a, b) {
  return a.runNo === b.runNo && a.innings === b.innings && a.over === b.over;
}

export default function PredictionPanel({ matchId, view, user, onLogin, onStanding }) {
  const [mine, setMine] = useState([]); // my latest predictions, newest over first
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const overs = view.match.oversPerInnings;
  const lastBall = view.loopBalls.at(-1) ?? null;
  const target = nextPredictableOver(lastBall, overs);

  const loadMine = useCallback(async () => {
    const data = await api(`/api/matches/${matchId}/predictions/mine`);
    setMine(data.predictions);
    onStanding(data.me);
    return data.predictions;
  }, [matchId, onStanding]);

  useEffect(() => {
    if (user) loadMine().then(() => setLoadFailed(false)).catch(() => setLoadFailed(true));
    else setMine([]);
  }, [user, loadMine]);

  // When an over ends and one of my predictions is waiting for its result, ask for it 1 s later.
  // If it still shows "open", try again a few times, then stop.
  const lastSeq = lastBall?.seq;
  useEffect(() => {
    if (!user || !lastBall || !endsOver(lastBall, overs * 6)) return undefined;
    const waiting = (list) =>
      list.some((p) => p.status === 'open' && overStatus(view.loopBalls, p, overs) !== 'future');
    if (!waiting(mine)) return undefined;
    let tries = 0;
    let timer = null;
    const attempt = async () => {
      tries += 1;
      const list = await loadMine().catch(() => null);
      if ((!list || waiting(list)) && tries <= RETRIES) timer = setTimeout(attempt, 1500);
    };
    timer = setTimeout(attempt, 1000);
    return () => clearTimeout(timer);
    // Run once per new ball (lastSeq), with the latest data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSeq, user]);

  async function place(bucket) {
    setSending(true);
    setError('');
    try {
      const data = await api(`/api/matches/${matchId}/predictions`, {
        method: 'POST',
        body: { innings: target.innings, over: target.over, bucket },
      });
      setMine((list) => [data.prediction, ...list]);
    } catch (err) {
      setError(err.message);
      if (err.status === 409) loadMine().catch(() => {});
    } finally {
      setSending(false);
    }
  }

  if (!user) {
    return (
      <section className="section predict-card" aria-labelledby="predict-title">
        <div className="section-head"><h2 id="predict-title">Predict the next over</h2></div>
        <p className="predict-intro">Guess how many runs the next over will make. <strong>10 points</strong> if you're right, <strong>3</strong> if you're one bucket away.</p>
        <button type="button" className="btn btn-primary" onClick={onLogin}>Log in to predict</button>
      </section>
    );
  }

  const myPick = mine.find((p) => samePosition(p, target));
  // A prediction whose over is being bowled now: locked, waiting for its result.
  const locked = mine.find(
    (p) => p.status === 'open' && !samePosition(p, target) &&
      view.loopBalls.some((b) => samePosition(b, p)) && overStatus(view.loopBalls, p, overs) === 'future'
  );
  const latestResult = mine.find((p) => p.status !== 'open');
  const left = ballsBeforeLock(lastBall, view.loopBalls, overs);

  return (
    <section className="section predict-card" aria-labelledby="predict-title">
      <div className="section-head">
        <h2 id="predict-title">Over {target.over} · Innings {target.innings}</h2>
        <span className="hint">{myPick ? 'Your pick is in' : 'How many runs?'}</span>
      </div>
      <div className="lock-timer">
        <span className="lock-dots" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((i) => <span key={i} className={i < 6 - left ? 'used' : ''} />)}
        </span>
        <span>{left === 0 ? 'Locks at the next ball' : `About ${left} ${left === 1 ? 'ball' : 'balls'} left before it locks`}</span>
      </div>
      <div className="buckets" role="group" aria-label={`Runs in over ${target.over}`}>
        {BUCKETS.map((bucket) => {
          const picked = myPick?.bucket === bucket;
          return (
            <button
              key={bucket}
              type="button"
              className="bucket"
              aria-pressed={picked}
              disabled={Boolean(myPick) || sending}
              onClick={() => place(bucket)}
            >
              {picked && <span className="bucket-check"><CheckIcon size={16} strokeWidth={2.5} /></span>}
              <span className="bucket-runs">{LABELS[bucket]}</span>
              <span className="bucket-unit">runs</span>
            </button>
          );
        })}
      </div>

      {/* Only my own pick and result are announced, not every ball. */}
      <div className="outcome" aria-live="polite">
        {myPick && <p className="hint">You picked <strong>{LABELS[myPick.bucket]}</strong>. It locks when over {myPick.over} starts.</p>}
        {locked && (
          <p className="notice">Over {locked.over} is being bowled: your pick <strong>{LABELS[locked.bucket]}</strong> is locked.</p>
        )}
        {latestResult && (
          <p className="notice">
            {latestResult.status === 'void'
              ? `Over ${latestResult.over} of innings ${latestResult.innings} was not bowled: void, 0 points.`
              : <>Over {latestResult.over} made {latestResult.overRuns} runs. You picked {LABELS[latestResult.bucket]}:{' '}
                  <span className="points">+{latestResult.points} points</span></>}
          </p>
        )}
        {!myPick && !locked && !latestResult && <p className="hint">All runs count, extras included.</p>}
      </div>
      {loadFailed && (
        <div className="alert" role="alert">
          Couldn't load your predictions.
          <button type="button" className="btn btn-secondary btn-small"
            onClick={() => loadMine().then(() => setLoadFailed(false)).catch(() => {})}>Try again</button>
        </div>
      )}
      {error && <p role="alert" className="alert">{error}</p>}
    </section>
  );
}

// Legal balls left in the current over, after which the next over (the one to predict) starts.
// 0: the next ball starts it. Wides and no-balls add balls, so it is "about".
function ballsBeforeLock(lastBall, loopBalls, overs) {
  if (!lastBall || endsOver(lastBall, overs * 6)) return 0;
  const legal = loopBalls.filter((b) => b.innings === lastBall.innings && b.over === lastBall.over &&
    b.extraType !== 'wide' && b.extraType !== 'no_ball').length;
  return Math.max(6 - legal, 0);
}
