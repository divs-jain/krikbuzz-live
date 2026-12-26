// Cricket scoring as small pure functions: no database, no clock, no randomness.
// The ball generator and the scoreboard both use applyBall, so the rules live in one place.
//
// A "ball" here is one delivery:
//   { bowler, runsBat, extraType: null | 'wide' | 'no_ball' | 'bye', extraRuns, isWicket, wicketKind }

export const BALLS_PER_OVER = 6;

// Wides and no-balls are not legal balls: they don't count towards the over.
export function isLegal(ball) {
  return ball.extraType !== 'wide' && ball.extraType !== 'no_ball';
}

// 17 legal balls -> "2.5" (2 overs and 5 balls).
export function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

// Runs per over, rounded to 2 decimals. 20 runs from 17 legal balls -> 7.06.
export function runRate(runs, legalBalls) {
  if (legalBalls === 0) return 0;
  return Math.round(((runs * BALLS_PER_OVER) / legalBalls) * 100) / 100;
}

function newBatter(name) {
  return { name, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, howOut: null };
}

// The state at the start of an innings. target is null in innings 1.
export function newInningsState({ battingOrder, target = null, maxLegalBalls }) {
  return {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wides: 0, noBalls: 0, byes: 0 },
    striker: battingOrder[0],
    nonStriker: battingOrder[1],
    nextBatter: 2, // index in battingOrder of the next batter to come in
    battingOrder,
    freeHit: false, // is the NEXT ball a free hit?
    target,
    maxLegalBalls,
    batters: { [battingOrder[0]]: newBatter(battingOrder[0]), [battingOrder[1]]: newBatter(battingOrder[1]) },
    bowlers: {},
  };
}

function swapStrike(state) {
  [state.striker, state.nonStriker] = [state.nonStriker, state.striker];
}

// The reducer: (state before the ball, ball) -> state after the ball.
// It never changes the old state; it works on a copy.
export function applyBall(state, ball) {
  const s = structuredClone(state); // deep copy
  const legal = isLegal(ball);

  // 1. Team total and extras
  s.runs += ball.runsBat + ball.extraRuns;
  if (ball.extraType === 'wide') s.extras.wides += ball.extraRuns;
  if (ball.extraType === 'no_ball') s.extras.noBalls += ball.extraRuns;
  if (ball.extraType === 'bye') s.extras.byes += ball.extraRuns;

  // 2. Batter: a wide is not a ball faced (a no-ball is). Byes are not the batter's runs.
  const batter = s.batters[s.striker];
  if (ball.extraType !== 'wide') batter.balls += 1;
  batter.runs += ball.runsBat;
  if (ball.runsBat === 4) batter.fours += 1;
  if (ball.runsBat === 6) batter.sixes += 1;

  // 3. Bowler: wides and no-balls count against the bowler, byes don't.
  s.bowlers[ball.bowler] ??= { name: ball.bowler, legalBalls: 0, runs: 0, wickets: 0 };
  const bowler = s.bowlers[ball.bowler];
  bowler.runs += ball.runsBat + (ball.extraType === 'bye' ? 0 : ball.extraRuns);
  if (legal) bowler.legalBalls += 1;
  if (ball.isWicket) bowler.wickets += 1; // bowled, caught, lbw, stumped all go to the bowler

  // 4. Only legal balls move the over on
  if (legal) s.legalBalls += 1;

  // 5. Wicket: the new batter comes in on strike
  if (ball.isWicket) {
    s.wickets += 1;
    batter.out = true;
    batter.howOut = ball.wicketKind;
    if (s.nextBatter < s.battingOrder.length) {
      s.striker = s.battingOrder[s.nextBatter];
      s.nextBatter += 1;
      s.batters[s.striker] = newBatter(s.striker);
    } else {
      s.striker = null; // all out: nobody left to bat
    }
  }

  // 6. An odd number of runs run (off the bat or byes): the batters have swapped ends
  const runsRun = ball.extraType === 'bye' ? ball.extraRuns : ball.runsBat;
  if (runsRun % 2 === 1) swapStrike(s);

  // 7. End of an over (6th legal ball): the batters swap ends
  if (legal && s.legalBalls % BALLS_PER_OVER === 0) swapStrike(s);

  // 8. Free hit on the next ball: after any no-ball, and it carries over
  //    when the free hit itself is a wide.
  s.freeHit = ball.extraType === 'no_ball' || (state.freeHit && ball.extraType === 'wide');

  return s;
}

// The innings ends after all its overs, when all out, or when the chasing team reaches the target.
export function isInningsOver(state) {
  return (
    state.wickets >= state.battingOrder.length - 1 ||
    state.legalBalls >= state.maxLegalBalls ||
    (state.target !== null && state.runs >= state.target)
  );
}

export function batterStats(state) {
  return Object.values(state.batters);
}

export function bowlerStats(state) {
  return Object.values(state.bowlers).map((b) => ({
    name: b.name,
    overs: formatOvers(b.legalBalls),
    runs: b.runs,
    wickets: b.wickets,
  }));
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// The match result once both innings are over.
export function resultText({ firstTeam, firstRuns, secondTeam, secondRuns, secondWickets, playersPerSide = 11 }) {
  const target = firstRuns + 1;
  if (secondRuns >= target) {
    return `${secondTeam} won by ${plural(playersPerSide - 1 - secondWickets, 'wicket')}`;
  }
  if (secondRuns === firstRuns) return 'Match tied';
  return `${firstTeam} won by ${plural(firstRuns - secondRuns, 'run')}`;
}
