// useMatchFeed: the live scoreboard of one match, kept up to date over a WebSocket.
//
//   const { view, status, error, leaderboard, commentary, summary, chat, connection } = useMatchFeed('demo');
//   status: 'connecting' | 'live' | 'reconnecting' | 'offline' | 'error'
//   offlineSavedAt: when the scorecard shown offline was saved (by the service worker, sw.js)
//   commentary: { seq: { text, source } } for recent balls; summary: the last innings summary;
//   chat: new chat messages since the page loaded; connection: counts connections, so the chat
//   panel can reload its messages after a reconnect (messages sent while away are not replayed).
//
// How it works:
//   1. Load the scoreboard once with GET /api/matches/:id. It includes this loop's balls and
//      lastSeq, the seq of the newest ball.
//   2. Open /ws?matchId=..&since=<lastSeq>. The server first sends "hello", then any balls we
//      missed, then each new ball as it is bowled.
//   3. For each ball: skip it if seq <= lastSeq (already have it), else add it and rebuild the
//      scoreboard with the same function the server uses (shared/matchView.js).
//   4. If the connection drops, reconnect with since=<lastSeq>, so only missed balls are sent.
//      If we are more than one loop behind, reload the scoreboard instead of replaying.
//
// We never connect with since=0: that would replay all 10 stored loops (about 290 KB).

import { useEffect, useRef, useState } from 'react';
import { buildMatchView, loopResult } from '../../shared/matchView.js';
import { api } from './api.js';

const SILENCE_MS = 10_000; // a ball comes every 2.5 s, so 10 s of silence = connection lost
const MAX_RETRY_MS = 30_000;

