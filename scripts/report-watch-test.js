'use strict';
// The 11 pm missing-report alert with a fake clock. Run: node scripts/report-watch-test.js (also part of npm test)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.TZ = 'Asia/Karachi';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'etx-report-'));
process.env.ADMIN_PASSWORD = 'Report-admin-pass-1';

require('../core/modules').loadAll();
const db = require('../core/db');
const settings = require('../core/settings');
const watch = require('../core/reportwatch');

let passed = 0, failed = 0;
const check = (name, cond, extra = '') => { if (cond) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${extra}`); } };
const at = (day, h, m = 0) => new Date(2027, 0, day, h, m); // January 2027: the 4th is a Monday, the 10th a Sunday
const iso = (day, h, m = 0) => at(day, h, m).toISOString();
const ymd = (day) => `2027-01-${String(day).padStart(2, '0')}`;
const dept = db.get("SELECT id FROM departments WHERE slug='ebay'").id;
const person = (name, role = 'member') => db.insert('employees', { empCode: name, name, role, status: 'active', joinDate: '2026-12-01', departmentId: dept, createdAt: iso(1, 9) }).id;
const present = (id, day, h = 14, out = 22) => db.insert('attendance', { employeeId: id, date: ymd(day), checkIn: iso(day, h), checkOut: out === null ? null : iso(day, out), createdAt: iso(day, h) });
const wrote = (id, day, created = iso(day, 18)) => db.insert('member_orders', { employeeId: id, departmentId: dept, date: ymd(day), createdAt: created, updatedAt: created });
const notes = () => db.all("SELECT * FROM notifications WHERE recipient_role='admin' AND kind='report' ORDER BY id");
const names = (r) => r.map((x) => x.name).sort().join();

console.log('Missing daily report alert');
const ali = person('Ali'), sara = person('Sara'), lead = person('Lead', 'team_leader'), head = person('Head', 'hod');
const leave = person('Onleave'), away = person('Away'), night = person('Night');
present(ali, 4); present(sara, 4); present(lead, 4); present(head, 4); present(leave, 4); present(night, 4, 21, null);
wrote(sara, 4);
db.insert('leave_requests', { employeeId: leave, leaveType: 'Casual', fromDate: ymd(4), toDate: ymd(4), days: 1, status: 'approved', createdAt: iso(1, 9) });
void away;

check('nothing is sent before 11 pm', watch.run(at(4, 22, 59)).length === 0 && notes().length === 0);
const first = watch.run(at(4, 23, 0));
check('at 11 pm: the member and the team leader who were on duty and wrote nothing (not the head, not one who wrote, not leave, not one who did not come, not a shift just started)', names(first) === 'Ali,Lead', names(first));
check('the admin gets one notification for the department, with the names', notes().length === 1 && /2 daily reports missing: eBay, 4 Jan/.test(notes()[0].title) && /Ali/.test(notes()[0].body) && /Lead \(team leader\)/.test(notes()[0].body));
check('running again does not repeat it', watch.run(at(4, 23, 5)).length === 0 && notes().length === 1);
check('the night shift is not looked at while the night is not over', watch.run(at(5, 2)).length === 0);
check('the night shift that wrote nothing is reported the next day from noon', names(watch.run(at(5, 12, 0))) === 'Night');

present(ali, 5, 21, null); present(sara, 5);
wrote(ali, 6, iso(6, 3)); // written in the small hours of the night shift
check('a night shift that writes after midnight is not reported', names(watch.run(at(5, 23))) === 'Sara' && watch.run(at(6, 12)).length === 0);

present(ali, 10);
check('nobody is reported on a weekly off', watch.run(at(10, 23)).length === 0);

present(ali, 11);
check('a night that was missed (server off) is made up the next day', names(watch.run(at(12, 13))) === 'Ali');

for (let n = 0; n < 40; n++) present(person(`A rather long employee name number ${n}`), 13);
const before = notes().length;
watch.run(at(13, 23));
const many = notes().slice(before);
check('a long list is split so that no name is cut off', many.length > 1 && many.every((x) => x.body.length <= 300) && many.map((x) => x.body).join(', ').split(', ').length === 40);

settings.set('reportWatchSince', ymd(20));
present(ali, 19);
check('days before the alert was switched on are never reported', watch.run(at(20, 13)).length === 0);
void sara; void head;

console.log(`\n${passed} passed, ${failed} failed`);
db.close();
process.exit(failed ? 1 : 0);
