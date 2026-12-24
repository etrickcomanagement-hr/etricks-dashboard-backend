# eTricks Hub: handoff for the next Claude

Read this file before changing anything. It explains what eTricks Hub is, where the code and servers are, how the code is built, how to test and deploy, and how the owner likes to work. Written 2 Dec 2026 by the Claude that built and ran the project up to now.

---

## 0. The owner and how to work with them

- The owner writes in **Roman Urdu / Hinglish**. Reply in the same style: short, simple, no jargon. Code, commits and the app's interface text stay in **English**.
- They want careful, bug-free work done "as a professional". Before a change, restate what you understood. If anything is unclear, ask with clear options (multiple choice), then build.
- **The workflow they expect, every time:**
  1. Understand the request. Ask questions only if something is really unclear.
  2. Build it **locally**, add automated checks to `scripts/smoke-test.js`, and run `npm test`. Everything must pass.
  3. Tell them in Roman Urdu what changed and what was tested.
  4. **Deploy only after they say so explicitly** (usually "Yes, go live"). Never deploy on your own.
  5. Afterwards they often ask "iski guide banao": write a Roman Urdu guide for that feature as an HTML page (private Artifact), for the admin and the staff.
- **Never type passwords** into live sites (DigitalOcean, Vercel, GitHub, the admin portal). The owner signs in. They never share the admin password, and you should not ask for it.
- **Anything that costs money** (droplet size, load balancer, paid backups...): say the price and get a yes first. Earlier they declined a $12/month load balancer and chose free DigitalOcean uptime alerts plus daily droplet backups ($1.80/month).
- Never delete live data and never restore a backup without an explicit yes.

---

## 1. What eTricks Hub is

An internal management system for **eTricks**, an e-commerce company with 6 departments (eBay, TikTok Shop, Etsy, Walmart, Shopify, Amazon). Staff run stores for clients. The system covers people, attendance, leave, tasks, daily sales sheets, finance, salaries, complaints, and a **client portal** where the company's clients see their sales and chat with the team.

### Portals (roles)

| Portal | Role in code | Password | What they do |
|---|---|---|---|
| Admin | `admin` | one admin password | Everything. Adds heads of department. **Only the admin sees and decides leave requests.** Company finance, backups, settings, activity log, clients. |
| **Operations** | `admin` with `label = 'Operations'` (`user.ops === true`) | its own password, set/changed/switched off **only by the real admin** (Settings → Operations portal) | Every admin power. It **cannot** change the admin password, the website access password or its own password. Logged as "Operations". |
| Head of Department | `hod` | set by the admin | Everything of their department: teams (max **10** per department), team leaders and their passwords, members, attendance approval, tasks, finance, salaries. |
| Team Leader | `leader` (employee role `team_leader`) | set by the head or admin | Only their own team. |
| Team Member | `member` | the **team's** member password + a personal 6-digit PIN | Own attendance, leave, tasks, daily sheet, salary, complaints. |
| Client | `client` | client ID + password, set by the admin | Client portal (below). |

Optional **website access password** (Settings): every visitor must type it before seeing anything. Server-enforced (`core/gate.js`). Forgotten: `DATA_DIR=/var/lib/etricks node scripts/gate.js off` on the server.

### Main features (current behaviour; keep it working)

- **Clients** (`modules/clients`, `public/modules/clients.js`): the admin creates a client (ID, password, department, team, currency **AUD/USD/GBP**, private details). The admin picks the people who work for the client: **any leader or member of any department** (filter + search). A person can serve at most **30 clients**.
- **Store accounts** (`core/clientgroup.js`): one login, several stores. A linked record has `clients.parent_id` (its platform is its department, `store_name` is what the client reads) and never signs in by itself. Admin: **+ Account**, **Join**, **Separate**. In the portal the sections are then the stores (not "Account N"); the chat is one for the group (read by all group ids, written to the root). Anything new that touches client data must consider the group.
- **Client portal:** one login. Every person who works for the client has a fixed section, **"Account 1, Account 2..."**, numbered by when they first wrote. The client never sees staff names; it sees "eTricks". Pages:
  1. **Sales**: an "All accounts" tab plus one tab per account. It shows Client Updates converted to the client's currency using the exchange rates in Settings.
  2. **Chat & Inquiry**: one shared chat. Everybody chosen for the client, the head and the admin can write. There is no chat owner. Pictures (JPEG/PNG/GIF/WebP, ≤4 MB) and voice notes (≤3 min) are stored inside the DB.
  3. **Alerts**: urgent messages (OTP and so on) that trigger loud notifications. Their text is never put in notifications or logs.
  4. **Daily Sheet**: a copy of the member's sheet, sent with "Update client". There is one tab per account.