export function useMatchFeed(matchId) {
  const [view, setView] = useState(null);
  const [status, setStatus] = useState('connecting');
  const [error, setError] = useState('');
  const [leaderboard, setLeaderboard] = useState(null); // top 20, sent by the server after each change
  const [commentary, setCommentary] = useState({});
  const [summary, setSummary] = useState(null);
  const [chat, setChat] = useState([]);
  const [connection, setConnection] = useState(0);
  const [offlineSavedAt, setOfflineSavedAt] = useState(null);
  const retryRef = useRef(null); // "Try again" button: connect now instead of waiting

  useEffect(() => {
    // Everything below lives as long as this page shows this match.
    let stopped = false;
    let socket = null;
    let retryTimer = null;
    let attempt = 0; // failed tries in a row, for the waiting time
    let needsReload = true; // load the scoreboard (again) before connecting
    let lastMessageAt = 0;
    let gaveUp = false; // true after an "error" message: never reconnect

    // What we know about the match; the scoreboard is rebuilt from these.
    let match = null;
    let loopBalls = [];
    let previousResult = null;
    let lastSeq = 0;

    async function loadScoreboard() {
      const data = await api(`/api/matches/${matchId}`);
      match = data.match;
      loopBalls = data.loopBalls;
      previousResult = data.previousResult;
      lastSeq = data.lastSeq;
      if (stopped) return;
      setCommentary(Object.fromEntries((data.commentary ?? []).map((c) => [c.seq, c])));
      if (data.offlineSavedAt) {
        // The service worker answered with its saved copy: we are offline. Show it, and
        // load the real scoreboard again as soon as we can connect.
        setView(data);
        setOfflineSavedAt(data.offlineSavedAt);
        throw new Error('offline');
      }
      setOfflineSavedAt(null);
      setView(data);
    }

    function addBall(ball) {
      if (ball.seq <= lastSeq) return; // already have it
      if (ball.innings === 1 && ball.ballIndex === 0 && loopBalls.length > 0) {
        // The first ball of a new loop: the old loop's result becomes "last match".
        previousResult = loopResult(loopBalls) ?? previousResult;
        loopBalls = [];
      }
      loopBalls = [...loopBalls, ball];
      lastSeq = ball.seq;
      setView(buildMatchView(match, loopBalls, previousResult));
    }

    // Load if needed, then open the WebSocket.
    async function open() {
      if (stopped || gaveUp) return;
      if (needsReload) {
        try {
          await loadScoreboard();
          needsReload = false;
          setError('');
        } catch (err) {
          if (stopped) return;
          if (err.message === 'offline') {
            retryLater('offline');
          } else {
            setError("Can't reach the match. Retrying…");
            retryLater();
          }
          return;
        }
      }
      if (stopped) return;

      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${protocol}://${location.host}/ws?matchId=${matchId}&since=${lastSeq}`);
      socket = ws;
      lastMessageAt = Date.now();

      ws.onmessage = (event) => {
        lastMessageAt = Date.now();
        const message = JSON.parse(event.data);
        if (message.type === 'hello') {
          const ourRun = loopBalls.at(-1)?.runNo ?? null;
          const tooFarBehind =
            message.gap || // balls we need were already deleted
            message.lastSeq < lastSeq || // the server is behind us (its database was replaced)
            (message.runNo !== null && (ourRun === null || message.runNo > ourRun + 1));
          if (tooFarBehind) {
            needsReload = true;
            dropSocket();
            open();
            return;
          }
          attempt = 0;
          setStatus('live');
          setConnection((n) => n + 1);
        } else if (message.type === 'ball') {
          addBall(message);
        } else if (message.type === 'commentary') {
          setCommentary((old) => keepRecent({ ...old, [message.seq]: message }));
        } else if (message.type === 'summary') {
          setSummary(message);
        } else if (message.type === 'chat') {
          setChat((old) => [...old.slice(-99), message]);
        } else if (message.type === 'leaderboard') {
          setLeaderboard(message.top);
        } else if (message.type === 'restarting') {
          // The server is shutting down (a deploy). Some proxies (Render's) never pass on the
          // close that follows, so don't wait for it: reconnect now, after a small random delay
          // so that all fans don't arrive at the new server in the same millisecond.
          dropSocket();
          setStatus('reconnecting');
          clearTimeout(retryTimer);
          attempt = 0;
          retryTimer = setTimeout(open, 200 + Math.random() * 800);
        } else if (message.type === 'error') {
          // Our request is wrong (unknown match, bad since): trying again would not help.
          stopWithError(message.error === 'Match not found' ? 'This match does not exist.' : 'Could not follow this match.');
        }
      };

      ws.onclose = (event) => {
        if (socket !== ws) return; // an old socket we already dropped
        socket = null;
        // 4400 / 4404: our request is wrong; trying again would not help.
        if (event.code === 4400 || event.code === 4404) {
          stopWithError(event.reason === 'Match not found' ? 'This match does not exist.' : 'Could not follow this match.');
          return;
        }
        retryLater();
      };
    }

    // A wrong request: show the error and never try again for this page.
    function stopWithError(text) {
      dropSocket();
      clearTimeout(retryTimer);
      gaveUp = true;
      setStatus('error');
      setError(text);
    }

    // Stop using the current socket without waiting for it to close properly.
    function dropSocket() {
      if (!socket) return;
      const old = socket;
      socket = null;
      old.onmessage = null;
      old.onclose = null;
      old.close();
    }

    // Wait a random time up to 1 s, 2 s, 4 s ... 30 s, then try again. The random part
    // ("jitter") spreads out thousands of fans who all lost the same server at once.
    function retryLater(newStatus = 'reconnecting') {
      if (stopped || gaveUp) return;
      setStatus(newStatus);
      clearTimeout(retryTimer);
      const wait = Math.random() * Math.min(MAX_RETRY_MS, 1000 * 2 ** attempt);
      attempt += 1;
      retryTimer = setTimeout(open, wait);
    }

    // A connection can die without a close event (phone loses signal), so watch for silence.
    function checkSilence() {
      if (socket && Date.now() - lastMessageAt > SILENCE_MS) {
        dropSocket();
        retryLater();
      }
    }

    // Hidden tabs run timers rarely, so check again as soon as the tab is visible.
    function handleVisibility() {
      if (document.visibilityState === 'visible') checkSilence();
    }

    // The network came back: try at once instead of waiting.
    function handleOnline() {
      if (socket || stopped || gaveUp) return;
      clearTimeout(retryTimer);
      attempt = 0;
      open();
    }

    retryRef.current = handleOnline;
    open();
    const watchdog = setInterval(checkSilence, 1000);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    return () => {
      // React runs this when the page is closed or shows another match.
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(watchdog);
      dropSocket();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [matchId]);

  const retryNow = () => retryRef.current?.();
  return { view, status, error, leaderboard, commentary, summary, chat, connection, offlineSavedAt, retryNow };
}

// Keep the commentary of the newest 60 balls only, so a page open all day stays small.
function keepRecent(lines) {
  const seqs = Object.keys(lines).map(Number);
  if (seqs.length <= 60) return lines;
  const cut = seqs.sort((a, b) => b - a)[59];
  return Object.fromEntries(Object.entries(lines).filter(([seq]) => Number(seq) >= cut));
}
