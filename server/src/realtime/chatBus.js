// ChatBus: one database connection per server that LISTENs for chat notifications and hands
// each message to the hub of its match, which sends it to that server's fans.
//
// LISTEN/NOTIFY is built into Postgres: `SELECT pg_notify('chat', '...')` (in chat/store.js)
// delivers the text to every connection that ran `LISTEN chat`, when the insert commits. So
// a message posted on server A reaches fans on server B too (during a handover), without
// polling. If the connection drops, we reconnect and load the messages we missed by id.

import pg from 'pg';
import * as chatStore from '../chat/store.js';

export class ChatBus {
  constructor({ connectionString, ssl, db, hubs, log = console, retryMs = 1000 }) {
    Object.assign(this, { connectionString, ssl, db, hubs, log, retryMs });
    this.client = null;
    this.lastId = 0; // the newest message id seen
    // Ids delivered lately. After a reconnect, a message that commits between our LISTEN and
    // the catch-up read arrives twice (as a notification and in the read): send it once.
    this.recentIds = new Set();
    this.stopped = false;
    this.retryTimer = null;
  }

  async start() {
    await this.connect();
  }

  async connect() {
    if (this.stopped) return;
    const client = new pg.Client({ connectionString: this.connectionString, ssl: this.ssl });
    const lost = (reason) => {
      if (this.client !== client) return;
      this.client = null;
      this.log.error(`Chat bus: connection lost (${reason}), reconnecting`);
      client.end().catch(() => {});
      this.retryTimer = setTimeout(() => this.connect(), this.retryMs);
    };
    client.on('error', (err) => lost(err.message));
    client.on('end', () => lost('closed'));
    client.on('notification', (n) => this.deliver(JSON.parse(n.payload)));
    try {
      await client.connect();
      await client.query('LISTEN chat');
      this.client = client;
      // Messages that arrived while we were not listening (none on the first start).
      if (this.lastId > 0) {
        for (const message of await chatStore.loadAfter(this.db, Math.max(0, this.lastId - 20))) this.deliver(message);
      }
    } catch (err) {
      client.end().catch(() => {});
      this.log.error(`Chat bus: could not connect (${err.message}), retrying`);
      this.retryTimer = setTimeout(() => this.connect(), this.retryMs);
    }
  }

  deliver(message) {
    if (this.recentIds.has(message.id)) return;
    this.recentIds.add(message.id);
    if (this.recentIds.size > 500) this.recentIds.delete(this.recentIds.values().next().value); // the oldest
    if (message.id > this.lastId) this.lastId = message.id;
    this.hubs[message.matchId]?.broadcastChat(message);
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    const client = this.client;
    this.client = null;
    if (client) await client.end().catch(() => {});
  }
}
