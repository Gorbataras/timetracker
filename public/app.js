'use strict';

const $ = (id) => document.getElementById(id);
const LABEL_NAMES = { drive: 'Drive', shoot: 'Shoot', edit: 'Edit' };

const state = {
  projects: [],
  running: null,
  serverOffset: 0, // server clock minus phone clock, so the timer matches the server
  timerProject: Number(localStorage.getItem('timerProject')) || null,
  timerLabel: localStorage.getItem('timerLabel') || 'shoot',
  dialogMode: null, // 'stop' | 'edit' | 'new'
  dialogEntry: null,
  dialogLabel: 'shoot',
  editingProject: null,
};

// ---------- API ----------
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- formatting ----------
const pad = (n) => String(n).padStart(2, '0');
const money = (n) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
const hoursOf = (e) => (e.end_at - e.start_at) / 3600000;
const fmtHours = (h) => `${h.toFixed(2)} h`;
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtDay = (ms) => new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const toLocalInput = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (s) => (s ? new Date(s).getTime() : NaN);
const toDateInput = (ms) => toLocalInput(ms).slice(0, 10);
const projectById = (id) => state.projects.find((p) => p.id === id);

function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3000);
}

// ---------- tabs ----------
function showView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  if (name === 'entries') loadEntries();
  if (name === 'projects') renderProjects();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

function setSegmented(container, label) {
  container.querySelectorAll('button').forEach((b) => b.classList.toggle('selected', b.dataset.label === label));
}

// ---------- projects ----------
async function loadProjects() {
  state.projects = await api('GET', '/api/projects');
  const active = state.projects.filter((p) => !p.archived);
  if (!projectById(state.timerProject) || projectById(state.timerProject).archived) {
    state.timerProject = active[0]?.id ?? null;
  }
  fillProjectSelect($('timer-project'), active, state.timerProject);
  const filterValue = $('filter-project').value || String(state.timerProject ?? '');
  fillProjectSelect($('filter-project'), state.projects, filterValue, true);
}

function fillProjectSelect(select, projects, selected, includeAll = false) {
  select.innerHTML = '';
  if (includeAll) select.add(new Option('All projects', ''));
  if (!projects.length && !includeAll) select.add(new Option('Add a project first', ''));
  for (const p of projects) select.add(new Option(p.archived ? `${p.name} (archived)` : p.name, p.id));
  select.value = selected == null ? '' : String(selected);
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

function renderProjects() {
  const list = $('project-list');
  list.innerHTML = '';
  if (!state.projects.length) {
    list.innerHTML = '<p class="empty">No projects yet.</p>';
    return;
  }
  for (const p of state.projects) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'project-row';
    row.innerHTML = `<span></span><span class="muted"></span>`;
    row.children[0].textContent = p.name + (p.archived ? ' (archived)' : '');
    row.children[1].textContent = `${money(p.rate)}/h`;
    row.addEventListener('click', () => openProjectDialog(p));
    list.append(row);
  }
}

$('new-project').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    const rate = $('new-project-rate').value;
    const p = await api('POST', '/api/projects', { name: $('new-project-name').value, rate: rate === '' ? undefined : Number(rate) });
    $('new-project-name').value = '';
    if (!state.timerProject) { state.timerProject = p.id; localStorage.setItem('timerProject', p.id); }
    await loadProjects();
    renderProjects();
    renderTimer();
    toast(`Added ${p.name}`);
  } catch (err) { toast(err.message); }
});

function openProjectDialog(p) {
  state.editingProject = p;
  $('project-name').value = p.name;
  $('project-rate').value = p.rate;
  $('project-archived').checked = !!p.archived;
  $('project-dialog').showModal();
}
$('project-cancel').addEventListener('click', () => $('project-dialog').close());
$('project-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    await api('PATCH', `/api/projects/${state.editingProject.id}`, {
      name: $('project-name').value,
      rate: Number($('project-rate').value),
      archived: $('project-archived').checked,
    });
    $('project-dialog').close();
    await loadProjects();
    renderProjects();
    renderTimer();
  } catch (err) { toast(err.message); }
});

// ---------- timer ----------
async function loadTimer() {
  const data = await api('GET', '/api/timer');
  state.running = data.running;
  state.serverOffset = data.now - Date.now();
}

