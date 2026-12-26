// Server side of the scoreboard: the pure builder is in shared/matchView.js.

import { buildMatchView, resultFromInningsEnds } from '../../../shared/matchView.js';
import { toPublicBall } from './ballJson.js';
import * as store from '../simulator/store.js';

// A matches row -> the match info the scoreboard shows.
export function matchInfo(row) {
  return { id: row.id, title: row.title, teams: [row.team_a, row.team_b], oversPerInnings: row.overs_per_innings };
}

// For a server that does not run the simulator: build the view from the database.
export async function loadMatchViewFromDb(db, match) {
  const last = await store.loadLastBall(db, match.id);
  if (!last) return buildMatchView(matchInfo(match), [], null);

  const loopBalls = (await store.loadRunBalls(db, match.id, last.run_no)).map(toPublicBall);
  const ends = (await store.loadInningsEnds(db, match.id, last.run_no - 1)).map(toPublicBall);
  return buildMatchView(matchInfo(match), loopBalls, resultFromInningsEnds(ends[0], ends[1]));
}
