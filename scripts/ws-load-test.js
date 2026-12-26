// WebSocket load test: many fans watch the demo match at once, and we check each one got
// every ball exactly once, in order, and quickly.
//
//   npm run loadtest -- --url http://localhost:3000 --clients 50 --seconds 60
//   npm run loadtest -- --url https://krikbuzz-live-l6wm.onrender.com --minutes 5   (run it during a deploy)
//   npm run loadtest -- --since0   (all clients connect with since=0 at the same moment)
//
// Options:
//   --url           server address (default http://localhost:3000)
//   --clients       number of fans (default 50)
//   --seconds / --minutes   how long to watch (default 60 seconds)
//   --reconnecters  how many of the fans also disconnect and reconnect now and then (default 10)
//   --since0        every fan starts from since=0 (a big replay), all at once
//   --max-delay-ms  a live ball slower than this counts as late (default 1000)
//
// How "correct" is checked: at the end we ask GET /balls for the true list of balls, and
// compare it with what each fan received. Fans reconnect like the browser does (with their
// last seq), so a deploy in the middle (close code 1012) must not lose or repeat any ball.

// Uses Node's built-in WebSocket (Node 22+), the same one browsers have, so it needs no install.

// ── Options ──────────────────────────────────────────────────────────────────
function readOptions(argv) {
  const options = { url: 'http://localhost:3000', clients: 50, seconds: 60, reconnecters: 10, since0: false, maxDelayMs: 1000, match: 'demo' };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    const value = argv[i + 1];
    if (name === '--url') options.url = value.replace(/\/$/, '');
    else if (name === '--clients') options.clients = Number(value);
    else if (name === '--seconds') options.seconds = Number(value);
    else if (name === '--minutes') options.seconds = Number(value) * 60;
    else if (name === '--reconnecters') options.reconnecters = Number(value);
    else if (name === '--max-delay-ms') options.maxDelayMs = Number(value);
    else if (name === '--match') options.match = value;
    else if (name === '--since0') { options.since0 = true; continue; }
    else throw new Error(`Unknown option ${name}`);
    i += 1; // the option's value
  }
  return options;
}

const options = readOptions(process.argv.slice(2));
const wsBase = options.url.replace(/^http/, 'ws') + '/ws';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(path) {
  const res = await fetch(options.url + path);
  if (!res.ok) throw new Error(`GET ${path} failed with ${res.status}`);
  return res.json();
}

// ── One fan ──────────────────────────────────────────────────────────────────
class Fan {
  constructor(id, startSeq, reconnects) {
    this.id = id;
    this.startSeq = startSeq; // balls after this one should all arrive
    this.lastSeq = startSeq;
    this.received = new Set();
    this.duplicates = 0;
    this.outOfOrder = 0;
    this.gaps = 0; // hello said balls were already deleted
    this.connections = 0;
    this.drops = 0; // closes we did not ask for (deploy 1012, network)
    this.delays = []; // live balls: arrival time - bowledAt
    this.replayMs = []; // per connection: from opening it until the replay was complete
    this.heldDelays = []; // balls bowled during our own replay: held by design until it ends
    this.arrivals = new Map(); // seq -> time received live (not by replay)
    this.reconnects = reconnects; // this fan also disconnects on purpose now and then
    this.stopped = false;
    this.attempt = 0;
  }

  connect() {
    if (this.stopped) return;
    this.connections += 1;
    const socket = new WebSocket(`${wsBase}?matchId=${options.match}&since=${this.lastSeq}`);
    this.socket = socket;
    let helloLastSeq = Infinity;
    let closingOnPurpose = false;
    const openedAt = Date.now();
    let replayDoneAt = null;
    const finishReplay = () => {
      if (replayDoneAt === null) {
        replayDoneAt = Date.now();
        this.replayMs.push(replayDoneAt - openedAt);
      }
    };

    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.type === 'hello') {
        helloLastSeq = message.lastSeq;
        if (message.gap) this.gaps += 1;
        this.attempt = 0;
        if (message.lastSeq <= this.lastSeq) finishReplay(); // nothing to replay
        return;
      }
      if (message.type !== 'ball') return;
      const now = Date.now();
      if (this.received.has(message.seq)) this.duplicates += 1;
      else if (message.seq < this.lastSeq) this.outOfOrder += 1;
      this.received.add(message.seq);
      if (message.seq > this.lastSeq) this.lastSeq = message.seq;
      if (message.seq >= helloLastSeq) finishReplay(); // the last missed ball has arrived
      if (message.seq > helloLastSeq) {
        // A ball bowled after we connected, not one replayed to us.
        const delay = now - Date.parse(message.bowledAt);
        if (Date.parse(message.bowledAt) < replayDoneAt) {
          this.heldDelays.push(delay); // bowled while our replay ran: it waited by design
        } else {
          this.delays.push(delay);
          this.arrivals.set(message.seq, now);
        }
      }
    });

    socket.addEventListener('close', () => {
      if (this.stopped) return;
      if (!closingOnPurpose) this.drops += 1;
      // Like the browser: wait a random time up to an exponential limit, then reconnect.
      const wait = Math.random() * Math.min(30_000, 1000 * 2 ** this.attempt);
      this.attempt += 1;
      setTimeout(() => this.connect(), wait);
    });
    // An 'error' event is always followed by 'close', which reconnects.

    if (this.reconnects) {
      // Disconnect on purpose after 5-15 seconds (the 'close' handler reconnects).
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        closingOnPurpose = true;
        socket.close();
      }, 5000 + Math.random() * 10_000);
    }
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.socket?.close();
  }
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