function renderTimer() {
  const r = state.running;
  const btn = $('timer-toggle');
  const projectSelect = $('timer-project');
  if (r) {
    // While running, show what is being timed (the project may be archived, so add it if missing).
    if (![...projectSelect.options].some((o) => Number(o.value) === r.project_id)) {
      const p = projectById(r.project_id);
      projectSelect.add(new Option(p ? p.name : 'Project', r.project_id));
    }
    projectSelect.value = String(r.project_id);
    setSegmented($('timer-label'), r.label);
    btn.textContent = 'Stop';
    btn.className = 'big-button stop';
    $('clock-sub').textContent = `Started ${fmtTime(r.start_at)}`;
  } else {
    if (state.timerProject) projectSelect.value = String(state.timerProject);
    setSegmented($('timer-label'), state.timerLabel);
    btn.textContent = 'Start';
    btn.className = 'big-button start';
    $('clock-sub').textContent = 'Not running';
  }
  projectSelect.disabled = !!r;
  $('timer-label').querySelectorAll('button').forEach((b) => { b.disabled = !!r; });
  btn.disabled = !r && !state.timerProject;
  tick();
  renderToday();
}

function tick() {
  const r = state.running;
  $('clock').textContent = r ? fmtClock(Date.now() + state.serverOffset - r.start_at) : '0:00:00';
}
setInterval(tick, 1000);

async function renderToday() {
  const el = $('today');
  if (!state.timerProject) {
    el.innerHTML = 'Add a project on the <b>Projects</b> tab to get started.';
    return;
  }
  const start = new Date(); start.setHours(0, 0, 0, 0);
  try {
    const entries = await api('GET', `/api/entries?project_id=${state.timerProject}&from=${start.getTime()}`);
    const hours = entries.reduce((sum, e) => sum + hoursOf(e), 0);
    const p = projectById(state.timerProject);
    el.textContent = `Today on ${p ? p.name : 'this project'}: ${fmtHours(hours)} · ${money(hours * (p ? p.rate : 0))}`;
  } catch { el.textContent = ''; }
}

$('timer-project').addEventListener('change', (ev) => {
  state.timerProject = Number(ev.target.value) || null;
  localStorage.setItem('timerProject', state.timerProject ?? '');
  renderTimer();
});
$('timer-label').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b || state.running) return;
  state.timerLabel = b.dataset.label;
  localStorage.setItem('timerLabel', state.timerLabel);
  setSegmented($('timer-label'), state.timerLabel);
});

$('timer-toggle').addEventListener('click', async () => {
  const btn = $('timer-toggle');
  btn.disabled = true;
  try {
    if (state.running) {
      const entry = await api('POST', '/api/timer/stop');
      state.running = null;
      renderTimer();
      openEntryDialog('stop', entry);
    } else {
      state.running = await api('POST', '/api/timer/start', { project_id: state.timerProject, label: state.timerLabel });
      renderTimer();
    }
  } catch (err) {
    toast(err.message);
    await loadTimer().catch(() => {});
    renderTimer();
  } finally {
    btn.disabled = false;
  }
});

// ---------- entry dialog ----------
function openEntryDialog(mode, entry) {
  state.dialogMode = mode;
  state.dialogEntry = entry;
  const now = Date.now();
  const e = entry || {
    project_id: Number($('filter-project').value) || state.timerProject,
    label: state.timerLabel,
    start_at: now - 3600000,
    end_at: now,
    note: '',
  };
  $('entry-title').textContent = mode === 'stop' ? 'Save time' : mode === 'edit' ? 'Edit entry' : 'Add entry';
  fillProjectSelect($('entry-project'), state.projects.filter((p) => !p.archived || p.id === e.project_id), e.project_id);
  state.dialogLabel = e.label;
  setSegmented($('entry-label'), e.label);
  $('entry-start').value = toLocalInput(e.start_at);
  $('entry-end').value = toLocalInput(e.end_at);
  $('entry-note').value = e.note || '';
  $('entry-error').hidden = true;
  $('entry-delete').hidden = mode === 'new';
  $('entry-delete').textContent = mode === 'stop' ? 'Discard' : 'Delete';
  $('entry-cancel').hidden = mode === 'stop';
  updateDuration();
  $('entry-dialog').showModal();
}

