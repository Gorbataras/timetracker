const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
let proc, dir;

async function call(method, url, body) {
  const res = await fetch(BASE + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-'));
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, DATA_DIR: dir, TZ: 'America/Los_Angeles', NODE_NO_WARNINGS: '1' }, stdio: 'inherit',
  });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/api/timer'); return; } catch { await new Promise(r => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});
after(() => { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

test('projects default to $35/hour', async () => {
  const r = await call('POST', '/api/projects', { name: 'Acme social' });
  assert.equal(r.status, 201);
  assert.equal(r.data.rate, 35);
});

test('timer start, stop, adjust, and CSV export', async () => {
  const { data: [project] } = await call('GET', '/api/projects');
  const start = await call('POST', '/api/timer/start', { project_id: project.id, label: 'drive' });
  assert.equal(start.status, 201);
  assert.equal((await call('POST', '/api/timer/start', { project_id: project.id, label: 'drive' })).status, 409);
  assert.equal((await call('GET', '/api/timer')).data.running.id, start.data.id);

  const stop = await call('POST', '/api/timer/stop');
  assert.equal(stop.status, 200);
  assert.ok(stop.data.end_at > stop.data.start_at);
  assert.equal((await call('GET', '/api/timer')).data.running, null);

  // adjust to exactly 1.5 hours
  const s = new Date('2026-12-08T09:00:00-08:00').getTime();
  const patched = await call('PATCH', `/api/entries/${stop.data.id}`, { start_at: s, end_at: s + 5400000, note: 'Drive to site, "north" lot' });
  assert.equal(patched.status, 200);

  await call('POST', '/api/entries', { project_id: project.id, label: 'edit', start_at: s + 7200000, end_at: s + 7200000 + 3600000 });
  assert.equal((await call('POST', '/api/entries', { project_id: project.id, label: 'edit', start_at: s, end_at: s })).status, 400);
  assert.equal((await call('POST', '/api/entries', { project_id: project.id, label: 'nap', start_at: s, end_at: s + 1 })).status, 400);

  const day = new Date('2026-12-08T00:00:00-08:00').getTime();
  const csv = await call('GET', `/api/export.csv?project_id=${project.id}&from=${day}&to=${day + 86400000}`);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-disposition'), /Acme-social_2026-12-08_to_2026-12-08\.csv/);
  const lines = csv.data.trim().split('\r\n');
  assert.equal(lines[0], 'Date,Start,End,Type,Hours,Rate,Amount,Note');
  assert.equal(lines[1], '2026-12-08,09:00,10:30,Drive,1.50,35.00,52.50,"Drive to site, ""north"" lot"');
  assert.equal(lines[2], '2026-12-08,11:00,12:00,Edit,1.00,35.00,35.00,');
  assert.equal(lines.at(-1), 'Total,,,,2.50,,87.50,');
});

test('static files and path traversal', async () => {
  assert.equal((await call('GET', '/')).status, 200);
  assert.equal((await call('GET', '/manifest.json')).status, 200);
  assert.notEqual((await call('GET', '/..%2fserver.js')).status, 200);
});