// ── Run ──────────────────────────────────────────────────────────────────────
const startView = await getJson(`/api/matches/${options.match}`);
const startSeq = options.since0 ? 0 : startView.lastSeq;
console.log(
  `${options.clients} fans, ${options.seconds} s, ${options.reconnecters} reconnecting, ` +
  `start since=${startSeq}${options.since0 ? ' (all at the same moment)' : ''}, server ${options.url}`
);

const fans = [];
for (let i = 0; i < options.clients; i++) fans.push(new Fan(i, startSeq, i < options.reconnecters));
for (const fan of fans) fan.connect(); // all in one go: no await in between

await sleep(options.seconds * 1000);
const endSeq = (await getJson(`/api/matches/${options.match}`)).lastSeq;
await sleep(1500); // let the last balls arrive
for (const fan of fans) fan.stop();

// The truth: every ball the server has after startSeq.
const { balls: truth } = await getJson(`/api/matches/${options.match}/balls?since=${startSeq}`);
const expected = truth.map((b) => b.seq).filter((seq) => seq <= endSeq);

let missing = 0;
let duplicates = 0;
let outOfOrder = 0;
let gaps = 0;
let drops = 0;
let connections = 0;
const delays = [];
const replays = [];
const held = [];
for (const fan of fans) {
  replays.push(...fan.replayMs);
  held.push(...fan.heldDelays);
  const fanMissing = expected.filter((seq) => !fan.received.has(seq)).length;
  missing += fanMissing;
  duplicates += fan.duplicates;
  outOfOrder += fan.outOfOrder;
  gaps += fan.gaps;
  drops += fan.drops;
  connections += fan.connections;
  delays.push(...fan.delays);
  if (fanMissing || fan.duplicates || fan.outOfOrder) {
    console.log(`  fan ${fan.id}: missing ${fanMissing}, repeated ${fan.duplicates}, out of order ${fan.outOfOrder}`);
  }
}

// Spread: for each ball, how far apart the first and the last fan got it live (our clock only).
let worstSpread = 0;
for (const seq of expected) {
  const times = fans.map((f) => f.arrivals.get(seq)).filter((t) => t !== undefined);
  if (times.length > 1) worstSpread = Math.max(worstSpread, Math.max(...times) - Math.min(...times));
}

delays.sort((a, b) => a - b);
const late = delays.filter((d) => d > options.maxDelayMs).length;
console.log(`balls in the test: ${expected.length} (seq ${expected[0] ?? '-'} to ${endSeq})`);
console.log(`connections: ${connections} (unplanned drops: ${drops}), hello gaps: ${gaps}`);
console.log(`missing: ${missing}, repeated: ${duplicates}, out of order: ${outOfOrder}`);
console.log(
  `live delivery (arrival - bowledAt, includes clock difference with the server): ` +
  `p50 ${percentile(delays, 50)} ms, p99 ${percentile(delays, 99)} ms, max ${delays.at(-1) ?? '-'} ms, ` +
  `over ${options.maxDelayMs} ms: ${late} of ${delays.length}`
);
console.log(`worst spread between fans for one live ball: ${worstSpread} ms`);
replays.sort((a, b) => a - b);
console.log(
  `replay time (connect until the last missed ball): p50 ${percentile(replays, 50)} ms, ` +
  `slowest ${replays.at(-1) ?? '-'} ms, ${replays.length} connections`
);
held.sort((a, b) => a - b);
console.log(`balls held during a fan's own replay: ${held.length}, slowest ${held.at(-1) ?? '-'} ms (by design)`);

const failed = missing > 0 || duplicates > 0 || outOfOrder > 0 || late > 0 || expected.length === 0;
console.log(failed ? 'FAIL' : 'PASS');
process.exit(failed ? 1 : 0);
