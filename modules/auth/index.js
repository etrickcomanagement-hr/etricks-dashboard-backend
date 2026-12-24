'use strict';
const auth = require('../../core/auth');
const accounts = require('../../core/accounts');
const config = require('../../core/config');
const db = require('../../core/db');
const settings = require('../../core/settings');
const credentials = require('../../core/credentials');
const gate = require('../../core/gate');
const { HttpError, str, int, oneOf, bad } = require('../../core/util');

const cookie = (token, maxAgeSec) =>
  `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${config.secureCookies ? '; Secure' : ''}`;

function startSession(ctx, info) {
  const { token } = auth.createSession(info);
  ctx.res.setHeader('Set-Cookie', cookie(token, config.sessionHours * 3600));
  ctx.user = { role: info.role, label: info.label, departmentId: info.departmentId ?? null, employeeId: info.employeeId ?? null, clientId: info.clientId ?? null, ops: info.role === 'admin' && info.label === auth.OPS_LABEL };
}

// What the website needs to know about whoever is signed in (name, department, team).
function publicUser(u) {
  if (!u) return null;
  const out = { role: u.role, label: u.label, departmentId: u.departmentId, employeeId: u.employeeId, name: null, departmentName: null, teamId: null, teamName: null };
  if (u.role === 'admin') return { ...out, ops: !!u.ops };
  if (u.role === 'client') {
    // a client sees only their own client ID and department: never a staff name
    const c = db.get('SELECT c.username, d.name AS department_name FROM clients c JOIN departments d ON d.id=c.department_id WHERE c.id=?', u.clientId);
    return { ...out, clientId: u.clientId, username: c?.username || null, departmentName: c?.departmentName || null };
  }
  const e = db.get('SELECT e.name, e.team_id, d.name AS department_name FROM employees e JOIN departments d ON d.id=e.department_id WHERE e.id=?', u.employeeId);
  if (!e) return out;
  out.name = e.name;
  out.departmentName = e.departmentName;
  // A leader's team is the one they lead; a member's is the one they belong to.
  const team = u.role === 'leader'
    ? db.get('SELECT id, name FROM teams WHERE leader_employee_id=? ORDER BY id LIMIT 1', u.employeeId)
    : u.role === 'member' && e.teamId ? db.get('SELECT id, name FROM teams WHERE id=?', e.teamId) : null;
  if (team) { out.teamId = team.id; out.teamName = team.name; }
  return out;
}

function activeDepartment(id) {
  const dept = db.get('SELECT * FROM departments WHERE id=? AND active=1', id);
  if (!dept) throw new HttpError(404, 'Department not found');
  return dept;
}

const DUMMY_HASH = auth.hashSecret('not-a-real-client-password');

const LABELS = {
  hod: (name) => `${name} (Head of Department)`,
  leader: (name) => `${name} (Team Leader)`,
  member: (name) => name,
};

