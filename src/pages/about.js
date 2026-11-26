import { mountShell, mountFooter, sendForm, toast } from '../shell.js';
import '../styles/page.css';

mountShell({ page: 'about/' });
mountFooter();

document.querySelector('#copy-bib').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText(document.querySelector('#bib').textContent);
    e.target.textContent = 'Copied';
    setTimeout(() => { e.target.textContent = 'Copy BibTeX'; }, 1800);
  } catch {
    toast('Copy did not work here; select the text instead.', { error: true });
  }
});

const form = document.querySelector('#contact-form');
const err = (el, msg) => {
  el.closest('.field').querySelector('.error').textContent = msg || '';
  if (msg) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
};
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const checks = [
    [form.name, form.name.value.trim().length > 1, 'Add your name.'],
    [form.email, /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.value.trim()), 'Add an email we can reply to.'],
    [form.message, form.message.value.trim().length > 4, 'Write a few words.'],
  ];
  let first = null;
  for (const [el, ok, msg] of checks) { err(el, ok ? '' : msg); if (!ok && !first) first = el; }
  if (first) { first.focus(); return; }
  const btn = document.querySelector('#contact-send');
  const status = document.querySelector('#contact-status');
  btn.disabled = true;
  btn.textContent = 'Sending…';
  try {
    await sendForm(`PhenoAI: ${form.topic.value}`, Object.fromEntries(new FormData(form).entries()));
    form.reset();
    status.textContent = 'Sent. We will reply by email.';
  } catch (ex) {
    status.textContent = `Could not send: ${ex.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send message';
  }
});
form.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid')) err(e.target, ''); });

if (location.hash) setTimeout(() => document.querySelector(location.hash)?.scrollIntoView(), 50);
