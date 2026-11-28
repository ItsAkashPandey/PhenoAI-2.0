// Admin inbox: every contact message, camera registration and Studio feedback, the
// people who signed up, and a status per message so nothing is answered twice.

import { mountShell, esc, shake, toast, debounce, enhance, I } from '../shell.js';
import '../styles/page.css';
import '../styles/account.css';
import { backendReady, onUser, isAdmin, allSubmissions, updateSubmission, deleteSubmission, allProfiles, signOut, explain } from '../backend.js';
import { signInCard } from './signin.js';
import { asset } from '../config.js';

mountShell({ page: 'admin/' });

const app = document.querySelector('#app');
const TYPES = { contact: 'Message', camera: 'Camera', feedback: 'Feedback' };
const STATUS = ['new', 'replied', 'closed'];
const when = (d) => (d ? d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const state = { rows: [], people: [], view: 'inbox', status: 'all', type: 'all', q: '', sel: null };

if (!backendReady()) {
  app.innerHTML = '<div class="auth-card"><h1 class="heading-4">Admin inbox</h1><p class="body">Sign-in is not set up on this site yet. Add the Firebase settings to src/config.js; the steps are in infra/firebase/README.md.</p></div>';
} else {
  app.innerHTML = '<div class="auth-card"><div class="skel" style="height:220px"></div></div>';
  onUser(async (u) => {
    if (!u) { signInCard(app, { title: 'Admin sign-in' }); return; }
    if (!(await isAdmin(u.uid))) {
      // an ordinary account: nothing to manage here, so point to the person's own account page
      app.innerHTML = `<div class="auth-card"><h1 class="heading-4">This page is for the site team</h1>
        <p class="body">You are signed in as ${esc(u.email)}. Your profile and the messages you have sent are on your account page.</p>
        <a class="btn lg accent block" href="${asset('account/')}">Go to your account</a>
        <details class="more"><summary>Adding a team member</summary><div>
          <p class="body-sm">An administrator adds this account in the Firebase console: Firestore, collection <code>admins</code>, a document with this ID.</p>
          <p class="uid"><code id="uid">${esc(u.uid)}</code><button class="btn sm ghost" id="copy">Copy</button></p></div></details>
        <button class="btn plain" id="out">Sign out</button></div>`;
      app.querySelector('#copy').onclick = () => navigator.clipboard.writeText(u.uid).then(() => toast('Copied'));
      app.querySelector('#out').onclick = () => signOut();
      return;
    }
    shell(u);
    load();
  });
}

function shell(u) {
  app.innerHTML = `<div class="admin">
    <header class="admin-head">
      <div><h1 class="heading-3">Inbox</h1><p class="body-sm">Signed in as ${esc(u.email)}</p></div>
      <div class="admin-stats" id="stats"></div>
      <button class="btn sm ghost" id="out">Sign out</button>
    </header>
    <div class="admin-bar">
      <div class="tabs" role="tablist" id="views"><button role="tab" type="button" data-v="inbox" aria-selected="true">Submissions</button><button role="tab" type="button" data-v="people" aria-selected="false">People</button></div>
      <div class="admin-filters" id="filters"></div>
    </div>
    <div id="body"></div>
  </div>`;
  app.querySelector('#out').onclick = () => signOut();
  app.querySelector('#views').addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    state.view = b.dataset.v;
    app.querySelectorAll('#views [data-v]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    enhance(app);
    draw();
  });
  enhance(app);
}

async function load() {
  app.querySelector('#body').innerHTML = '<div class="skel" style="height:320px"></div>';
  try {
    [state.rows, state.people] = await Promise.all([allSubmissions(), allProfiles().catch(() => [])]);
  } catch (err) {
    app.querySelector('#body').innerHTML = `<p class="note warn">${esc(explain(err))}</p>`;
    return;
  }
  draw();
}

function stats() {
  const n = (s) => state.rows.filter((r) => r.status === s).length;
  app.querySelector('#stats').innerHTML = `<div class="stat"><span>New</span><b>${n('new')}</b></div><div class="stat"><span>Replied</span><b>${n('replied')}</b></div><div class="stat"><span>All</span><b>${state.rows.length}</b></div><div class="stat"><span>People</span><b>${state.people.length}</b></div>`;
}

function filtered() {
  const q = state.q.toLowerCase();
  return state.rows.filter((r) => (state.status === 'all' || r.status === state.status) && (state.type === 'all' || r.type === state.type)
    && (!q || `${r.subject} ${r.name} ${r.email} ${Object.values(r.fields || {}).join(' ')}`.toLowerCase().includes(q)));
}