module.exports = {
  id: 'auth',
  name: 'Sign-in & Security',
  description: 'Sign-in for the admin, heads of department, team leaders and members; sessions and brute-force protection.',
  core: true,
  ui: false, // no screens of its own: sign-in is part of the website shell
  order: 5,

  seed() {
    if (settings.get('adminHash')) return;
    // ADMIN_PASSWORD lets a hosted deployment (Railway, Render, a server) start with a password you chose.
    const fromEnv = process.env.ADMIN_PASSWORD;
    if (fromEnv && fromEnv.length >= 8) {
      settings.set('adminHash', auth.hashSecret(fromEnv));
      console.log('[seed] Admin password set from the ADMIN_PASSWORD variable.');
      return;
    }
    const pw = auth.generatePassword();
    settings.set('adminHash', auth.hashSecret(pw));
    credentials.append(`ADMIN PORTAL password : ${pw}`);
    console.log(`[seed] First start: generated ADMIN password (shown once, change it in the Admin portal): ${pw}`);
  },

  routes(m) {
    // One call tells the website who is signed in and, for a signed-in person, the settings and modules (saves round trips).
    m.get('/api/auth/me', (ctx) => {
      const out = { user: publicUser(ctx.user), companyName: settings.get('companyName'), gate: { required: gate.enabled(), passed: !!ctx.user || gate.passed(ctx.req) } };
      if (ctx.user) {
        const s = settings.all();
        // a client gets only what their portal needs
        out.settings = ctx.user.role === 'client' ? { companyName: s.companyName, currency: s.currency }
          : { companyName: s.companyName, currency: s.currency, weeklyOff: s.weeklyOff, leaveTypes: s.leaveTypes, expenseCategories: s.expenseCategories, scoreWeights: s.scoreWeights };
        out.modules = require('../../core/modules').describe();
      }
      return out;
    });

    // ---- the website access password ----
    m.get('/api/gate', (ctx) => ({ required: gate.enabled(), passed: gate.passed(ctx.req) }));
    m.post('/api/gate', (ctx) => {
      if (!gate.enabled()) return { ok: true };
      const key = `gate|${ctx.ip}`;
      auth.throttle.check(key);
      if (!gate.check(ctx.body.password)) { auth.throttle.fail(key); ctx.audit('gate_failed', 'gate', null, null); throw new HttpError(401, 'Incorrect access password'); }
      auth.throttle.ok(key);
      ctx.res.setHeader('Set-Cookie', gate.cookieHeader(config.secureCookies));
      return { ok: true };
    });
    m.get('/api/gate/status', { roles: ['admin'] }, () => gate.status());
    // Passwords that belong to the real admin only: the Operations portal has every other power of the admin but cannot change these.
    const adminOnly = (ctx) => { if (ctx.user.ops) throw new HttpError(403, 'Only the admin can do this'); };
    m.put('/api/gate', { roles: ['admin'] }, (ctx) => {
      adminOnly(ctx);
      gate.set(accounts.validatePassword(ctx.body.password, 'Access password'));
      ctx.res.setHeader('Set-Cookie', gate.cookieHeader(config.secureCookies)); // the admin's own browser keeps working
      ctx.audit('gate_changed', 'gate', null, null);
      return gate.status();
    });
    m.del('/api/gate', { roles: ['admin'] }, (ctx) => {
      adminOnly(ctx);
      gate.clear();
      ctx.audit('gate_removed', 'gate', null, null);
      return gate.status();
    });

    m.get('/api/public/departments', () =>
      db.all('SELECT id, name, slug, color FROM departments WHERE active=1 ORDER BY sort, name'));

    // Team members: step 1 - the team's member password opens the list of that team's names.
    m.post('/api/auth/members', async (ctx) => {
      const deptId = int(ctx.body.departmentId, 'Department', { required: true });
      const key = `members|${ctx.ip}|${deptId}`;
      auth.throttle.check(key);
      activeDepartment(deptId);
      const team = await accounts.findTeamByPasswordAsync(deptId, String(ctx.body.password || ''));
      if (!team) {
        auth.throttle.fail(key);
        throw new HttpError(401, 'Incorrect password');
      }
      auth.throttle.ok(key);
      return {
        team: { id: team.id, name: team.name },
        members: db.all("SELECT id, emp_code, name FROM employees WHERE team_id=? AND role='member' AND status='active' ORDER BY name", team.id),
      };
    });

    m.post('/api/auth/login', async (ctx) => {
      const portal = oneOf(ctx.body.portal, 'Portal', ['admin', 'ops', 'hod', 'leader', 'member', 'client'], { required: true });
      const password = String(ctx.body.password || '');
      if (!password) throw bad('Password is required');
      const deptId = portal === 'admin' || portal === 'ops' ? 0 : int(ctx.body.departmentId, 'Department', { required: true });
      const key = `login|${ctx.ip}|${portal}|${deptId}`;
      auth.throttle.check(key);
      const denied = (msg = 'Incorrect password') => {
        auth.throttle.fail(key);
        ctx.user = null;
        ctx.audit('login_failed', 'portal', null, `${portal} portal${deptId ? ` (dept ${deptId})` : ''}`, deptId || null);
        throw new HttpError(401, msg);
      };

      if (portal === 'admin') {
        if (!(await auth.verifySecretAsync(password, settings.get('adminHash')))) denied();
        auth.throttle.ok(key);
        startSession(ctx, { role: 'admin', label: 'Administrator' });
        ctx.audit('login', 'portal', null, 'Admin portal');
        return { user: publicUser(ctx.user) };
      }

      // The Operations portal: a second door to the same powers as the admin, with its own password that only the admin sets.
      if (portal === 'ops') {
        const hash = settings.get('opsHash');
        if (!hash) throw new HttpError(403, 'The Operations portal is not switched on. The admin sets its password in Settings.');
        if (!(await auth.verifySecretAsync(password, hash))) denied();
        auth.throttle.ok(key);
        startSession(ctx, { role: 'admin', label: auth.OPS_LABEL });
        ctx.audit('login', 'portal', null, 'Operations portal');
        return { user: publicUser(ctx.user) };
      }

      activeDepartment(deptId);

      // Client of the company: the client ID the admin assigned + the password the admin set.
      if (portal === 'client') {
        const username = String(ctx.body.username || '').trim().slice(0, 40);
        if (!username) throw bad('Client ID is required');
        const ckey = `${key}|${username.toLowerCase()}`;
        auth.throttle.check(ckey);
        // Only a main login signs in (an account under it never does). A client with stores on several platforms may use the card
        // of any of those departments.
        const c = db.get('SELECT * FROM clients WHERE username=? AND parent_id IS NULL AND (department_id=? OR EXISTS (SELECT 1 FROM clients a WHERE a.parent_id=clients.id AND a.department_id=? AND a.status=\'active\'))', username, deptId, deptId);
        // always do the same amount of work, so a wrong ID cannot be told apart from a wrong password
        const ok = (await auth.verifySecretAsync(password, c ? c.passwordHash : DUMMY_HASH)) && !!c && c.status === 'active';
        if (!ok) { auth.throttle.fail(ckey); denied('Incorrect client ID or password'); }
        auth.throttle.ok(ckey); auth.throttle.ok(key);
        db.update('clients', c.id, { lastLoginAt: new Date().toISOString() });
        startSession(ctx, { role: 'client', departmentId: c.departmentId, clientId: c.id, label: `Client ${c.username}` });
        ctx.audit('login', 'portal', c.id, `Client portal (${c.username})`, c.departmentId);
        return { user: publicUser(ctx.user) };
      }

      // Head of department / team leader: one password each; the password tells us who is signing in.
      if (portal === 'hod' || portal === 'leader') {
        const person = await accounts.findEmployeeByPasswordAsync(deptId, portal === 'hod' ? 'hod' : 'team_leader', password);
        if (!person) denied();
        auth.throttle.ok(key);
        startSession(ctx, { role: portal, departmentId: deptId, employeeId: person.id, label: LABELS[portal](person.name) });
        ctx.audit('login', 'portal', person.id, portal === 'hod' ? 'Head of department portal' : 'Team leader portal', deptId);
        return { user: publicUser(ctx.user) };
      }

      // Member: the team's member password (it identifies the team) + the person's own PIN.
      const team = await accounts.findTeamByPasswordAsync(deptId, password);
      if (!team) denied();
      const employeeId = int(ctx.body.employeeId, 'Employee', { required: true });
      const pinKey = `pin|${ctx.ip}|${employeeId}`;
      auth.throttle.check(pinKey);
      const emp = db.get("SELECT * FROM employees WHERE id=? AND team_id=? AND role='member' AND status='active'", employeeId, team.id);
      if (!emp || !(await auth.verifySecretAsync(String(ctx.body.pin || ''), emp.pinHash))) {
        auth.throttle.fail(pinKey);
        denied('Incorrect PIN');
      }
      auth.throttle.ok(key);
      auth.throttle.ok(pinKey);
      startSession(ctx, { role: 'member', departmentId: deptId, employeeId: emp.id, label: LABELS.member(emp.name) });
      ctx.audit('login', 'portal', emp.id, 'Member portal', deptId);
      return { user: publicUser(ctx.user) };
    });

    m.post('/api/auth/logout', { roles: ['admin', 'hod', 'leader', 'member', 'client'] }, (ctx) => {
      ctx.audit('logout', 'portal', null, null);
      auth.destroySession(ctx.user.tokenHash);
      ctx.res.setHeader('Set-Cookie', cookie('', 0));
      return { ok: true };
    });

    m.put('/api/auth/admin-password', { roles: ['admin'] }, (ctx) => {
      adminOnly(ctx);
      const next = str(ctx.body.newPassword, 'New password', { required: true, max: 100 });
      if (next.length < 8) throw bad('Password must be at least 8 characters');
      if (!auth.verifySecret(String(ctx.body.currentPassword || ''), settings.get('adminHash'))) throw new HttpError(401, 'Current password is incorrect');
      settings.set('adminHash', auth.hashSecret(next));
      ctx.audit('password_changed', 'portal', null, 'Admin password changed');
      return { ok: true };
    });

    // ---- the Operations portal password: set, changed and switched off by the admin alone ----
    m.get('/api/ops', { roles: ['admin'] }, (ctx) => { adminOnly(ctx); return { enabled: !!settings.get('opsHash'), setAt: settings.get('opsSetAt') || null }; });
    m.put('/api/ops', { roles: ['admin'] }, async (ctx) => {
      adminOnly(ctx);
      const pw = accounts.validatePassword(ctx.body.password, 'Operations password');
      if (await auth.verifySecretAsync(pw, settings.get('adminHash'))) throw bad('The Operations password must be different from the admin password');
      settings.set('opsHash', auth.hashSecret(pw));
      settings.set('opsSetAt', new Date().toISOString());
      db.run("DELETE FROM sessions WHERE role='admin' AND label=?", auth.OPS_LABEL); // whoever was signed in with the old password is signed out
      ctx.audit('ops_password_changed', 'portal', null, 'Operations portal password set');
      return { enabled: true, setAt: settings.get('opsSetAt') };
    });
    m.del('/api/ops', { roles: ['admin'] }, (ctx) => {
      adminOnly(ctx);
      settings.set('opsHash', '');
      settings.set('opsSetAt', null);
      db.run("DELETE FROM sessions WHERE role='admin' AND label=?", auth.OPS_LABEL);
      ctx.audit('ops_portal_off', 'portal', null, 'Operations portal switched off');
      return { enabled: false, setAt: null };
    });
  },
};
