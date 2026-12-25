// Password hashing with scrypt (built into Node).
// We store "salt:hash" and never the password itself.

import crypto from 'node:crypto';
import { promisify } from 'node:util';

// crypto.scrypt reports its result through a callback. promisify turns it into a
// function we can `await`. The work runs on a background thread, so live balls are not delayed.
const scrypt = promisify(crypto.scrypt);

const KEY_LENGTH = 64; // bytes of hash

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16); // different for every user
  const hash = await scrypt(password, salt, KEY_LENGTH);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function checkPassword(password, stored) {
  const [saltHex, hashHex] = stored.split(':');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  // timingSafeEqual takes the same time whether the first or last byte differs,
  // so an attacker can't learn the hash by measuring response times.
  return crypto.timingSafeEqual(actual, expected);
}

// Used at login when the email doesn't exist: we still run one scrypt check,
// so "unknown email" and "wrong password" take the same time.
export const DUMMY_HASH = await hashPassword('dummy-password-for-timing');
