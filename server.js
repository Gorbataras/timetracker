// Time tracker server: plain Node (no dependencies) using the built-in node:sqlite.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DEFAULT_RATE = Number(process.env.DEFAULT_RATE || 35);
const PUBLIC_DIR = path.join(__dirname, 'public');
const LABELS = ['drive', 'shoot', 'edit'];

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'timetracker.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    rate REAL NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    label TEXT NOT NULL,
    start_at INTEGER NOT NULL,
    end_at INTEGER,
    note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS entries_project_start ON entries(project_id, start_at);
`);

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1e6) throw new HttpError(413, 'Body too large');
  }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); }
}

function requireLabel(label) {
  if (!LABELS.includes(label)) throw new HttpError(400, `label must be one of ${LABELS.join(', ')}`);
  return label;
}

function requireTime(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, `${name} must be a timestamp in ms`);
  return Math.round(n);
}

function requireProject(id) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(id));
  if (!project) throw new HttpError(404, 'Project not found');
  return project;
}

function getEntry(id) {
  const entry = db.prepare('SELECT * FROM entries WHERE id = ?').get(Number(id));
  if (!entry) throw new HttpError(404, 'Entry not found');
  return entry;
}

function running() {
  return db.prepare('SELECT * FROM entries WHERE end_at IS NULL ORDER BY start_at DESC LIMIT 1').get() || null;
}

function listEntries({ project_id, from, to }) {
  const where = ['end_at IS NOT NULL'];
  const params = [];
  if (project_id) { where.push('project_id = ?'); params.push(Number(project_id)); }
  if (from) { where.push('start_at >= ?'); params.push(Number(from)); }
  if (to) { where.push('start_at < ?'); params.push(Number(to)); }
  return db.prepare(`SELECT * FROM entries WHERE ${where.join(' AND ')} ORDER BY start_at DESC`).all(...params);
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function pad(n) { return String(n).padStart(2, '0'); }
// Formats in the server's local time zone (set TZ in docker-compose).
function fmtDate(ms) { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function fmtTime(ms) { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

function buildCsv(project, entries) {
  const rows = [['Date', 'Start', 'End', 'Type', 'Hours', 'Rate', 'Amount', 'Note']];
  let totalHours = 0;
  let totalAmount = 0;
  for (const e of [...entries].reverse()) {
    const hours = Math.round(((e.end_at - e.start_at) / 3600000) * 100) / 100;
    const amount = Math.round(hours * project.rate * 100) / 100;
    totalHours += hours;
    totalAmount += amount;
    rows.push([fmtDate(e.start_at), fmtTime(e.start_at), fmtTime(e.end_at),
      e.label[0].toUpperCase() + e.label.slice(1), hours.toFixed(2), project.rate.toFixed(2),
      amount.toFixed(2), e.note]);
  }
  rows.push([]);
  rows.push(['Total', '', '', '', totalHours.toFixed(2), '', totalAmount.toFixed(2), '']);
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// ---------- API ----------
async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // drop "api"
  const method = req.method;
  const q = Object.fromEntries(url.searchParams);

  // Projects
  if (parts[0] === 'projects' && parts.length === 1) {
    if (method === 'GET') {
      return send(res, 200, db.prepare('SELECT * FROM projects ORDER BY archived, name COLLATE NOCASE').all());
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const name = String(body.name || '').trim();
      if (!name) throw new HttpError(400, 'name is required');
      const rate = body.rate === undefined || body.rate === '' ? DEFAULT_RATE : Number(body.rate);
      if (!Number.isFinite(rate) || rate < 0) throw new HttpError(400, 'rate must be a number');
      const r = db.prepare('INSERT INTO projects (name, rate, created_at) VALUES (?, ?, ?)').run(name, rate, Date.now());
      return send(res, 201, requireProject(r.lastInsertRowid));
    }
  }
  if (parts[0] === 'projects' && parts.length === 2 && method === 'PATCH') {
    const project = requireProject(parts[1]);
    const body = await readJson(req);
    const name = body.name !== undefined ? String(body.name).trim() : project.name;
    const rate = body.rate !== undefined ? Number(body.rate) : project.rate;
    const archived = body.archived !== undefined ? (body.archived ? 1 : 0) : project.archived;
    if (!name) throw new HttpError(400, 'name is required');
    if (!Number.isFinite(rate) || rate < 0) throw new HttpError(400, 'rate must be a number');
    db.prepare('UPDATE projects SET name = ?, rate = ?, archived = ? WHERE id = ?').run(name, rate, archived, project.id);
    return send(res, 200, requireProject(project.id));
  }

  // Timer
  if (parts[0] === 'timer' && parts.length === 1 && method === 'GET') {
    return send(res, 200, { running: running(), now: Date.now() });
  }
  if (parts[0] === 'timer' && parts[1] === 'start' && method === 'POST') {
    if (running()) throw new HttpError(409, 'A timer is already running');
    const body = await readJson(req);
    const project = requireProject(body.project_id);
    const label = requireLabel(body.label);
    const r = db.prepare('INSERT INTO entries (project_id, label, start_at, end_at) VALUES (?, ?, ?, NULL)')
      .run(project.id, label, Date.now());
    return send(res, 201, getEntry(r.lastInsertRowid));
  }
  if (parts[0] === 'timer' && parts[1] === 'stop' && method === 'POST') {
    const current = running();
    if (!current) throw new HttpError(409, 'No timer is running');
    db.prepare('UPDATE entries SET end_at = ? WHERE id = ?').run(Math.max(Date.now(), current.start_at + 1000), current.id);
    return send(res, 200, getEntry(current.id));
  }

  // Entries
  if (parts[0] === 'entries' && parts.length === 1) {
    if (method === 'GET') return send(res, 200, listEntries(q));
    if (method === 'POST') {
      const body = await readJson(req);
      const project = requireProject(body.project_id);
      const label = requireLabel(body.label);
      const start = requireTime(body.start_at, 'start_at');
      const end = requireTime(body.end_at, 'end_at');
      if (end <= start) throw new HttpError(400, 'End must be after start');
      const r = db.prepare('INSERT INTO entries (project_id, label, start_at, end_at, note) VALUES (?, ?, ?, ?, ?)')
        .run(project.id, label, start, end, String(body.note || ''));
      return send(res, 201, getEntry(r.lastInsertRowid));
    }
  }
  if (parts[0] === 'entries' && parts.length === 2) {
    const entry = getEntry(parts[1]);
    if (method === 'PATCH') {
      const body = await readJson(req);
      const project_id = body.project_id !== undefined ? requireProject(body.project_id).id : entry.project_id;
      const label = body.label !== undefined ? requireLabel(body.label) : entry.label;
      const start = body.start_at !== undefined ? requireTime(body.start_at, 'start_at') : entry.start_at;
      const end = body.end_at !== undefined ? requireTime(body.end_at, 'end_at') : entry.end_at;
      const note = body.note !== undefined ? String(body.note) : entry.note;
      if (end !== null && end <= start) throw new HttpError(400, 'End must be after start');
      db.prepare('UPDATE entries SET project_id = ?, label = ?, start_at = ?, end_at = ?, note = ? WHERE id = ?')
        .run(project_id, label, start, end, note, entry.id);
      return send(res, 200, getEntry(entry.id));
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM entries WHERE id = ?').run(entry.id);
      return send(res, 200, { ok: true });
    }
  }

  // CSV export
  if (parts[0] === 'export.csv' && method === 'GET') {
    const project = requireProject(q.project_id);
    const entries = listEntries(q);
    const safeName = project.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'project';
    const range = q.from && q.to ? `_${fmtDate(Number(q.from))}_to_${fmtDate(Number(q.to) - 1)}` : '';
    return send(res, 200, buildCsv(project, entries), {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeName}${range}.csv"`,
    });
  }

  throw new HttpError(404, 'Not found');
}

// ---------- static files ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    serveStatic(res, url.pathname);
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message });
    console.error(err);
    send(res, 500, { error: 'Server error' });
  }
});

server.listen(PORT, () => console.log(`Time tracker listening on :${PORT}, data in ${DATA_DIR}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
