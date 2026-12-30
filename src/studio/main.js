import { toast, $, esc, sendForm, LOGO, I, enhance, shake, lightDismiss } from '../shell.js';
import '../styles/charts.css';
import '../styles/studio.css';
import { S, on, emit, setStep } from './state.js';
import { initFrame, beginStep, renderStepBar } from './frame.js';
import { undo, redo, canUndo, canRedo } from './history.js';
import files, { loadSample, loadStation, loadPhenocam, loadArchive, openProject, handle } from './files.js';
import { openInTab } from './session.js';
import clean from './clean.js';
import aoi from './aoi.js';
import extract from './extract.js';
import fit from './fit.js';
import phenology from './phenology.js';

const STEPS = [files, clean, aoi, extract, fit, phenology];

$('#home-link').innerHTML = LOGO;
$('#undo').innerHTML = I.undo;
$('#redo').innerHTML = I.redo;
initFrame();

let current = null;

function stepMeta() {
  return STEPS.map((s, i) => {
    const locked = s.locked();
    return { label: s.label, status: locked ? '' : s.status?.() || '', locked, done: !locked && i < S.step && !!s.status?.() };
  });
}

function renderSteps() {
  renderStepBar($('#steps'), stepMeta(), S.step, (i) => setStep(i));
}

function firstOpen() {
  for (let i = STEPS.length - 1; i >= 0; i--) if (!STEPS[i].locked()) return i;
  return 0;
}

function show(i) {
  if (STEPS[i].locked()) i = Math.min(i, firstOpen());
  current?.leave?.();
  current = STEPS[i];
  S.step = i;
  renderSteps();
  const ui = beginStep(current.id, i);
  ui.back = i > 0 ? () => setStep(i - 1) : null;
  ui.nextStep = (label) => {
    const n = STEPS[i + 1];
    if (!n) return null;
    const why = n.locked();
    return { label: label || `Continue to ${n.label}`, disabled: !!why, why, run: () => setStep(i + 1) };
  };
  ui.total = STEPS.length;
  ui.index = i;
  current.render(ui);
  history.replaceState(null, '', `${location.search}#${current.id}`);
}

on('step', (i) => { show(i); scrollTo(0, 0); });
on('refresh-steps', renderSteps);
on('rerender', () => show(S.step));

// ---- undo / redo ----------------------------------------------------------------
function syncHistory() {
  const u = canUndo(), r = canRedo();
  $('#undo').disabled = !u;
  $('#redo').disabled = !r;
  $('#undo').dataset.tip = u ? `Undo: ${u}` : 'Nothing to undo';
  $('#redo').dataset.tip = r ? `Redo: ${r}` : 'Nothing to redo';
}
on('history', syncHistory);
$('#undo').onclick = () => { const l = undo(); if (l) toast(`Undone: ${l}`, { ms: 1800 }); };
$('#redo').onclick = () => { const l = redo(); if (l) toast(`Redone: ${l}`, { ms: 1800 }); };
addEventListener('keydown', (e) => {
  if (e.target.matches?.('input:not([type=range]):not([type=checkbox]):not([type=radio]), textarea, select')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); $('#undo').click(); }
  else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); $('#redo').click(); }
});
syncHistory();

$('#proj-name').addEventListener('input', (e) => { S.name = e.target.value.trim() || 'Untitled season'; emit('edited'); });

// ---- feedback --------------------------------------------------------------------
const dlg = document.createElement('dialog');
dlg.className = 'sheet';
dlg.setAttribute('aria-labelledby', 'fb-title');
dlg.innerHTML = `<form class="sheet-body" method="dialog" novalidate>
  <div class="sheet-head"><div><h2 class="heading-6" id="fb-title">Feedback on the Studio</h2><p class="body-sm">What worked, what broke, what is missing.</p></div>
  <button class="icon-btn" value="cancel" aria-label="Close">${I.x}</button></div>
  <div class="field"><span>How useful was it?</span>
    <div class="seg fill" id="fb-rate">${['Not useful', 'Partly', 'Useful'].map((r) => `<button type="button" aria-pressed="false" data-v="${r}">${r}</button>`).join('')}</div></div>
  <label class="field"><span>Message</span><textarea class="textarea" name="message" required minlength="5" placeholder="The step, what you expected, what happened"></textarea><small class="error" id="fb-err"></small></label>
  <label class="field"><span>Email, if you want a reply</span><input class="input" name="email" type="email" autocomplete="email" /></label>
  <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn plain" value="cancel">Cancel</button><button class="btn accent" id="fb-send" type="submit">Send feedback</button></div>
</form>`;
lightDismiss(dlg);
document.body.append(dlg);
let rating = '';
dlg.querySelector('#fb-rate').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) rating = b.dataset.v; });
$('#feedback-btn').addEventListener('click', () => { dlg.showModal(); enhance(dlg); });
dlg.querySelector('form').addEventListener('submit', async (e) => {
  // Cancel and the close button are value="cancel" submit buttons of method="dialog": let them close it
  if (e.submitter?.value === 'cancel') return;
  e.preventDefault();
  const f = e.target;
  const msg = f.message.value.trim();
  const err = dlg.querySelector('#fb-err');
  if (msg.length < 5) { err.textContent = 'Write at least a few words.'; f.message.setAttribute('aria-invalid', 'true'); shake(f.message); f.message.focus(); return; }
  err.textContent = '';
  f.message.removeAttribute('aria-invalid');
  const btn = dlg.querySelector('#fb-send');
  btn.disabled = true;
  btn.textContent = 'Sending';
  try {
    await sendForm('feedback', 'PhenoAI Studio feedback', { rating, message: msg, email: f.email.value.trim(), step: STEPS[S.step].label, source: S.source || 'none', userAgent: navigator.userAgent });
    dlg.close();
    f.reset();
    toast('Feedback sent. Thank you.');
  } catch (ex) {
    err.textContent = `Not sent: ${ex.message}`;
    shake(btn);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send feedback';
  }
});

// ---- deep links from the map and the home page --------------------------------------
const params = new URLSearchParams(location.search);
show(0);
const reloaded = ['reload', 'back_forward'].includes(performance.getEntriesByType('navigation')[0]?.type);
if (reloaded && openInTab()) handle(() => openProject(openInTab()));
else if (params.get('sample')) handle(loadSample, { then: 1 });
else if (params.get('archive')) {
  const camera = params.get('archive');
  if (params.get('from') && params.get('to')) handle(() => loadArchive({ camera, from: params.get('from'), to: params.get('to'), perDay: 'noon', types: ['RGB'] }), { then: 1 });
  else { S.pendingArchive = camera; emit('rerender'); }
} else if (params.get('station')) handle(() => loadStation(params.get('station')), { then: 4 });
else if (params.get('roi')) handle(() => loadPhenocam(params.get('roi'), params.get('lat'), params.get('lon')), { then: 4 });