function updateDuration() {
  const start = fromLocalInput($('entry-start').value);
  const end = fromLocalInput($('entry-end').value);
  const el = $('entry-duration');
  if (!Number.isFinite(start) || !Number.isFinite(end)) { el.textContent = ''; return; }
  if (end <= start) { el.textContent = 'End is before start'; return; }
  const h = (end - start) / 3600000;
  const p = projectById(Number($('entry-project').value));
  el.textContent = `${Math.floor(h)}h ${pad(Math.round((h % 1) * 60) % 60)}m · ${fmtHours(h)} · ${money(h * (p ? p.rate : 0))}`;
}
['entry-start', 'entry-end', 'entry-project'].forEach((id) => $(id).addEventListener('input', updateDuration));
$('entry-label').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  state.dialogLabel = b.dataset.label;
  setSegmented($('entry-label'), state.dialogLabel);
});

function closeEntryDialog() {
  $('entry-dialog').close();
  renderToday();
  if ($('view-entries').classList.contains('active')) loadEntries();
}

$('entry-cancel').addEventListener('click', closeEntryDialog);
// Swiping the dialog away / Escape after Stop keeps the time as recorded.
$('entry-dialog').addEventListener('cancel', () => setTimeout(closeEntryDialog));

$('entry-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const body = {
    project_id: Number($('entry-project').value),
    label: state.dialogLabel,
    start_at: fromLocalInput($('entry-start').value),
    end_at: fromLocalInput($('entry-end').value),
    note: $('entry-note').value.trim(),
  };
  if (!(body.end_at > body.start_at)) {
    $('entry-error').textContent = 'End must be after start.';
    $('entry-error').hidden = false;
    return;
  }
  // Keep the seconds from the timer if she didn't touch the minutes.
  const e = state.dialogEntry;
  if (e) {
    if (toLocalInput(e.start_at) === $('entry-start').value) body.start_at = e.start_at;
    if (toLocalInput(e.end_at) === $('entry-end').value) body.end_at = e.end_at;
  }
  try {
    if (state.dialogMode === 'new') await api('POST', '/api/entries', body);
    else await api('PATCH', `/api/entries/${e.id}`, body);
    closeEntryDialog();
    toast('Saved');
  } catch (err) {
    $('entry-error').textContent = err.message;
    $('entry-error').hidden = false;
  }
});

$('entry-delete').addEventListener('click', async () => {
  const question = state.dialogMode === 'stop' ? 'Discard this time? It won’t be saved.' : 'Delete this entry?';
  if (!confirm(question)) return;
  try {
    await api('DELETE', `/api/entries/${state.dialogEntry.id}`);
    closeEntryDialog();
    toast(state.dialogMode === 'stop' ? 'Discarded' : 'Deleted');
  } catch (err) { toast(err.message); }
});

// ---------- entries list ----------
function periodRange() {
  const now = new Date();
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const weekStart = startOfDay(now);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7)); // weeks start Monday
  switch ($('filter-period').value) {
    case 'week': return [weekStart.getTime(), new Date(weekStart).setDate(weekStart.getDate() + 7)];
    case 'lastweek': return [new Date(weekStart).setDate(weekStart.getDate() - 7), weekStart.getTime()];
    case 'month': return [new Date(now.getFullYear(), now.getMonth(), 1).getTime(), new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime()];
    case 'lastmonth': return [new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), new Date(now.getFullYear(), now.getMonth(), 1).getTime()];
    case 'custom': {
      const from = $('filter-from').value ? new Date(`${$('filter-from').value}T00:00`).getTime() : null;
      let to = null;
      if ($('filter-to').value) { const t = new Date(`${$('filter-to').value}T00:00`); t.setDate(t.getDate() + 1); to = t.getTime(); }
      return [from, to];
    }
    default: return [null, null];
  }
}

function entryQuery() {
  const params = new URLSearchParams();
  const project = $('filter-project').value;
  const [from, to] = periodRange();
  if (project) params.set('project_id', project);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params.toString();
}

