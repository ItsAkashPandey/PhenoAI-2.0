import { mountShell, mountFooter, sendForm, toast, esc } from '../shell.js';
import '../styles/page.css';
import { parseName } from '../engine/nomenclature.js';
import { readExif } from '../engine/exif.js';
import { asset } from '../config.js';

mountShell({ page: 'contribute/' });
mountFooter();

const form = document.querySelector('#contrib');
let licence = 'CC BY 4.0';
let samples = [];

document.querySelector('#licence').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  licence = b.dataset.v;
  document.querySelectorAll('#licence button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
});

document.querySelector('#locate').addEventListener('click', () => {
  if (!navigator.geolocation) return toast('This browser cannot share a location.', { error: true });
  navigator.geolocation.getCurrentPosition(
    (p) => { form.lat.value = p.coords.latitude.toFixed(5); form.lon.value = p.coords.longitude.toFixed(5); },
    () => toast('Location was not shared. Type the coordinates instead.', { error: true }),
    { enableHighAccuracy: true, timeout: 10000 },
  );
});

const sampleInput = document.querySelector('#samples input');
sampleInput.addEventListener('change', async () => {
  samples = [...sampleInput.files].slice(0, 6);
  const grid = document.querySelector('#sample-grid');
  const info = await Promise.all(samples.map(async (f) => {
    const meta = parseName(f.name, f.webkitRelativePath);
    let exif = null;
    try { exif = readExif(await f.slice(0, 196608).arrayBuffer()); } catch { /* none */ }
    const t = meta.time ?? exif?.time;
    if (exif?.lat != null && !form.lat.value) { form.lat.value = exif.lat.toFixed(5); form.lon.value = exif.lon.toFixed(5); }
    return { f, t, meta };
  }));
  grid.innerHTML = info.map(({ f, t }) => `<figure><img src="${URL.createObjectURL(f)}" alt=""><figcaption>${t ? new Date(t * 864e5).toISOString().slice(0, 10) : 'no date'}</figcaption></figure>`).join('');
  const timed = info.filter((i) => i.t != null).length;
  document.querySelector('#sample-note').textContent = `${timed} of ${info.length} have a readable capture time${info[0] ? `; naming looks like “${info[0].meta.pattern}”` : ''}. These stay on your device; the folder link is what we use.`;
});

function setError(input, msg) {
  const err = input.closest('.field')?.querySelector('.error');
  if (err) err.textContent = msg || '';
  if (msg) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

function validate() {
  let first = null;
  const need = (name, test, msg) => {
    const el = form[name];
    const ok = test(el.value.trim());
    setError(el, ok ? '' : msg);
    if (!ok && !first) first = el;
  };
  need('name', (v) => v.length > 1, 'Add your name.');
  need('email', (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Add an email we can reply to.');
  need('site', (v) => v.length > 1, 'Name the site.');
  need('lat', (v) => v !== '' && Math.abs(+v) <= 90 && Number.isFinite(+v), 'Latitude between −90 and 90.');
  need('lon', (v) => v !== '' && Math.abs(+v) <= 180 && Number.isFinite(+v), 'Longitude between −180 and 180.');
  need('ecosystem', (v) => !!v, 'Choose the vegetation in view.');
  need('link', (v) => /^https?:\/\/\S+\.\S+/.test(v), 'Paste a link that starts with https://');
  const agree = form.rights.checked && form.people.checked;
  document.querySelector('#agree-err').textContent = agree ? '' : 'Both statements are needed before we can publish the images.';
  if (!agree && !first) first = form.rights;
  first?.focus();
  return !first;
}

form.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid')) setError(e.target, ''); });
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!validate()) return;
  const btn = document.querySelector('#send');
  const status = document.querySelector('#form-status');
  btn.disabled = true;
  btn.textContent = 'Sending…';
  status.textContent = '';
  const fd = Object.fromEntries(new FormData(form).entries());
  try {
    await sendForm(`New camera: ${fd.site}`, {
      ...fd, panel: form.panel.checked ? 'yes' : 'no', ir: form.ir.checked ? 'yes' : 'no', licence,
      samples: samples.map((f) => f.name).join(', ') || 'none',
    });
    form.parentElement.querySelector('.form').replaceWith(Object.assign(document.createElement('div'), {
      className: 'done-card',
      innerHTML: `<span class="tick" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>
        <h2 class="h3">Thanks — ${esc(fd.site)} is in the queue.</h2>
        <p>We will write to ${esc(fd.email)} after looking at the first frames. Meanwhile you can run the folder through the Studio yourself.</p>
        <a class="btn ghost" href="${asset('studio/')}">Open the Studio</a>`,
    }));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    status.textContent = `Could not send: ${err.message} Your entries are still here; try again in a moment.`;
    btn.disabled = false;
    btn.textContent = 'Send the camera details';
  }
});
