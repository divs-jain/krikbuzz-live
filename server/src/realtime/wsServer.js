// The WebSocket endpoint: /ws?matchId=<id>&since=<seq>
// It shares the HTTP server (and port) with Express: the browser asks to "upgrade" an HTTP
// request to a WebSocket, and the `ws` library takes over that connection.
//
// Fans only receive. Anything a browser sends is ignored, and a message over maxPayload bytes
// closes the connection (code 1009), so nobody can make us hold big messages in memory.

import { WebSocketServer } from 'ws';
import { parseSince } from '../matches/since.js';

// Close codes 4000-4999 are ours to choose. The browser does not retry these two.
export const CLOSE_BAD_REQUEST = 4400;
export const CLOSE_NOT_FOUND = 4404;
export const CLOSE_RESTARTING = 1012; // standard code: "service restart", the browser reconnects

// hubs: { matchId: MatchHub }
export function attachWebSocket(server, { hubs, pingMs = 30_000, maxPayload = 1024, log = console }) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload });

  wss.on('connection', (socket, req) => {
    // Without an 'error' listener, a socket error would crash the whole server.
    socket.on('error', (err) => log.info(`WebSocket error: ${err.message}`));

    const url = new URL(req.url, 'http://localhost');
    const hub = hubs[url.searchParams.get('matchId')];
    if (!hub) {
      socket.send(JSON.stringify({ type: 'error', error: 'Match not found' }));
      socket.close(CLOSE_NOT_FOUND, 'Match not found');
      return;
    }

    // since missing = new balls only. Present = must be a whole number, 0 or more.
    let since;
    if (url.searchParams.has('since')) {
      since = parseSince(url.searchParams.get('since'));
      if (since === null) {
        socket.send(JSON.stringify({ type: 'error', error: 'since must be a whole number, 0 or more' }));
        socket.close(CLOSE_BAD_REQUEST, 'Bad since');
        return;
      }
    }

    // Ping/pong: a connection whose other end vanished (phone lost signal) may never report
    // that it closed. Every pingMs we send a ping; the browser answers with a pong by itself.
    // No pong by the next ping = dead, so we close it.
    socket.isAlive = true;
    socket.on('pong', () => {
      socket.isAlive = true;
    });
    socket.on('close', () => hub.removeFan(socket));

    hub.addFan(socket, since);
  });

  const pinger = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.isAlive) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, pingMs);

  // On shutdown: tell every fan we are restarting, so its browser reconnects (to the new server).
  function close() {
    clearInterval(pinger);
    // A normal message first: Render's proxy does not pass on our close, but it does pass on
    // messages. The browser reconnects as soon as it reads "restarting".
    for (const socket of wss.clients) {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: 'restarting' }));
      socket.close(CLOSE_RESTARTING, 'Server restarting');
    }
    return new Promise((resolve) => wss.close(() => resolve()));
  }

  return { wss, close };
}