- **Daily Reports (sheet):** fixed columns SR#, Date, Order Id, Customer Details, Qty, Supplier Order No, You Earned, Ali Exp Price, Net Profit, ROI %, Comments, Refunds, Note about orders, Currency, plus up to 6 custom columns per member. There is one sheet per client. Cells accept formulas such as `=12*3.5+4`, and a pasted Google Sheet is accepted. **The client sees it only after "Update client".**
- **Missing daily report alert** (`core/reportwatch.js`): at 11 pm the admin inbox (admin + Operations) is told which members / team leaders checked in that day and wrote nothing in Daily Reports, one notification per department. Weekly off and approved leave excluded; a shift that just started is looked at the next day. Tests: `scripts/report-watch-test.js`.
- **Client Updates** (old Sales page) restored. Each update has its own currency.
- **Attendance:** check-in/out and breaks, up to 4 sessions a day. Members are approved by their leader or head. Leaders and heads are auto-approved.
- **Leave:** requests from members, leaders and heads. **Only the admin sees and decides them.**
- **Tasks** with approval, work logs, **complaints** (private), **transfers** that keep history, **salaries** (fixed / % of profit / both), **company finance**, **custom fields**, **activity log**, **Web Push notifications**.
- **Backups**, all in `core/backup.js`:
  - Daily safety copy at `/var/lib/etricks/backups/*.db`. The newest 30 are kept (`BACKUP_KEEP`).
  - **Full backup** every 30 days, in `backups/full/`, table `full_backups`. The admin gets a notification and a yellow bar. **It is deleted automatically if not downloaded within 7 days**, with reminders 3 days and 1 day before. A copy can only be deleted from the server after it has been downloaded. The newest 3 downloaded copies are kept. Each copy shows its SHA-256. Environment variables: `FULL_BACKUP_DAYS`=30, `FULL_BACKUP_GRACE_DAYS`=7, `FULL_BACKUP_KEEP`=3. An hourly `maintain()` runs it. The first automatic one was due around 8 Dec 2026.
  - DigitalOcean automated droplet backups: daily, 7 kept, $1.80/month.
- **Reliability work (done):** scrypt password checks run on a worker thread, with one-lookup password tags (`password_tags` table plus the key file `.login-key` in the data dir). SQLite runs WAL with `synchronous=NORMAL`. The server stops politely, keeps connections alive, and slow requests (>0.7 s) are logged as `[slow]`. `/api/metrics` and Settings → **Server health** show the numbers. The front end retries reads, applies time limits, shows a weak-connection bar and a "Try again" button, and reports browser errors to `/api/public/client-error`. **No load balancer:** there is one SQLite file, and the load test passes easily (100 staff + 80 clients).

---

## 2. Where everything is

| Thing | Where |
|---|---|
| Backend code | GitHub `etrickcomanagement-hr/etricks-dashboard-backend`, branch `main` (latest known commit `5ab98a7`) |
| Website code | GitHub `etrickcomanagement-hr/etricks-dashboard`, branch `main` (latest known commit `6fa421f`) |
| Website hosting | **Vercel**, project `etricks-dashboard`, https://etricks-dashboard.vercel.app. It auto-deploys on every push to `main`. |
| Server | **DigitalOcean droplet `etricks-backend`**, Ubuntu, IP `168.144.138.155`, HTTPS at `https://168-144-138-155.sslip.io` (Caddy) |
| How they connect | `vercel.json` rewrites `/api/*` to the droplet. The browser only talks to the Vercel address, so cookies are first-party and no CORS is needed. |
| App on the server | `/opt/etricks/app` (git clone of the backend repo, owned by user `etricks`) |
| Service | systemd `etricks` (`node --no-warnings server.js`, listens on `127.0.0.1:3000`). Drop-in `/etc/systemd/system/etricks.service.d/steady.conf`. |
| Config / secrets | `/etc/etricks.env` (mode 600): `ADMIN_PASSWORD`, `DATA_DIR=/var/lib/etricks`, `SECURE_COOKIES=1`, `TRUST_PROXY=1`, `TZ=Asia/Karachi`, `VAPID_SUBJECT`, ... **Never print or copy its values.** |
| Data | `/var/lib/etricks/etricks.db` (+ `-wal`), `backups/`, `backups/full/`, `.login-key`, VAPID keys |
| Watchdog | `etricks-watchdog.timer` checks `/api/health` every minute and restarts the service after 2 failures (`journalctl -t etricks-watchdog`) |
| Monitoring | DigitalOcean Uptime check on the health URL, with email alerts |
| Logs | `journalctl -u etricks -n 100`, slow requests `journalctl -u etricks \| grep '\[slow\]'` |

