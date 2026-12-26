// How a ball is shown: its chip (short text and kind) and a plain description.
import { ballChip } from '../../shared/matchView.js';

// The kind decides the chip's look: wicket, six, four, extra, dot or run.
export function chipKind(text) {
  if (text === 'W') return 'wicket';
  if (text === '6') return 'six';
  if (text === '4') return 'four';
  if (/[a-zA-Z]/.test(text)) return 'extra';
  if (text === '0') return 'dot';
  return 'run';
}

// What a screen reader says for a chip ("Wd" alone is unclear).
export function chipLabel(text) {
  if (text === 'W') return 'wicket';
  if (text === '0') return 'dot ball';
  if (text === 'Wd') return 'wide';
  if (text.startsWith('Nb')) return text === 'Nb' ? 'no-ball' : `no-ball, ${text.slice(2)} off the bat`;
  if (text.endsWith('b')) return `${text.slice(0, -1)} byes`;
  return `${text} ${text === '1' ? 'run' : 'runs'}`;
}

export function chipText(text) {
  return text === '0' ? '•' : text;
}

export function ballChipText(ball) {
  return ballChip(ball);
}

// The facts of one ball in plain text.
export function describe(ball) {
  const who = `${ball.bowler} to ${ball.striker}`;
  if (ball.isWicket) return `${who}, out ${ball.wicketKind}`;
  if (ball.extraType === 'wide') return `${who}, wide`;
  if (ball.extraType === 'no_ball') return `${who}, no-ball${ball.runsBat ? `, ${ball.runsBat} off the bat` : ''}`;
  if (ball.extraType === 'bye') return `${who}, ${ball.extraRuns} bye${ball.extraRuns > 1 ? 's' : ''}`;
  if (ball.runsBat === 0) return `${who}, no run`;
  return `${who}, ${ball.runsBat} run${ball.runsBat > 1 ? 's' : ''}`;
}

// The over number shown for a ball: completed overs and the ball, e.g. 3.4.
// A wide or no-ball is not a legal ball, so it gets the number of the ball still to come.
export function overText(ball) {
  const illegal = ball.extraType === 'wide' || ball.extraType === 'no_ball';
  return `${ball.over - 1}.${illegal ? ball.ballInOver + 1 : ball.ballInOver}`;
}
