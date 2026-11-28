import { mountShell, mountFooter, sendForm, toast, shake } from '../shell.js';
import '../styles/page.css';

mountShell({ page: 'about/' });
mountFooter();

document.querySelector('#copy-bib').addEventListener('click', async (e) => {
  try {
    await navigator.clipboard.writeText(document.querySelector('#bib').textContent);
    e.target.textContent = 'Copied';
    setTimeout(() => { e.target.textContent = 'Copy BibTeX'; }, 1800);
  } catch {
    toast('Copy failed. Select the text instead.', { error: true });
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
    [form.name, form.name.value.trim().length > 1, 'Enter your name.'],
    [form.email, /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.value.trim()), 'Enter a valid email.'],
    [form.message, form.message.value.trim().length > 4, 'Enter a message.'],
  ];
  let first = null;
  for (const [el, ok, msg] of checks) { err(el, ok ? '' : msg); if (!ok && !first) first = el; }
  if (first) { shake(first.closest('.field')); first.focus(); return; }
  const btn = document.querySelector('#contact-send');
  const status = document.querySelector('#contact-status');
  btn.disabled = true;
  btn.textContent = 'Sending';
  try {
    await sendForm('contact', `PhenoAI: ${form.topic.value}`, Object.fromEntries(new FormData(form).entries()));
    form.reset();
    status.textContent = 'Message sent.';
  } catch (ex) {
    status.textContent = `Not sent: ${ex.message}`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send message';
  }
});
form.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid')) err(e.target, ''); });

if (location.hash) setTimeout(() => document.querySelector(location.hash)?.scrollIntoView(), 50);

// mark the section being read in the contents list: CSS scroll-target-group where supported
// (mirrored to aria-current for screen readers), an IntersectionObserver elsewhere
const links = [...document.querySelectorAll('.toc a')];
const mark = (current) => links.forEach((a) => {
  const on = a === current;
  a.setAttribute('aria-current', on ? 'true' : 'false');
  a.classList.toggle('target-current', on);
});
if (CSS.supports('scroll-target-group: auto')) {
  const sync = () => mark(document.querySelector('.toc a:target-current'));
  sync();
  addEventListener('scrollend', sync);
} else {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) mark(links.find((a) => a.getAttribute('href') === `#${e.target.id}`));
  }, { rootMargin: '-30% 0px -60% 0px' });
  document.querySelectorAll('.prose section[id]').forEach((s) => io.observe(s));
}