The original combined working folder (backend + `public/` website + `dev-tools/` guides + a long README) was in a temporary session folder and **may no longer exist**. **GitHub is the source of truth.** The long README is not in either repo; section 1 of this file replaces it.

---

## 3. How the code is built

**No npm dependencies, no build step, no framework.** Node.js **≥ 22.13** (built-in `node:sqlite`); developed with Node 24. Plain JS in the browser.

### Backend (`etricks-dashboard-backend`)

```
server.js            starts http server, loads modules, scheduler for backups
core/
  config.js          env vars → settings (PORT, HOST, DATA_DIR, BACKUP_KEEP, FULL_BACKUP_*, SESSION_HOURS, TZ...)
  db.js              node:sqlite DatabaseSync wrapper: all/get/run/tx/insert/update, camelCase rows
  http.js            tiny router: add(method, pattern, {roles}, handler); builds ctx; security headers; static files if public/ exists
  modules.js         loads modules/*/index.js, runs migrations, registers routes; CORE_MIGRATIONS (sessions, log, notifications, push, password_tags)
  auth.js            scrypt hashing (worker thread: verifySecretAsync), sessions (hashed random tokens, HttpOnly SameSite=Strict cookie), tagOf, OPS_LABEL, throttle
  scope.js           who may see / manage whom: canSee, canManage, canApprovePunch, scopeTeam, assertSee, assertManage
  backup.js          daily copies + full backups (create/list/createFull/listFull/removeFull/markDownloaded/maintain/startScheduler)
  notify.js          in-app + Web Push notifications (send, toSuperiors, toHead, toAdmin...)
  settings.js        key/value settings with DEFAULTS (get/set/all)
  util.js            HttpError, bad(), validators: str, int, num, oneOf, date, time, range; today, addDays...
  audit.js           activity log (ctx.audit(action, entity, id, details))
  gate.js            website access password
  metrics.js         request timings for /api/metrics
  currency.js, clientaccounts.js ("Account N" numbering), attachments.js, people.js, accounts.js (password rules), pay.js, credentials.js, customfields.js, webpush.js, pushcrypto.js
modules/<id>/index.js   attendance auth clients companyfinance complaints customfields employees finance leave orders org reports salaries system tasks transfers
scripts/
  smoke-test.js      end-to-end API test on a throw-away DB (≈653 checks)
  backup-cycle-test.js  full-backup lifecycle with a fake clock (16 checks)
  load-test.js       node scripts/load-test.js --staff 100 --clients 80 --seconds 40
  ops-harden.sh      server hardening (Caddy retry 12 s, watchdog, etricks-update helper). Already run; safe to run again.
  gate.js            switch the website access password off from the shell
digitalocean-setup.sh   first-time droplet setup (already done)
```

**Module contract** (`modules/<id>/index.js`):

```js
module.exports = {
  id: 'leave', name: 'Leave Management', description: '...', order: 40,
  migrations: [ `CREATE TABLE ...`, /* or */ (db) => { ... } ],   // APPEND ONLY. Never edit or reorder an existing entry: each runs once per DB, tracked in schema_migrations(module, version).
  routes(m) {
    m.get('/api/leave', { roles: ['admin', 'hod', 'leader', 'member'] }, (ctx) => { ... return json; });
    // m.post / m.put / m.patch / m.del. Handlers may be async. Throw HttpError(status, msg) or bad(msg) for 400.
  },
  seed() { /* optional, idempotent */ },
};
```

`ctx` holds: `user` ({role, departmentId, employeeId, clientId, label, ops}), `body`, `query`, `params`, `ip`, `scopeDept()`, `assertDept()`, the scope helpers (`canSee`, `canManage`, `assertManage`, `scopeTeam`, `myTeamId`, `rolesCsv`), `audit()`, `csv()`, `raw()`.
**Every permission is checked on the server.** Never rely on hiding a button. Remember that Operations is also `role === 'admin'`; use `ctx.user.ops` where only the real admin is allowed.

### Website (`etricks-dashboard`)

