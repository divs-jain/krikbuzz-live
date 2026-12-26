// Scores predictions. Runs only on the simulator leader, and never delays a ball:
// the 'ball' listener only puts work in this scorer's own queue and returns at once.
//
// One way to score, used for every case: settle().
//   - It asks the database which overs still have open predictions (usually none).
//   - For each one it looks at the balls in the leader's memory (overStatus):
//       finished -> score it with the over's runs (short overs included)
//       void     -> the over will never be bowled (its innings ended first): 0 points
//       future   -> leave it open
// settle() runs after every ball that ends an over or an innings, and when this server takes
// the lead (so overs that finished during a restart or handover get scored). Scoring only
// changes rows that are still 'open', so running it twice, or on two servers, scores once.

import { endsOver, overRuns, overStatus } from '../../../shared/predictions.js';
import * as store from './store.js';

export class PredictionScorer {
  constructor({ db, simulator, log = console }) {
    Object.assign(this, { db, simulator, log });
    this.queue = Promise.resolve();
    simulator.on('ball', (ball) => {
      const maxLegalBalls = simulator.match.overs_per_innings * 6;
      if (endsOver(ball, maxLegalBalls)) this.settleLater();
    });
    simulator.on('lead', () => this.settleLater());
  }

  // Queue a settle() after the current one; errors are logged, and the next settle retries.
  settleLater() {
    this.queue = this.queue
      .then(() => this.settle())
      .catch((err) => this.log.error(`Scorer: could not score predictions: ${err.message}`));
    return this.queue;
  }

  async settle() {
    const sim = this.simulator;
    if (!sim.canServe()) return; // not the leader (any more): the leader scores
    const { matchId } = sim;
    const overs = sim.match.overs_per_innings;
    for (const position of await store.loadOpenOvers(this.db, matchId)) {
      const status = overStatus(sim.balls, position, overs);
      if (status === 'finished') {
        const balls = sim.balls.filter(
          (b) => b.runNo === position.runNo && b.innings === position.innings && b.over === position.over
        );
        await store.scoreOver(this.db, matchId, position, overRuns(balls));
      } else if (status === 'void') {
        await store.voidOver(this.db, matchId, position);
      }
    }
  }
}
