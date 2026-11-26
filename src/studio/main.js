import { mountShell, toast, $, esc, sendForm } from '../shell.js';
import '../styles/charts.css';
import '../styles/studio.css';
import { S, on, emit, setStep } from './state.js';
import files, { loadSample, loadStation, loadPhenocam } from './files.js';
import clean from './clean.js';
import aoi from './aoi.js';
import extract from './extract.js';
import fit from './fit.js';
import phenology from './phenology.js';

const STEPS = [files, clean, aoi, extract, fit, phenology];

mountShell({ page: 'studio/' });

const stepsEl = $('#steps');
const CHECK = '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2.5 6.2 2.3 2.3 4.7-5"/></svg>';
const panel = $('#panel');
const stage = $('#stage');
let current = null;

function renderSteps() {
  stepsEl.innerHTML = STEPS.map((s, i) => {
    const ok = s.available();
    const done = i < S.step && ok;
    return `${i ? '<span class="sep" aria-hidden="true"></span>' : ''}<button type="button" data-i="${i}" ${ok ? '' : 'disabled'} ${S.step === i ? 'aria-current="step"' : ''} class="${done ? 'done' : ''}" title="${esc(s.hint || '')}"><span class="n">${done ? CHECK : i + 1}</span><span class="lbl">${s.label}</span></button>`;
  }).join('');
}
stepsEl.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (b && !b.disabled) setStep(+b.dataset.i);
});

function show(i) {
  if (!STEPS[i].available()) i = 0;
  current?.leave?.();
  current = STEPS[i];
  S.step = i;
  renderSteps();
  panel.replaceChildren();
  stage.replaceChildren();
  stage.className = 'stage';
  stage.scrollTop = 0;
  panel.scrollTop = 0;
  current.render(panel, stage);
  history.replaceState(null, '', `#${current.id}`);
}

on('step', (i) => show(i));
on('refresh-steps', renderSteps);
on('rerender', () => show(S.step));

$('#proj-name').addEventListener('input', (e) => { S.name = e.target.value.trim() || 'Untitled season'; });

// ---- feedback sheet ---------------------------------------------------------
const dlg = document.createElement('dialog');
dlg.className = 'sheet';
dlg.innerHTML = `<form class="sheet-body" method="dialog" novalidate>
  <div class="sheet-head"><div><h2 class="h3">Feedback</h2><p class="small muted">Tell us what worked, what broke or what is missing.</p></div>
  <button class="icon-btn" value="cancel" aria-label="Close">✕</button></div>
  <fieldset class="field" style="border:0;padding:0;margin:0"><legend class="label">Rating</legend>
    <div class="seg" role="radiogroup" id="fb-rate">${['Not useful', 'OK', 'Useful'].map((r) => `<button type="button" aria-pressed="false" data-v="${r}">${r}</button>`).join('')}</div></fieldset>
  <label class="field"><span>Message</span><textarea class="textarea" name="message" required minlength="5"></textarea><small class="error" id="fb-err"></small></label>
  <label class="field"><span>Email (optional)</span><input class="input" name="email" type="email" autocomplete="email" /></label>
  <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn ghost" value="cancel">Cancel</button><button class="btn accent" id="fb-send" type="submit">Send</button></div>
</form>`;
document.body.append(dlg);
let rating = '';
dlg.querySelector('#fb-rate').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  rating = b.dataset.v;
  dlg.querySelectorAll('#fb-rate button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
});
$('#feedback-btn').addEventListener('click', () => dlg.showModal());
dlg.querySelector('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const msg = f.message.value.trim();
  const err = dlg.querySelector('#fb-err');
  if (msg.length < 5) { err.textContent = 'Write a message.'; f.message.setAttribute('aria-invalid', 'true'); f.message.focus(); return; }
  err.textContent = '';
  f.message.removeAttribute('aria-invalid');
  const btn = dlg.querySelector('#fb-send');
  btn.disabled = true;
  btn.textContent = 'Sending';
  try {
    await sendForm('PhenoAI Studio feedback', { rating, message: msg, email: f.email.value.trim(), step: STEPS[S.step].label, source: S.source || 'none', userAgent: navigator.userAgent });
    dlg.close();
    f.reset();
    toast('Feedback sent. Thank you.');
  } catch (ex) {
    err.textContent = `Not sent: ${ex.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send';
  }
});

// ---- deep links from Explore and the home page -------------------------------
const params = new URLSearchParams(location.search);
if (params.get('archive')) S.pendingArchive = params.get('archive');
show(0);
(async () => {
  try {
    if (params.get('sample')) await loadSample();
    else if (params.get('station')) await loadStation(params.get('station'));
    else if (params.get('roi')) await loadPhenocam(params.get('roi'), params.get('lat'), params.get('lon'));
    else return;
    emit('rerender');
  } catch (err) {
    toast(err.message, { error: true });
  }
})();
