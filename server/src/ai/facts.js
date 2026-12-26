// Facts about bowled (or planned) balls, worked out by our code. The AI is never trusted with
// numbers: commentary lines and summaries are checked against these facts.

import { getTeam } from '../../../shared/cricket/teams.js';
import { newInningsState, applyBall, formatOvers, runRate } from '../../../shared/cricket/scoring.js';

export const ALL_PLAYERS = [
  ...getTeam('Mumbai Meteors').battingOrder,
  ...getTeam('Chennai Comets').battingOrder,
];

// What happened on one ball, in words our templates use.
export function eventOf(ball) {
  if (ball.isWicket) return 'wicket';
  if (ball.extraType === 'wide') return 'wide';
  if (ball.extraType === 'no_ball') return 'no_ball';
  if (ball.extraType === 'bye') return 'bye';
  return { 0: 'dot', 1: 'single', 2: 'two', 3: 'three', 4: 'four', 6: 'six' }[ball.runsBat] ?? 'single';
}

// Replays one innings (public balls, in order) and returns the state after each ball.
export function replayInnings(balls, maxLegalBalls) {
  if (balls.length === 0) return [];
  let state = newInningsState({
    battingOrder: getTeam(balls[0].battingTeam).battingOrder,
    target: balls[0].target,
    maxLegalBalls,
  });
  return balls.map((ball) => {
    state = applyBall(state, ball);
    return state;
  });
}

// One fact sheet per ball: what the AI may say about it, and the numbers it may use.
export function ballFacts(balls, maxLegalBalls) {
  const states = replayInnings(balls, maxLegalBalls);
  return balls.map((ball, i) => {
    const s = states[i];
    const batter = s.batters[ball.striker];
    const bowler = s.bowlers[ball.bowler];
    const needed = ball.target !== null ? Math.max(ball.target - s.runs, 0) : null;
    return {
      ball: i + 1,
      over: `${ball.over - 1}.${ball.ballInOver}`,
      bowler: ball.bowler,
      batter: ball.striker,
      event: eventOf(ball),
      wicketKind: ball.wicketKind,
      runs: ball.runsBat + ball.extraRuns,
      score: `${s.runs}/${s.wickets}`,
      overs: formatOvers(s.legalBalls),
      batterRuns: batter.runs,
      batterBalls: batter.balls,
      bowlerFigures: `${bowler.wickets}-${bowler.runs}`,
      target: ball.target,
      needed,
      freeHit: ball.freeHit,
    };
  });
}

// All numbers in a piece of text: "4 runs, 52/3 in 4.2" -> ['4', '52', '3', '4.2', '4', '2'].
export function numbersIn(text) {
  const found = [];
  for (const match of String(text).matchAll(/\d+(?:\.\d+)?/g)) {
    found.push(match[0]);
    if (match[0].includes('.')) found.push(...match[0].split('.'));
  }
  return found;
}

// The numbers allowed in a line about fact sheets facts[0..i]: every number they contain.
export function allowedNumbers(facts) {
  const allowed = new Set();
  for (const f of facts) {
    for (const value of [f.ball, f.over, f.runs, f.score, f.overs, f.batterRuns, f.batterBalls,
      f.bowlerFigures, f.target, f.needed]) {
      if (value === null || value === undefined) continue;
      for (const n of numbersIn(String(value))) allowed.add(String(Number(n)));
    }
  }
  return allowed;
}

// Player names mentioned in a text (full name, first name or surname, whole words).
export function playersIn(text) {
  const lower = ` ${String(text).toLowerCase().replace(/[^a-z\s]/g, ' ')} `;
  return ALL_PLAYERS.filter((name) =>
    [name, ...name.split(' ')].some((part) => lower.includes(` ${part.toLowerCase()} `)));
}

export { formatOvers, runRate };
