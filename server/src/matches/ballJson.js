// Converts between database rows (snake_case) and the ball JSON we send (camelCase).

import { formatOvers, runRate } from '../../../shared/cricket/scoring.js';

// The public shape of a bowled ball. Used by /balls, the scoreboard and (step 4) the WebSocket.
export function toPublicBall(row) {
  return {
    type: 'ball',
    seq: row.seq,
    matchId: row.match_id,
    runNo: row.run_no,
    innings: row.innings,
    over: row.over_no,
    ballInOver: row.ball_in_over,
    ballIndex: row.ball_index,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    bowler: row.bowler,
    striker: row.striker,
    nonStriker: row.non_striker,
    runsBat: row.runs_bat,
    extraType: row.extra_type,
    extraRuns: row.extra_runs,
    isWicket: row.is_wicket,
    wicketKind: row.wicket_kind,
    playerOut: row.player_out,
    freeHit: row.free_hit,
    score: {
      runs: row.score_runs,
      wickets: row.score_wickets,
      legalBalls: row.score_legal_balls,
      overs: formatOvers(row.score_legal_balls),
      runRate: runRate(row.score_runs, row.score_legal_balls),
    },
    target: row.target,
    bowledAt: row.bowled_at,
  };
}

// A ball from generateInnings -> a planned_balls row.
export function toPlannedRow(matchId, runNo, innings, ball) {
  return {
    match_id: matchId,
    run_no: runNo,
    innings,
    ball_index: ball.ballIndex,
    over_no: ball.over,
    ball_in_over: ball.ballInOver,
    batting_team: ball.battingTeam,
    bowling_team: ball.bowlingTeam,
    bowler: ball.bowler,
    striker: ball.striker,
    non_striker: ball.nonStriker,
    runs_bat: ball.runsBat,
    extra_type: ball.extraType,
    extra_runs: ball.extraRuns,
    is_wicket: ball.isWicket,
    wicket_kind: ball.wicketKind,
    player_out: ball.playerOut,
    free_hit: ball.freeHit,
    score_runs: ball.scoreRuns,
    score_wickets: ball.scoreWickets,
    score_legal_balls: ball.scoreLegalBalls,
    target: ball.target,
  };
}