async function loadEntries() {
  const query = entryQuery();
  const exportLink = $('export-csv');
  if ($('filter-project').value) {
    exportLink.href = `/api/export.csv?${query}`;
    exportLink.removeAttribute('aria-disabled');
    exportLink.style.opacity = '';
  } else {
    exportLink.href = '#';
    exportLink.setAttribute('aria-disabled', 'true');
    exportLink.style.opacity = '.5';
  }
  let entries;
  try { entries = await api('GET', `/api/entries?${query}`); } catch (err) { toast(err.message); return; }
  renderSummary(entries);
  renderEntryList(entries);
}

function renderSummary(entries) {
  const byLabel = { drive: 0, shoot: 0, edit: 0 };
  let hours = 0;
  let amount = 0;
  for (const e of entries) {
    const h = hoursOf(e);
    byLabel[e.label] = (byLabel[e.label] || 0) + h;
    hours += h;
    amount += h * (projectById(e.project_id)?.rate || 0);
  }
  const el = $('summary');
  el.innerHTML = '<div class="total"></div><div class="breakdown"></div>';
  el.querySelector('.total').textContent = `${fmtHours(hours)} · ${money(amount)}`;
  for (const [label, h] of Object.entries(byLabel)) {
    const span = document.createElement('span');
    span.textContent = `${LABEL_NAMES[label]} ${fmtHours(h)}`;
    el.querySelector('.breakdown').append(span);
  }
}

function renderEntryList(entries) {
  const list = $('entry-list');
  list.innerHTML = '';
  if (!entries.length) { list.innerHTML = '<p class="empty">No entries for this period.</p>'; return; }
  const showProject = !$('filter-project').value;
  const days = new Map();
  for (const e of entries) {
    const key = new Date(e.start_at).toDateString();
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(e);
  }
  for (const dayEntries of days.values()) {
    const day = document.createElement('div');
    day.className = 'day';
    const total = dayEntries.reduce((s, e) => s + hoursOf(e), 0);
    day.innerHTML = '<div class="day-head"><span></span><span></span></div>';
    day.querySelector('.day-head span:first-child').textContent = fmtDay(dayEntries[0].start_at);
    day.querySelector('.day-head span:last-child').textContent = fmtHours(total);
    for (const e of dayEntries) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'entry';
      row.innerHTML = '<span class="tag"></span><span class="info"><div class="when"></div><div class="note"></div></span><span class="hours"></span>';
      row.querySelector('.tag').classList.add(e.label);
      row.querySelector('.tag').textContent = LABEL_NAMES[e.label];
      row.querySelector('.when').textContent = `${fmtTime(e.start_at)} – ${fmtTime(e.end_at)}`;
      const noteParts = [];
      if (showProject) noteParts.push(projectById(e.project_id)?.name || '');
      if (e.note) noteParts.push(e.note);
      row.querySelector('.note').textContent = noteParts.join(' · ');
      row.querySelector('.hours').textContent = hoursOf(e).toFixed(2);
      row.addEventListener('click', () => openEntryDialog('edit', e));
      day.append(row);
    }
    list.append(day);
  }
}

$('filter-project').addEventListener('change', loadEntries);
$('filter-period').addEventListener('change', () => {
  const custom = $('filter-period').value === 'custom';
  $('custom-range').hidden = !custom;
  if (custom && !$('filter-from').value) {
    const now = new Date();
    $('filter-from').value = toDateInput(new Date(now.getFullYear(), now.getMonth(), 1).getTime());
    $('filter-to').value = toDateInput(now.getTime());
  }
  loadEntries();
});
['filter-from', 'filter-to'].forEach((id) => $(id).addEventListener('change', loadEntries));
$('add-entry').addEventListener('click', () => {
  if (!state.projects.length) { toast('Add a project first'); return; }
  openEntryDialog('new', null);
});
$('export-csv').addEventListener('click', (ev) => {
  if ($('export-csv').getAttribute('aria-disabled')) { ev.preventDefault(); toast('Pick a project to export'); }
});

// ---------- start ----------
async function refresh() {
  try {
    await Promise.all([loadProjects(), loadTimer()]);
    renderTimer();
    if ($('view-entries').classList.contains('active')) loadEntries();
  } catch (err) {
    toast(`Can't reach the server. Is the VPN on? (${err.message})`);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
refresh();
