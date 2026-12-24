'use strict';
const db = require('./db');
const notify = require('./notify');
const settings = require('./settings');
const { ymd, parseYmd, addDays } = require('./util');

/*
 * Every night at 11 pm (office time) the admin (and the Operations portal, which shares the admin's inbox) is told who was on duty
 * that day (checked in) but wrote nothing in Daily Reports: team members and team leaders. Nobody is reported for a weekly off or
 * a day of approved leave. One notification per department. Each person is looked at once per day.
 *  - Somebody who started a shift shortly before 11 pm and is still on it is looked at the next night instead (night shifts).
 *  - A night that was missed (the server was off) is made up the next day.
 */
const HOUR = 23;
const JUST_STARTED_MS = 5 * 3600e3;

const onLeave = (employeeId, date) => !!db.get("SELECT 1 AS x FROM leave_requests WHERE employee_id=? AND status='approved' AND from_date<=? AND to_date>=?", employeeId, date, date);
// A row of that date, or anything written during that day or the following morning (a night shift).
function wroteReport(employeeId, date) {
  const start = parseYmd(date);
  const noonAfter = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1, 12);
  return !!db.get('SELECT 1 AS x FROM member_orders WHERE employee_id=? AND (date=? OR (created_at>=? AND created_at<?)) LIMIT 1', employeeId, date, start.toISOString(), noonAfter.toISOString());
}

// Look at one date. Returns the people who are missing (and have now been reported).
function check(date, now, { deferJustStarted }) {
  if (settings.get('weeklyOff').includes(parseYmd(date).getDay())) return [];
  const rows = db.all(
    `SELECT e.id, e.name, e.role, d.name AS department_name, a.check_in, a.check_out
       FROM attendance a JOIN employees e ON e.id=a.employee_id JOIN departments d ON d.id=e.department_id
      WHERE a.date=? AND a.check_in IS NOT NULL AND e.status='active' AND e.role IN ('member','team_leader')
        AND NOT EXISTS (SELECT 1 FROM report_checks c WHERE c.date=a.date AND c.employee_id=e.id)
      ORDER BY d.sort, d.name, (e.role='team_leader') DESC, e.name`, date);
  const missing = [];
  for (const p of rows) {
    if (deferJustStarted && !p.checkOut && now - new Date(p.checkIn) < JUST_STARTED_MS) continue;
    db.run('INSERT OR IGNORE INTO report_checks(date, employee_id) VALUES (?,?)', date, p.id);
    if (!onLeave(p.id, date) && !wroteReport(p.id, date)) missing.push(p);
  }
  return missing;
}

function tell(date, missing) {
  const by = new Map();
  for (const p of missing) {
    const dept = p.departmentName.replace(/\s+department$/i, '');
    if (!by.has(dept)) by.set(dept, []);
    by.get(dept).push(p.role === 'team_leader' ? `${p.name} (team leader)` : p.name);
  }
  const day = parseYmd(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  for (const [dept, names] of by) {
    // a notification holds 300 characters: a long list goes into several
    const parts = [''];
    for (const n of names) {
      if (parts.at(-1) && parts.at(-1).length + n.length > 280) parts.push('');
      parts[parts.length - 1] += (parts.at(-1) ? ', ' : '') + n;
    }
    parts.forEach((body, i) => notify.send({ role: 'admin' }, {
      title: `${names.length} daily report${names.length === 1 ? '' : 's'} missing: ${dept}, ${day}${parts.length > 1 ? ` (${i + 1}/${parts.length})` : ''}`,
      body, link: '#/orders', kind: 'report',
    }));
  }
}

function run(now = new Date()) {
  const off = settings.get('disabledModules') || [];
  if (off.includes('orders') || off.includes('attendance')) return [];
  const today = ymd(now);
  let since = settings.get('reportWatchSince');
  if (!since) { since = today; settings.set('reportWatchSince', since); } // never report the days before this was switched on
  const out = [];
  const dates = [{ date: addDays(today, -1), deferJustStarted: false }];
  if (now.getHours() >= HOUR) dates.push({ date: today, deferJustStarted: true });
  // yesterday is made up only once its night is over (from noon on), so a night shift has had time to write
  for (const d of dates) {
    if (d.date < since || (d.date !== today && now.getHours() < 12)) continue;
    const missing = check(d.date, now, d);
    if (missing.length) { tell(d.date, missing); out.push(...missing.map((p) => ({ date: d.date, id: p.id, name: p.name }))); }
  }
  return out;
}

function startScheduler() {
  const safe = () => { try { run(); } catch (e) { console.error('[reportwatch]', e.message); } };
  safe();
  setInterval(safe, 5 * 60e3).unref();
}

module.exports = { run, startScheduler };
