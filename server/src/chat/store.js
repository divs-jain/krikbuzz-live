// Chat messages in the database. Saving a message also sends a Postgres notification
// (pg_notify) with it, delivered when the insert commits to every server that LISTENs
// (see realtime/chatBus.js). That is how a message reaches fans on every server.

const KEEP = 500; // messages kept per match

export async function saveMessage(db, matchId, userId, text) {
  const result = await db.query(
    `WITH m AS (
       INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3)
       RETURNING id, match_id, text, created_at
     )
     SELECT m.id, m.text, m.created_at, u.name,
            pg_notify('chat', json_build_object(
              'type', 'chat', 'id', m.id, 'matchId', m.match_id, 'name', u.name,
              'text', m.text, 'createdAt', m.created_at)::text)
     FROM m, users u WHERE u.id = $2`,
    [matchId, userId, text]
  );
  const row = result.rows[0];
  if (row.id % 50 === 0) await deleteOld(db, matchId); // now and then, not on every message
  return publicMessage(row);
}

function publicMessage(row) {
  return { id: row.id, name: row.name, text: row.text, createdAt: row.created_at };
}

export async function deleteOld(db, matchId) {
  await db.query(
    `DELETE FROM chat_messages WHERE match_id = $1 AND id <= (
       SELECT id FROM chat_messages WHERE match_id = $1 ORDER BY id DESC OFFSET $2 LIMIT 1)`,
    [matchId, KEEP]
  );
}

// The latest messages, oldest first.
export async function loadRecent(db, matchId, limit = 50) {
  const result = await db.query(
    `SELECT * FROM (
       SELECT c.id, c.text, c.created_at, u.name FROM chat_messages c JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT $2) recent
     ORDER BY id`,
    [matchId, limit]
  );
  return result.rows.map(publicMessage);
}

// Messages after an id (all matches): used to catch up after the LISTEN connection dropped.
export async function loadAfter(db, afterId) {
  const result = await db.query(
    `SELECT c.id, c.match_id, c.text, c.created_at, u.name FROM chat_messages c
     JOIN users u ON u.id = c.user_id WHERE c.id > $1 ORDER BY c.id LIMIT 200`,
    [afterId]
  );
  return result.rows.map((r) => ({ type: 'chat', matchId: r.match_id, ...publicMessage(r) }));
}
