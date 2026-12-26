// Builds the scoreboard ("match view") from the bowled balls of the current loop.

import { getTeam } from '../cricket/teams.js';
import {
  newInningsState, applyBall, isInningsOver, batterStats, bowlerStats,
  formatOvers, runRate, resultText,
} from '../cricket/scoring.js';
import { toPublicBall } from './ballJson.js';
import * as store from '../simulator/store.js';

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

// Pure: match row + this loop's balls (public objects, oldest first) -> scoreboard JSON.
export function buildMatchView(match, loopBalls, previousResult) {
  const info = {
    id: match.id,
    title: match.title,
    teams: [match.team_a, match.team_b],
    oversPerInnings: match.overs_per_innings,
  };
  const last = loopBalls.at(-1);
  if (!last) {
    return { match: info, live: null, recentBalls: [], lastSeq: 0, previousResult };
  }

  // Replay this innings' balls through the scoring rules.
  const maxLegalBalls = match.overs_per_innings * 6;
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
    match: info,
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
    lastSeq: last.seq,
    previousResult,
  };
}

// For a server that does not run the simulator: build the view from the database.
export async function loadMatchViewFromDb(db, match) {
  const last = await store.loadLastBall(db, match.id);
  if (!last) return buildMatchView(match, [], null);

  const loopBalls = (await store.loadRunBalls(db, match.id, last.run_no)).map(toPublicBall);
  const ends = (await store.loadInningsEnds(db, match.id, last.run_no - 1)).map(toPublicBall);
  return buildMatchView(match, loopBalls, resultFromInningsEnds(ends[0], ends[1]));
}
