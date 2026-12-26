// Facts about bowled (or planned) balls, worked out by our code. The AI is never trusted with
// numbers: commentary lines and summaries are checked against these facts.

import { getTeam } from '../../../shared/cricket/teams.js';
import { newInningsState, applyBall, formatOvers, runRate, isInningsOver } from '../../../shared/cricket/scoring.js';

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

// Milestones a batter can reach in our short innings.
const MILESTONES = [25, 50, 75, 100];

// One fact sheet per ball: what the AI may say about it, and the numbers it may use.
// Every fact uses only this ball and earlier balls of the innings.
export function ballFacts(balls, maxLegalBalls) {
  const states = replayInnings(balls, maxLegalBalls);
  let dotStreak = 0; // legal balls in a row with no run, up to this ball
  let partnershipStart = { runs: 0, legalBalls: 0 }; // team score when the current pair came together
  return balls.map((ball, i) => {
    const s = states[i];
    const before = i > 0 ? states[i - 1] : { runs: 0, legalBalls: 0, batters: {} };
    const batter = s.batters[ball.striker];
    const bowler = s.bowlers[ball.bowler];
    const needed = ball.target !== null ? Math.max(ball.target - s.runs, 0) : null;
    const ballsLeft = ball.target !== null ? maxLegalBalls - s.legalBalls : null;

    const legal = ball.extraType !== 'wide' && ball.extraType !== 'no_ball';
    const dotsBefore = dotStreak;
    dotStreak = legal && ball.runsBat + ball.extraRuns === 0 ? dotStreak + 1 : 0;

    const thisOver = balls.slice(0, i + 1).filter((b) => b.over === ball.over);
    const overBoundaries = thisOver.filter((b) => b.runsBat === 4 || b.runsBat === 6).length;

    const runsBefore = before.batters[ball.striker]?.runs ?? 0;
    const milestone = MILESTONES.find((m) => runsBefore < m && batter.runs >= m) ?? null;

    // The partnership this ball belongs to (on a wicket ball: the one that just ended).
    const partnershipRuns = s.runs - partnershipStart.runs;
    const partnershipBalls = s.legalBalls - partnershipStart.legalBalls;
    if (ball.isWicket) partnershipStart = { runs: s.runs, legalBalls: s.legalBalls };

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
      milestone, // e.g. 25 when the batter passed 25 on this ball, else null
      bowlerWickets: bowler.wickets,
      bowlerFigures: `${bowler.wickets}-${bowler.runs}`,
      dotStreak,
      dotsBefore, // the dot streak just before this ball
      overBoundaries, // fours and sixes in this over so far
      partnershipRuns,
      partnershipBalls,
      target: ball.target,
      needed,
      ballsLeft,
      requiredRate: needed > 0 && ballsLeft > 0 ? runRate(needed, ballsLeft).toFixed(2) : null,
      freeHit: ball.freeHit,
      inningsOver: isInningsOver(s), // the innings ended on this ball: nothing comes "next"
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
      f.bowlerFigures, f.target, f.needed, f.milestone, f.bowlerWickets, f.dotStreak, f.dotsBefore,
      f.overBoundaries, f.partnershipRuns, f.partnershipBalls, f.ballsLeft, f.requiredRate]) {
      if (value === null || value === undefined) continue;
      for (const n of numbersIn(String(value))) allowed.add(String(Number(n)));
    }
  }
  return allowed;
}

// Player names mentioned in a text (full name, first name or surname, whole words).
// Each player with the lowercase words to look for, worked out once (this runs for every line).
const PLAYER_WORDS = ALL_PLAYERS.map((name) => [name, [name, ...name.split(' ')].map((part) => ` ${part.toLowerCase()} `)]);
export function playersIn(text) {
  const lower = ` ${String(text).toLowerCase().replace(/[^a-z\s]/g, ' ')} `;
  return PLAYER_WORDS.filter(([, words]) => words.some((w) => lower.includes(w))).map(([name]) => name);
}

export { formatOvers, runRate };
