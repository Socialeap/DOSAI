import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function createInbox(db) {
  db.exec(`CREATE TABLE lead_delivery (
    task TEXT PRIMARY KEY CHECK(task IN ('review', 'test')),
    delivery_id TEXT NOT NULL UNIQUE,
    result_digest TEXT NOT NULL,
    acknowledged_generation TEXT
  ) STRICT;`);
}

// One attempt per project and assignment. A fresh project has a new session ID
// even when its profiles, event order and synthetic answers are identical.
function identity(team, events, receipts, result) {
  const receipt = receipts.find(entry => entry.task === result.task);
  if (!receipt || !/^[a-f0-9]{32}$/.test(team.session_id)) throw new Error('Missing delivery scope.');
  const assignment = events[receipt.assignmentSequence - 1];
  const resultDigest = digest(result);
  const deliveryId = digest(['lead-delivery-v1', team.session_id, team.configuration_digest,
    assignment, receipt, resultDigest, team.lead]);
  return { deliveryId, resultDigest };
}

export function addDelivery(db, current, task) {
  const team = db.prepare('SELECT session_id, configuration_digest, lead FROM team WHERE id = 1').get();
  const { sequence, actor, note } = db.prepare("SELECT sequence, actor, note FROM event WHERE task = ? AND type = 'result'").get(task);
  const result = { sequence, type: 'result', task, from: actor, to: team.lead, text: note };
  const { deliveryId, resultDigest } = identity(team, current.events, current.contextReceipts, result);
  db.prepare('INSERT INTO lead_delivery (task, delivery_id, result_digest) VALUES (?, ?, ?)').run(task, deliveryId, resultDigest);
}

export function readInbox(db, team, events, receipts) {
  const rows = db.prepare(`SELECT task, delivery_id, result_digest, acknowledged_generation
    FROM lead_delivery LIMIT 3`).all();
  const results = events.filter(event => event.type === 'result');
  if (rows.length !== results.length) throw new Error('Incomplete lead inbox.');
  const items = results.map(result => {
    const row = rows.find(entry => entry.task === result.task);
    const { deliveryId, resultDigest } = identity(team, events, receipts, result);
    if (row?.delivery_id !== deliveryId || row.result_digest !== resultDigest ||
        (row.acknowledged_generation !== null && (results.length !== 2 ||
          !/^[a-f0-9]{32}$/.test(row.acknowledged_generation)))) {
      throw new Error('Invalid saved lead delivery.');
    }
    return {
      task: result.task, reviewer: result.from, note: result.text, deliveryId, resultDigest,
      acknowledged: row.acknowledged_generation !== null,
    };
  });
  return { items, pending: items.filter(item => !item.acknowledged).length };
}
