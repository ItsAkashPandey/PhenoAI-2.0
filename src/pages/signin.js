// The sign-in card shared by the account page and the admin inbox:
// Google first, email and password second, with password reset.

import { esc, shake } from '../shell.js';
import { signInGoogle, signInEmail, signUpEmail, resetPassword, explain } from '../backend.js';

const GOOGLE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7Z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1 .7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9h-4v3.1A12 12 0 0 0 12 24Z"/><path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.7V6.6h-4a12 12 0 0 0 0 10.8l4-3Z"/><path fill="#EA4335" d="M12 4.8c1.7 0 3.3.6 4.5 1.8l3.4-3.4A12 12 0 0 0 1.4 6.6l4 3.1C6.3 6.9 8.9 4.8 12 4.8Z"/></svg>';

export function signInCard(host, { title = 'Sign in to PhenoAI', lead = '' } = {}) {
  let mode = 'in';
  const render = () => {
    host.innerHTML = `<div class="auth-card">
      <h1 class="heading-4">${esc(mode === 'up' ? 'Create an account' : mode === 'reset' ? 'Reset your password' : title)}</h1>
      ${lead && mode === 'in' ? `<p class="body">${lead}</p>` : ''}
      ${mode !== 'reset' ? `<button class="btn lg ghost block google" type="button" id="g">${GOOGLE}Continue with Google</button>
      <div class="or"><span>or with email</span></div>` : ''}
      <form class="auth-form" novalidate>
        ${mode === 'up' ? '<label class="field"><span>Full name</span><input class="input" name="name" autocomplete="name" required><small class="error"></small></label>' : ''}
        <label class="field"><span>Email</span><input class="input" name="email" type="email" autocomplete="email" required><small class="error"></small></label>
        ${mode !== 'reset' ? `<label class="field"><span>Password</span><input class="input" name="password" type="password" autocomplete="${mode === 'up' ? 'new-password' : 'current-password'}" minlength="8" required><small class="error"></small></label>` : ''}
        <p class="form-msg" role="status" aria-live="polite"></p>
        <button class="btn lg accent block" type="submit">${mode === 'up' ? 'Create account' : mode === 'reset' ? 'Send reset link' : 'Sign in'}</button>
      </form>
      <p class="auth-switch">${mode === 'in' ? 'No account yet? <button type="button" class="link" data-m="up">Create one</button><span aria-hidden="true">,</span> <button type="button" class="link" data-m="reset">forgot password</button>' : '<button type="button" class="link" data-m="in">Back to sign in</button>'}</p>
    </div>`;
    const form = host.querySelector('form');
    const msg = host.querySelector('.form-msg');
    const fail = (el, text) => { msg.textContent = text; msg.classList.add('bad'); shake(el); };
    host.querySelector('#g')?.addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try { await signInGoogle(); } catch (err) { fail(b, explain(err)); } finally { b.disabled = false; }
    });
    host.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.m; render(); host.querySelector('input')?.focus(); }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = ''; msg.classList.remove('bad');
      const email = form.email.value.trim();
      const pw = form.password?.value || '';
      const bad = [];
      if (form.name && form.name.value.trim().length < 2) bad.push([form.name, 'Enter your name.']);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad.push([form.email, 'Enter a valid email.']);
      if (form.password && pw.length < 8) bad.push([form.password, 'Use at least 8 characters.']);
      form.querySelectorAll('.error').forEach((x) => { x.textContent = ''; });
      form.querySelectorAll('[aria-invalid]').forEach((x) => x.removeAttribute('aria-invalid'));
      if (bad.length) {
        for (const [el, t] of bad) { el.setAttribute('aria-invalid', 'true'); el.closest('.field').querySelector('.error').textContent = t; }
        shake(bad[0][0].closest('.field')); bad[0][0].focus(); return;
      }
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        if (mode === 'up') await signUpEmail(email, pw, form.name.value.trim());
        else if (mode === 'reset') { await resetPassword(email); msg.textContent = `If ${email} has an account, a reset link is on its way.`; }
        else await signInEmail(email, pw);
      } catch (err) { fail(btn, explain(err)); } finally { btn.disabled = false; }
    });
  };
  render();
}
