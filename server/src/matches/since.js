// Reads a "since" value (a seq) sent by a fan, in the URL of GET /balls or of the WebSocket.

const MAX_SEQ = 2147483647; // the largest INTEGER

// Returns the number, or null if it is not a whole number from 0 to MAX_SEQ.
//   parseSince('42') -> 42     parseSince('-1') -> null     parseSince('4.5') -> null
export function parseSince(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n <= MAX_SEQ ? n : null;
}