```
index.html          loads css/app.css, js/core.js, js/app.js with ?v=<version>; <html data-v="<version>">
js/core.js          window.Etricks (E): html`` tagged template (auto-escape), E.api/get/post/put/del (retries, time limits), E.modal, E.confirm,
                    E.toast, E.table, E.field, E.readForm, E.fmt.*, E.badge, E.stat, E.pageHead, E.cached/E.bust, E.page(...) registration
js/app.js           landing page, portal sign-in (incl. Operations), shell, sidebar, router, loads modules/<id>.js for every enabled backend module
modules/<id>.js     the screens of each backend module (clients.js is the biggest: admin list, staff picker, chat, client portal)
css/app.css         one stylesheet. Brand: black + lime (#a8ff5a)
sw.js               service worker for Web Push (served no-cache)
vercel.json         /api rewrite to the droplet, security headers, CSP, caching
img/                logo, admin photos, department logos (img/depts/*.svg)
```

**Two rules you must not break:**
1. **Cache-busting.** `/js`, `/css` and `/modules` are cached for **one year (immutable)**. After changing any of those files, change the version in `index.html`: the `?v=` on the css and both js tags **and** `data-v="..."` on `<html>`, all to the same new value (e.g. a short hash or date). `app.js` uses `data-v` for the module scripts. If you forget, users keep the old code.
2. **CSP** (in `vercel.json`): `script-src 'self'`, so no inline scripts and no CDN scripts. Inline styles are allowed. Images and media are allowed from `self`, `data:` and `blob:`. `connect-src 'self'`.

Always escape user text. Use the `html` template; only `E.raw()` skips escaping, so use it only for trusted markup.

---

## 4. Working locally

```bash
git clone https://github.com/etrickcomanagement-hr/etricks-dashboard-backend etricks
git clone https://github.com/etrickcomanagement-hr/etricks-dashboard etricks/public   # the server serves ./public if it exists
echo "public/" >> etricks/.git/info/exclude
cd etricks
npm start      # http://127.0.0.1:3000. On the first start the admin password is written to data/initial-credentials.txt (or set ADMIN_PASSWORD)
npm test       # smoke test + backup cycle test on throw-away databases. Must end with 0 failed.
```

- Add checks to `scripts/smoke-test.js` for every new feature and every bug fix. Follow the style there: `check('what it proves', condition)`, using clients per role from `client()`.
- **Watch out in tests:** 6 wrong passwords lock that portal for 10 minutes (throttle by IP + portal). Tests that try wrong passwords on purpose can lock out later logins, so use a different portal or department, or order the checks carefully.
- For UI changes, open the page in a browser and click through as each affected role: admin, Operations, head, leader, member, client. Check that the browser console shows no errors.
- Files use LF or CRLF; keep whatever a file already uses.

---

## 5. Deploying (only after the owner says "go live")

1. **Backend:** commit and push to `main` of `etricks-dashboard-backend`. Then on the droplet (the owner opens the DigitalOcean web console, Droplet → Access → Launch Droplet Console, as root) run:
   ```bash
   etricks-update
   ```
   It pulls, restarts, and waits until `/api/health` answers ("answering again after about N seconds"). Caddy holds requests for up to 12 s during the restart, so users do not see a 502. Check with `curl -s http://127.0.0.1:3000/api/health` and `journalctl -u etricks -n 30`. Migrations run automatically on start.
2. **Website:** bump the `?v=` / `data-v` version in `index.html`, commit, and push to `main` of `etricks-dashboard`. Vercel deploys within about a minute.
3. Order: deploy the **backend first** when the website needs new API routes. Keep API changes backwards compatible so the old website still works during the minute between the two deploys.
4. Verify live: https://etricks-dashboard.vercel.app/api/health and a quick click-through. Then tell the owner what is live.
5. Commit messages: short English sentence describing the change (see `git log`).

Some automated safety layers refuse commands typed into the live server console (for example reading the production database). Do not try to get around that. Ask the owner to run the command, or work from the code.

---

## 6. Ideas and decisions already settled (don't reopen without the owner)

- No load balancer. The next steps for growth would be a bigger droplet, then PostgreSQL.
- Leave requests are decided only by the admin. Heads and leaders don't see them.
- Clients see "eTricks" and never staff names. Staff are shown to clients as "Account N".
- Chats have no owner. Everybody on the client, the head and the admin can write.
- The old "sales from sheet" idea was reverted. Client Updates are kept separate from the Daily Sheet.
- Max 10 teams per department, max 30 clients per person.
- The Operations portal password is set only by the admin and must differ from the admin password.

## 7. Guides already written for the owner (Roman Urdu, private claude.ai artifacts)

Sheet update, full backup + leave, chat pictures/voice, currency, "Account N" client portal, any-department staff, and the complete backup guide (https://claude.ai/artifact/8LPXxtuDCwJ7G15AKi8HQD). The owner may ask for one about the **Operations portal** next. Its key points: Settings → Operations portal → "Set the Operations password" (admin only); the landing page has an "Operations portal" button; changing the password or switching it off signs out whoever is inside.
