// Generates a whole innings in advance (pure: the randomness comes in as a function).

import { pickWeighted } from './random.js';
import { newInningsState, applyBall, isInningsOver, BALLS_PER_OVER } from '../../../shared/cricket/scoring.js';

// How often each kind of delivery happens (weights add up to 100).
const OUTCOMES = [
  ['dot', 33], ['1', 30], ['2', 8], ['3', 1], ['4', 11], ['6', 5],
  ['wicket', 5], ['wide', 3], ['no_ball', 2], ['bye', 2],
];
const NO_BALL_BAT_RUNS = [[0, 50], [1, 25], [2, 8], [4, 12], [6, 5]];
const BYE_RUNS = [[1, 70], [2, 30]];
const WICKET_KINDS = [['caught', 50], ['bowled', 30], ['lbw', 15], ['stumped', 5]];

// One random delivery (without the bowler).
export function randomDelivery(random, freeHit) {
  let outcome = pickWeighted(random, OUTCOMES);
  if (outcome === 'wicket' && freeHit) outcome = 'dot'; // a batter can't be out on a free hit

  const d = { runsBat: 0, extraType: null, extraRuns: 0, isWicket: false, wicketKind: null };
  if (outcome === 'wide') {
    d.extraType = 'wide';
    d.extraRuns = 1;
  } else if (outcome === 'no_ball') {
    d.extraType = 'no_ball';
    d.extraRuns = 1;
    d.runsBat = pickWeighted(random, NO_BALL_BAT_RUNS);
  } else if (outcome === 'bye') {
    d.extraType = 'bye';
    d.extraRuns = pickWeighted(random, BYE_RUNS);
  } else if (outcome === 'wicket') {
    d.isWicket = true;
    d.wicketKind = pickWeighted(random, WICKET_KINDS);
  } else if (outcome !== 'dot') {
    d.runsBat = Number(outcome);
  }
  return d;
}

// Returns { balls, finalState }. Each ball has everything needed to show it on its own,
// including the score after it.
export function generateInnings({ battingTeam, bowlingTeam, target = null, maxLegalBalls, random }) {
  let state = newInningsState({ battingOrder: battingTeam.battingOrder, target, maxLegalBalls });
  const balls = [];

  while (!isInningsOver(state)) {
    const overIndex = Math.floor(state.legalBalls / BALLS_PER_OVER); // 0 for the first over
    const bowler = bowlingTeam.bowlers[overIndex % bowlingTeam.bowlers.length];
    const delivery = { ...randomDelivery(random, state.freeHit), bowler };

    const before = state;
    state = applyBall(state, delivery);

    balls.push({
      ballIndex: balls.length,
      over: overIndex + 1,
      ballInOver: state.legalBalls - overIndex * BALLS_PER_OVER, // legal balls of this over so far
      battingTeam: battingTeam.name,
      bowlingTeam: bowlingTeam.name,
      striker: before.striker,
      nonStriker: before.nonStriker,
      ...delivery,
      playerOut: delivery.isWicket ? before.striker : null,
      freeHit: before.freeHit, // was THIS ball a free hit?
      scoreRuns: state.runs,
      scoreWickets: state.wickets,
      scoreLegalBalls: state.legalBalls,
      target,
    });
  }

  return { balls, finalState: state };
}
