'use strict';
const db = require('./db');

/*
 * One login, several store accounts. A client with stores on several platforms has one "main" record (it holds the login) and
 * further records linked to it (clients.parent_id): one per store, each with its own platform (department), people, sheets and
 * updates. The client signs in once and sees all of them; the chat is one for the whole group. Linking changes nothing that was
 * written: it can be undone at any time.
 */
const rootId = (clientId) => db.get('SELECT COALESCE(parent_id, id) AS id FROM clients WHERE id=?', clientId)?.id ?? clientId;

// The main record first, then the linked ones in the order they were made.
const members = (clientId) => {
  const root = rootId(clientId);
  return db.all(
    `SELECT c.id, c.parent_id, c.username, c.store_name, c.status, c.department_id, d.name AS department_name
       FROM clients c JOIN departments d ON d.id=c.department_id WHERE c.id=? OR c.parent_id=? ORDER BY (c.parent_id IS NOT NULL), c.id`, root, root);
};
const ids = (clientId) => members(clientId).map((c) => c.id);
const marks = (list) => list.map(() => '?').join(',');

// The platform of a department: "Etsy Department" reads as "Etsy".
const platform = (name) => String(name || '').replace(/\s+department$/i, '');

// What the client reads above each account: "eBay · Store name". Two with the same name are numbered.
function labels(list) {
  const out = new Map();
  const seen = new Map();
  for (const c of list) {
    const name = c.storeName ? `${platform(c.departmentName)} · ${c.storeName}` : platform(c.departmentName);
    const n = (seen.get(name) || 0) + 1;
    seen.set(name, n);
    out.set(c.id, n > 1 ? `${name} ${n}` : name);
  }
  return out;
}

module.exports = { rootId, members, ids, marks, labels, platform };
