import{C as e,N as t,O as n,P as r,S as i,T as a,_ as o,a as s,b as c,c as l,f as u,g as d,l as f,p,y as m}from"./shell-CCYxgl19.js";/* empty css             */import{t as h}from"./signin-CIarSXhx.js";f({page:`account/`}),l();var g=document.querySelector(`#app`),_=[`Student`,`Researcher`,`Faculty`,`Forest or agriculture department`,`Field technician`,`Industry`,`Farmer`,`Other`],v=e=>e?e.toLocaleDateString(`en-GB`,{day:`numeric`,month:`short`,year:`numeric`}):``;d()?(g.innerHTML=`<div class="auth-card"><div class="skel" style="height:220px"></div></div>`,e(async e=>{if(!e){h(g,{lead:`An account keeps your details with the cameras and messages you send, so we can reply and credit you.`});return}let t=null;try{t=await c(e.uid)}catch(e){p(m(e),{error:!0})}y(e,t)})):g.innerHTML=`<div class="auth-card"><h1 class="heading-4">Accounts are not switched on yet</h1>
    <p class="body">Everything in the Studio works without an account. To send a camera or a message, use <a href="${r(`contribute/`)}">Add a camera</a> or write to <a href="mailto:${t.contactEmail}">${t.contactEmail}</a>.</p></div>`;function y(e,t){let c=(e,n=``)=>s(t?.[e]??n),l=!t;g.innerHTML=`<div class="acct">
    <header class="acct-head">
      ${e.photoURL?`<img class="avatar" src="${s(e.photoURL)}" alt="" referrerpolicy="no-referrer">`:`<span class="avatar">${s((e.displayName||e.email||`?`).slice(0,1).toUpperCase())}</span>`}
      <div><h1 class="heading-4">${s(e.displayName||t?.name||`Your account`)}</h1><p class="body-sm">${s(e.email)}${e.emailVerified?``:`, not verified yet`}</p></div>
      <button class="btn sm ghost" id="out">Sign out</button>
    </header>
    ${l?`<p class="note">Finish your profile so we know who sent what. Fields marked optional can stay empty.</p>`:``}
    <form class="form" id="prof" novalidate>
      <fieldset><legend class="heading-6">About you</legend>
        <div class="row2">
          <label class="field"><span>Full name</span><input class="input" name="name" autocomplete="name" value="${c(`name`,e.displayName||``)}" required><small class="error"></small></label>
          <label class="field"><span>Email</span><input class="input" value="${s(e.email)}" disabled></label>
        </div>
        <div class="row2">
          <label class="field"><span>Institution or organisation</span><input class="input" name="affiliation" autocomplete="organization" value="${c(`affiliation`)}"></label>
          <label class="field"><span>Position</span><select class="select" name="position">${_.map(e=>`<option ${t?.position===e?`selected`:``}>${e}</option>`).join(``)}</select></label>
        </div>
        <div class="row2">
          <label class="field"><span>Country</span><input class="input" name="country" autocomplete="country-name" value="${c(`country`)}"></label>
          <label class="field"><span>Date of birth <em>optional</em></span><input class="input" name="dob" type="date" value="${c(`dob`)}"></label>
        </div>
      </fieldset>
      <fieldset><legend class="heading-6">Contact <em>optional</em></legend>
        <label class="field"><span>Postal address</span><textarea class="textarea" name="address" rows="3" autocomplete="street-address">${c(`address`)}</textarea></label>
        <label class="field"><span>Phone</span><input class="input" name="phone" type="tel" autocomplete="tel" value="${c(`phone`)}"></label>
        <label class="field"><span>Research interests</span><textarea class="textarea" name="interests" rows="3" placeholder="Crops, forest types, regions, methods">${c(`interests`)}</textarea></label>
      </fieldset>
      <label class="check consent"><input type="checkbox" name="consent" ${t?.consent?`checked`:``}><span>I agree that PhenoAI keeps these details to reply to me and to credit the data I share. Only the site administrators can see them, and I can delete my account here at any time.<small class="error" id="consent-err"></small></span></label>
      <div class="form-foot"><button class="btn lg accent" type="submit" id="save">${l?`Save profile`:`Save changes`}</button><span class="form-msg" role="status" aria-live="polite"></span></div>
    </form>
    <section class="acct-sec"><h2 class="heading-6">What you have sent</h2><div id="mine"><div class="skel" style="height:64px"></div></div></section>
    <section class="acct-sec danger"><h2 class="heading-6">Delete account</h2><p class="body-sm">Removes your profile and sign-in. Messages you sent stay with the team.</p><button class="btn sm ghost" id="del">Delete my account</button></section>
  </div>`;let d=g.querySelector(`#prof`);d.addEventListener(`submit`,async t=>{t.preventDefault();let n=d.name.value.trim(),r=d.name.closest(`.field`).querySelector(`.error`);if(r.textContent=n.length>1?``:`Enter your name.`,g.querySelector(`#consent-err`).textContent=d.consent.checked?``:`Tick to save your details.`,n.length<2){u(d.name.closest(`.field`)),d.name.focus();return}if(!d.consent.checked){u(d.querySelector(`.consent`));return}let i=g.querySelector(`#save`),o=d.querySelector(`.form-msg`);i.disabled=!0;try{let t=Object.fromEntries(new FormData(d).entries());await a(e,{...t,name:n,consent:!0}),o.textContent=`Saved.`,setTimeout(()=>{o.textContent=``},2400)}catch(e){o.textContent=m(e),u(i)}finally{i.disabled=!1}}),g.querySelector(`#out`).onclick=()=>n(),g.querySelector(`#del`).onclick=async e=>{let t=e.currentTarget;if(t.dataset.armed!==`1`)t.dataset.armed=`1`,t.textContent=`Click again to delete for good`,u(t);else try{await o(),p(`Account deleted.`)}catch(e){p(m(e).includes(`recent`)?`Sign out, sign in again, then delete.`:m(e),{error:!0})}},i(e.uid).then(e=>{g.querySelector(`#mine`).innerHTML=e.length?`<ul class="mine">${e.map(e=>`<li><b>${s(e.subject)}</b><span>${v(e.createdAt)}</span><span class="tag ${e.status===`new`?``:`ok`}">${e.status===`new`?`received`:s(e.status)}</span></li>`).join(``)}</ul>`:`<p class="body-sm">Nothing yet. <a href="${r(`contribute/`)}">Add a camera</a> or send a message from the <a href="${r(`about/#contact`)}">Method page</a>.</p>`}).catch(()=>{g.querySelector(`#mine`).innerHTML=`<p class="body-sm">Could not load your messages.</p>`})}