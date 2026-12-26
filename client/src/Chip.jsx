import { chipKind, chipLabel, chipText } from './balls.js';

// One ball as a round chip. fresh: the newest ball, which gets a short animation.
export default function Chip({ text, fresh = false }) {
  const kind = chipKind(text);
  return (
    <span className={`chip chip-${kind}${fresh ? ' fresh' : ''}`}>
      <span aria-hidden="true">{chipText(text)}</span>
      <span className="visually-hidden">{chipLabel(text)}</span>
    </span>
  );
}
