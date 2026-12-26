// Prediction rules: pure functions, used by the server and the web page. No database code.
//
// A fan predicts how many runs the next over will make: '0-5', '6-10' or '11+'.
// Runs of an over = all runs, extras included (wides, no-balls, byes).
// 10 points for the right bucket, 3 for a neighbouring one, 0 otherwise.

export const BUCKETS = ['0-5', '6-10', '11+'];

export function bucketFor(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

//   pointsFor('6-10', 9)  -> 10   (right bucket)
//   pointsFor('11+', 9)   -> 3    (neighbouring bucket)
//   pointsFor('0-5', 12)  -> 0    (two buckets away)
export function pointsFor(predicted, runs) {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(runs)));
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

// All runs of the balls of one over, extras included.
export function overRuns(balls) {
  return balls.reduce((sum, b) => sum + b.runsBat + b.extraRuns, 0);
}

// Does this (public) ball end its innings? 30 legal balls, 10 wickets, or the target reached.
export function endsInnings(ball, maxLegalBalls) {
  return (
    ball.score.legalBalls >= maxLegalBalls ||
    ball.score.wickets >= 10 ||
    (ball.target !== null && ball.score.runs >= ball.target)
  );
}

// Does this ball end its over? The 6th legal ball, or a ball that ends the innings (short over).
export function endsOver(ball, maxLegalBalls) {
  const legal = ball.extraType !== 'wide' && ball.extraType !== 'no_ball';
  return (legal && ball.ballInOver === 6) || endsInnings(ball, maxLegalBalls);
}

// Is position a before position b? Positions: { runNo, innings, over }.
function before(a, b) {
  if (a.runNo !== b.runNo) return a.runNo < b.runNo;
  if (a.innings !== b.innings) return a.innings < b.innings;
  return a.over < b.over;
}

// Which loop (runNo) does a prediction for { innings, over } belong to? Decided by the server
// from the last bowled ball only (never the plan), so nothing about the future leaks.
// Returns { runNo } or { error } (an over that started, or that will not be bowled).
export function allowedTarget(lastBall, innings, over, oversPerInnings) {
  if (!lastBall) return { runNo: 1 }; // nothing bowled yet: any over of loop 1
  const maxLegalBalls = oversPerInnings * 6;
  const current = { runNo: lastBall.runNo, innings: lastBall.innings, over: lastBall.over };
  const wanted = { runNo: lastBall.runNo, innings, over };
  const inningsEnded = endsInnings(lastBall, maxLegalBalls);

  if (before(current, wanted)) {
    // A later over of this loop. If its innings already ended early, it will never be bowled.
    if (inningsEnded && innings === lastBall.innings) return { error: 'This over will not be bowled' };
    return { runNo: lastBall.runNo };
  }
  // The first over of the next loop, from the last over of innings 2 (or once innings 2 ended).
  const lastOverOfLoop = lastBall.innings === 2 && (lastBall.over === oversPerInnings || inningsEnded);
  if (lastOverOfLoop && innings === 1 && over === 1) return { runNo: lastBall.runNo + 1 };
  return { error: 'This over has already started' };
}

// The over the web page offers: the one after the over of the last ball.
// Returns { runNo, innings, over }.
export function nextPredictableOver(lastBall, oversPerInnings) {
  if (!lastBall) return { runNo: 1, innings: 1, over: 1 };
  const nextInnings = () =>
    lastBall.innings === 1
      ? { runNo: lastBall.runNo, innings: 2, over: 1 }
      : { runNo: lastBall.runNo + 1, innings: 1, over: 1 };
  if (endsInnings(lastBall, oversPerInnings * 6)) return nextInnings();
  if (lastBall.over < oversPerInnings) {
    return { runNo: lastBall.runNo, innings: lastBall.innings, over: lastBall.over + 1 };
  }
  return nextInnings();
}

// What happened to a predicted over, judged from the stored balls (oldest first):
//   'finished' - it was bowled to its end (or its innings ended during it): score it
//   'void'     - it will never be bowled (its innings ended first), or its balls are gone
//   'future'   - not finished yet
export function overStatus(balls, position, oversPerInnings) {
  const maxLegalBalls = oversPerInnings * 6;
  const inOver = balls.filter(
    (b) => b.runNo === position.runNo && b.innings === position.innings && b.over === position.over
  );
  const last = balls.at(-1);
  if (inOver.length > 0) {
    const finished = endsOver(inOver.at(-1), maxLegalBalls) || (last && before(position, last));
    return finished ? 'finished' : 'future';
  }
  // No ball of this over. Void if play has moved past it, or its innings ended before it.
  if (!last) return 'future';
  const lastPosition = { runNo: last.runNo, innings: last.innings, over: last.over };
  if (before(position, lastPosition)) return 'void';
  const sameInnings = last.runNo === position.runNo && last.innings === position.innings;
  if (sameInnings && endsInnings(last, maxLegalBalls)) return 'void';
  return 'future';
}
