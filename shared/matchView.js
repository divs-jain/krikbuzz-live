// Builds the scoreboard ("match view") from the bowled balls of the current loop.
// Pure: used by the server (GET /api/matches/:id) and by the browser (after each WebSocket
// ball), so both always show the same scoreboard.

import { getTeam } from './cricket/teams.js';
import {
  newInningsState, applyBall, isInningsOver, batterStats, bowlerStats,
  formatOvers, runRate, resultText,
} from './cricket/scoring.js';

const RECENT_BALLS = 12;

// Short text for one ball, for the "this over" chips: 1, 4, W, Wd, Nb4, 2b ...
export function ballChip(ball) {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return 'Wd';
  if (ball.extraType === 'no_ball') return ball.runsBat ? `Nb${ball.runsBat}` : 'Nb';
  if (ball.extraType === 'bye') return `${ball.extraRuns}b`;
  return String(ball.runsBat);
}

// The result of a loop from the last ball of each innings (public ball objects).
export function resultFromInningsEnds(first, second) {
  if (!first || !second) return null;
  return resultText({
    firstTeam: first.battingTeam,
    firstRuns: first.score.runs,
    secondTeam: second.battingTeam,
    secondRuns: second.score.runs,
    secondWickets: second.score.wickets,
  });
}

// The result of one loop, from its balls.
export function loopResult(balls) {
  const first = balls.filter((b) => b.innings === 1).at(-1);
  const second = balls.filter((b) => b.innings === 2).at(-1);
  return resultFromInningsEnds(first, second);
}

// matchInfo: { id, title, teams: [a, b], oversPerInnings }
// loopBalls: public balls of the current loop, oldest first.
export function buildMatchView(matchInfo, loopBalls, previousResult) {
  const last = loopBalls.at(-1);
  if (!last) {
    return { match: matchInfo, live: null, recentBalls: [], loopBalls: [], lastSeq: 0, previousResult };
  }

  // Replay this innings' balls through the scoring rules.
  const maxLegalBalls = matchInfo.oversPerInnings * 6;
  const inningsBalls = loopBalls.filter((b) => b.innings === last.innings);
  const start = newInningsState({
    battingOrder: getTeam(last.battingTeam).battingOrder,
    target: last.target,
    maxLegalBalls,
  });
  const state = inningsBalls.reduce(applyBall, start);
  const inningsOver = isInningsOver(state);

  const firstInningsEnd = last.innings === 2 ? loopBalls.filter((b) => b.innings === 1).at(-1) : null;
  const runsNeeded = last.target !== null ? Math.max(last.target - state.runs, 0) : null;
  const ballsLeft = maxLegalBalls - state.legalBalls;

  return {
    match: matchInfo,
    live: {
      runNo: last.runNo,
      innings: last.innings,
      battingTeam: last.battingTeam,
      bowlingTeam: last.bowlingTeam,
      score: {
        runs: state.runs,
        wickets: state.wickets,
        legalBalls: state.legalBalls,
        overs: formatOvers(state.legalBalls),
        runRate: runRate(state.runs, state.legalBalls),
      },
      extras: state.extras,
      target: last.target,
      runsNeeded,
      ballsLeft,
      requiredRunRate:
        runsNeeded !== null && runsNeeded > 0 && ballsLeft > 0 ? runRate(runsNeeded, ballsLeft) : null,
      striker: state.striker,
      nonStriker: state.nonStriker,
      bowler: last.bowler, // the next over's bowler is not shown: that would leak the plan
      freeHitNext: state.freeHit,
      thisOver: inningsBalls.filter((b) => b.over === last.over).map(ballChip),
      batters: batterStats(state),
      bowlers: bowlerStats(state),
      firstInnings: firstInningsEnd && {
        battingTeam: firstInningsEnd.battingTeam,
        runs: firstInningsEnd.score.runs,
        wickets: firstInningsEnd.score.wickets,
        overs: firstInningsEnd.score.overs,
      },
      inningsOver,
      result: last.innings === 2 && inningsOver ? resultFromInningsEnds(firstInningsEnd, last) : null,
    },
    recentBalls: loopBalls.slice(-RECENT_BALLS),
    loopBalls, // all balls of this loop, so a browser can keep the scoreboard up to date itself
    lastSeq: last.seq,
    previousResult,
  };
}