function draw() {
  stats();
  const f = app.querySelector('#filters');
  if (state.view === 'people') {
    f.innerHTML = `<input class="input" type="search" id="q" placeholder="Search people" value="${esc(state.q)}" aria-label="Search people"><button class="btn sm ghost" id="csv">${I.download}Export CSV</button>`;
    f.querySelector('#q').addEventListener('input', debounce((e) => { state.q = e.target.value; people(); }, 200));
    f.querySelector('#csv').onclick = exportPeople;
    people();
    return;
  }
  f.innerHTML = `<div class="seg" id="st">${['all', ...STATUS].map((s) => `<button type="button" aria-pressed="${state.status === s}" data-s="${s}">${s === 'all' ? 'All' : s[0].toUpperCase() + s.slice(1)}</button>`).join('')}</div>
    <select class="select" id="ty" aria-label="Type"><option value="all">All types</option>${Object.entries(TYPES).map(([k, l]) => `<option value="${k}" ${state.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input class="input" type="search" id="q" placeholder="Search" value="${esc(state.q)}" aria-label="Search submissions">`;
  f.querySelector('#st').addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (b) { state.status = b.dataset.s; draw(); } });
  f.querySelector('#ty').onchange = (e) => { state.type = e.target.value; inbox(); };
  f.querySelector('#q').addEventListener('input', debounce((e) => { state.q = e.target.value; inbox(); }, 200));
  enhance(f);
  inbox();
}

function inbox() {
  const rows = filtered();
  if (!rows.some((r) => r.id === state.sel)) state.sel = rows[0]?.id || null;
  const body = app.querySelector('#body');
  body.innerHTML = `<div class="inbox">
    <ul class="inbox-list" role="listbox" aria-label="Submissions">${rows.map((r) => `<li role="option" tabindex="0" aria-selected="${r.id === state.sel}" data-id="${r.id}" class="${r.status}">
      <span class="kind">${TYPES[r.type] || r.type}</span><b>${esc(r.subject)}</b><span class="who">${esc(r.name || r.email || 'No name')}</span><time>${when(r.createdAt)}</time></li>`).join('') || '<li class="empty">Nothing here.</li>'}</ul>
    <article class="inbox-detail" id="detail"></article></div>`;
  body.querySelector('.inbox-list').addEventListener('click', (e) => { const li = e.target.closest('[data-id]'); if (li) { state.sel = li.dataset.id; inbox(); } });
  body.querySelector('.inbox-list').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = rows.findIndex((r) => r.id === state.sel);
    const n = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (n) { state.sel = n.id; inbox(); body.querySelector(`[data-id="${n.id}"]`)?.focus(); }
  });
  detail(rows.find((r) => r.id === state.sel));
}

function detail(r) {
  const box = app.querySelector('#detail');
  if (!r) { box.innerHTML = '<p class="body-sm">Select a submission.</p>'; return; }
  const fields = Object.entries(r.fields || {}).filter(([k]) => !k.startsWith('_'));
  const mail = r.email ? `mailto:${encodeURIComponent(r.email)}?subject=${encodeURIComponent(`Re: ${r.subject}`)}&body=${encodeURIComponent(`Dear ${r.name || 'colleague'},\n\n\n\nPhenoAI team`)}` : '';
  box.innerHTML = `
    <header><span class="kind">${TYPES[r.type] || r.type}</span><h2 class="heading-5">${esc(r.subject)}</h2><p class="body-sm">${when(r.createdAt)}${r.uid ? ', signed-in user' : ''}</p></header>
    <div class="who-line"><b>${esc(r.name || 'No name')}</b>${r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : ''}</div>
    <dl class="kv">${fields.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <div class="detail-acts">
      ${mail ? `<a class="btn accent" href="${mail}" id="reply">Reply by email</a>` : ''}
      <div class="seg" id="status">${STATUS.map((s) => `<button type="button" aria-pressed="${r.status === s}" data-s="${s}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('')}</div>
      <button class="btn sm plain" id="rm">Delete</button>
    </div>
    <label class="field"><span>Notes for the team</span><textarea class="textarea" id="notes" rows="3" placeholder="Visible to administrators only">${esc(r.notes || '')}</textarea></label>`;
  enhance(box);
  const setStatus = async (s) => {
    const old = r.status;
    r.status = s;
    draw();
    try { await updateSubmission(r.id, { status: s }); } catch (err) { r.status = old; draw(); toast(explain(err), { error: true }); }
  };
  box.querySelector('#status').addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (b && b.dataset.s !== r.status) setStatus(b.dataset.s); });
  box.querySelector('#reply')?.addEventListener('click', () => { if (r.status === 'new') setTimeout(() => setStatus('replied'), 300); });
  box.querySelector('#notes').addEventListener('change', async (e) => {
    r.notes = e.target.value;
    try { await updateSubmission(r.id, { notes: r.notes }); toast('Note saved', { ms: 1400 }); } catch (err) { toast(explain(err), { error: true }); }
  });
  box.querySelector('#rm').onclick = async (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Click again to delete'; shake(b); return; }
    try { await deleteSubmission(r.id); state.rows = state.rows.filter((x) => x.id !== r.id); draw(); toast('Deleted'); } catch (err) { toast(explain(err), { error: true }); }
  };
}

function people() {
  const q = state.q.toLowerCase();
  const rows = state.people.filter((p) => !q || `${p.name} ${p.email} ${p.affiliation} ${p.country} ${p.interests}`.toLowerCase().includes(q));
  app.querySelector('#body').innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Name</th><th>Email</th><th>Institution</th><th>Position</th><th>Country</th><th>Joined</th><th>Sent</th></tr></thead><tbody>
    ${rows.map((p) => `<tr><td>${esc(p.name || '')}</td><td><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></td><td>${esc(p.affiliation || '')}</td><td>${esc(p.position || '')}</td><td>${esc(p.country || '')}</td><td>${p.createdAt ? p.createdAt.toLocaleDateString('en-GB') : ''}</td><td class="num">${state.rows.filter((r) => r.uid === p.uid).length}</td></tr>`).join('') || '<tr><td colspan="7">No one yet.</td></tr>'}
  </tbody></table></div>`;
}

function exportPeople() {
  const cols = ['name', 'email', 'affiliation', 'position', 'country', 'dob', 'address', 'phone', 'interests', 'createdAt'];
  const cell = (v) => `"${String(v instanceof Date ? v.toISOString() : v ?? '').replace(/"/g, '""')}"`;
  const csv = [cols.join(','), ...state.people.map((p) => cols.map((c) => cell(p[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `phenoai-people-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
