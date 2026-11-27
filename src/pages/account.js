import { mountShell, mountFooter, esc, shake, toast } from '../shell.js';
import '../styles/page.css';
import '../styles/account.css';
import { backendReady, onUser, getProfile, saveProfile, signOut, deleteAccount, mySubmissions, explain } from '../backend.js';
import { signInCard } from './signin.js';
import { asset, CONFIG } from '../config.js';

mountShell({ page: 'account/' });
mountFooter();

const app = document.querySelector('#app');
const POSITIONS = ['Student', 'Researcher', 'Faculty', 'Forest or agriculture department', 'Field technician', 'Industry', 'Farmer', 'Other'];
const day = (d) => (d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

if (!backendReady()) {
  app.innerHTML = `<div class="auth-card"><h1 class="heading-4">Accounts are not switched on yet</h1>
    <p class="body">Everything in the Studio works without an account. To send a camera or a message, use <a href="${asset('contribute/')}">Add a camera</a> or write to <a href="mailto:${CONFIG.contactEmail}">${CONFIG.contactEmail}</a>.</p></div>`;
} else {
  app.innerHTML = '<div class="auth-card"><div class="skel" style="height:220px"></div></div>';
  onUser(async (u) => {
    if (!u) { signInCard(app, { lead: 'An account keeps your details with the cameras and messages you send, so we can reply and credit you.' }); return; }
    let profile = null;
    try { profile = await getProfile(u.uid); } catch (err) { toast(explain(err), { error: true }); }
    renderProfile(u, profile);
  });
}

function renderProfile(u, p) {
  const v = (k, d = '') => esc(p?.[k] ?? d);
  const first = !p;
  app.innerHTML = `<div class="acct">
    <header class="acct-head">
      ${u.photoURL ? `<img class="avatar" src="${esc(u.photoURL)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar">${esc((u.displayName || u.email || '?').slice(0, 1).toUpperCase())}</span>`}
      <div><h1 class="heading-4">${esc(u.displayName || p?.name || 'Your account')}</h1><p class="body-sm">${esc(u.email)}${u.emailVerified ? '' : ', not verified yet'}</p></div>
      <button class="btn sm ghost" id="out">Sign out</button>
    </header>
    ${first ? '<p class="note">Finish your profile so we know who sent what. Fields marked optional can stay empty.</p>' : ''}
    <form class="form" id="prof" novalidate>
      <fieldset><legend class="heading-6">About you</legend>
        <div class="row2">
          <label class="field"><span>Full name</span><input class="input" name="name" autocomplete="name" value="${v('name', u.displayName || '')}" required><small class="error"></small></label>
          <label class="field"><span>Email</span><input class="input" value="${esc(u.email)}" disabled></label>
        </div>
        <div class="row2">
          <label class="field"><span>Institution or organisation</span><input class="input" name="affiliation" autocomplete="organization" value="${v('affiliation')}"></label>
          <label class="field"><span>Position</span><select class="select" name="position">${POSITIONS.map((o) => `<option ${p?.position === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
        </div>
        <div class="row2">
          <label class="field"><span>Country</span><input class="input" name="country" autocomplete="country-name" value="${v('country')}"></label>
          <label class="field"><span>Date of birth <em>optional</em></span><input class="input" name="dob" type="date" value="${v('dob')}"></label>
        </div>
      </fieldset>
      <fieldset><legend class="heading-6">Contact <em>optional</em></legend>
        <label class="field"><span>Postal address</span><textarea class="textarea" name="address" rows="3" autocomplete="street-address">${v('address')}</textarea></label>
        <label class="field"><span>Phone</span><input class="input" name="phone" type="tel" autocomplete="tel" value="${v('phone')}"></label>
        <label class="field"><span>Research interests</span><textarea class="textarea" name="interests" rows="3" placeholder="Crops, forest types, regions, methods">${v('interests')}</textarea></label>
      </fieldset>
      <label class="check consent"><input type="checkbox" name="consent" ${p?.consent ? 'checked' : ''}><span>I agree that PhenoAI keeps these details to reply to me and to credit the data I share. Only the site administrators can see them, and I can delete my account here at any time.<small class="error" id="consent-err"></small></span></label>
      <div class="form-foot"><button class="btn lg accent" type="submit" id="save">${first ? 'Save profile' : 'Save changes'}</button><span class="form-msg" role="status" aria-live="polite"></span></div>
    </form>
    <section class="acct-sec"><h2 class="heading-6">What you have sent</h2><div id="mine"><div class="skel" style="height:64px"></div></div></section>
    <section class="acct-sec danger"><h2 class="heading-6">Delete account</h2><p class="body-sm">Removes your profile and sign-in. Messages you sent stay with the team.</p><button class="btn sm ghost" id="del">Delete my account</button></section>
  </div>`;
  const form = app.querySelector('#prof');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = form.name.value.trim();
    const errName = form.name.closest('.field').querySelector('.error');
    errName.textContent = name.length > 1 ? '' : 'Enter your name.';
    app.querySelector('#consent-err').textContent = form.consent.checked ? '' : 'Tick to save your details.';
    if (name.length < 2) { shake(form.name.closest('.field')); form.name.focus(); return; }
    if (!form.consent.checked) { shake(form.querySelector('.consent')); return; }
    const btn = app.querySelector('#save');
    const msg = form.querySelector('.form-msg');
    btn.disabled = true;
    try {
      const fd = Object.fromEntries(new FormData(form).entries());
      await saveProfile(u, { ...fd, name, consent: true });
      msg.textContent = 'Saved.';
      setTimeout(() => { msg.textContent = ''; }, 2400);
    } catch (err) { msg.textContent = explain(err); shake(btn); } finally { btn.disabled = false; }
  });
  app.querySelector('#out').onclick = () => signOut();
  app.querySelector('#del').onclick = async (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Click again to delete for good'; shake(b); return; }
    try { await deleteAccount(); toast('Account deleted.'); } catch (err) { toast(explain(err).includes('recent') ? 'Sign out, sign in again, then delete.' : explain(err), { error: true }); }
  };
  mySubmissions(u.uid).then((rows) => {
    app.querySelector('#mine').innerHTML = rows.length
      ? `<ul class="mine">${rows.map((r) => `<li><b>${esc(r.subject)}</b><span>${day(r.createdAt)}</span><span class="tag ${r.status === 'new' ? '' : 'ok'}">${r.status === 'new' ? 'received' : esc(r.status)}</span></li>`).join('')}</ul>`
      : `<p class="body-sm">Nothing yet. <a href="${asset('contribute/')}">Add a camera</a> or send a message from the <a href="${asset('about/#contact')}">Method page</a>.</p>`;
  }).catch(() => { app.querySelector('#mine').innerHTML = '<p class="body-sm">Could not load your messages.</p>'; });
}
