(function(){let e=document.createElement(`link`).relList;if(e&&e.supports&&e.supports(`modulepreload`))return;for(let e of document.querySelectorAll(`link[rel="modulepreload"]`))n(e);new MutationObserver(e=>{for(let t of e)if(t.type===`childList`)for(let e of t.addedNodes)e.tagName===`LINK`&&e.rel===`modulepreload`&&n(e)}).observe(document,{childList:!0,subtree:!0});function t(e){let t={};return e.integrity&&(t.integrity=e.integrity),e.referrerPolicy&&(t.referrerPolicy=e.referrerPolicy),e.crossOrigin===`use-credentials`?t.credentials=`include`:e.crossOrigin===`anonymous`?t.credentials=`omit`:t.credentials=`same-origin`,t}function n(e){if(e.ep)return;e.ep=!0;let n=t(e);fetch(e.href,n)}})();var e=`dnd_token`;function t(){return localStorage.getItem(e)}function n(t){t?localStorage.setItem(e,t):localStorage.removeItem(e)}var r=class extends Error{status;constructor(e,t){super(t),this.status=e}};async function i(e,n,a,o=0){let s={},c=t();c&&(s.authorization=`Bearer ${c}`),a!==void 0&&(s[`content-type`]=`application/json`);let l=await fetch(n,{method:e,headers:s,body:a===void 0?void 0:JSON.stringify(a)});if(l.status===503&&o<4)return await new Promise(e=>setTimeout(e,120*(o+1))),i(e,n,a,o+1);if(l.status===204)return;let u=await l.text(),d=u?JSON.parse(u):void 0;if(!l.ok)throw new r(l.status,d&&d.error||l.statusText);return d}var a={wifiStatus:()=>i(`GET`,`/api/wifi`),wifiScan:()=>i(`GET`,`/api/wifi/scan`),setWifi:(e,t,n)=>i(`POST`,`/api/wifi`,{ssid:e,password:t,ip:n}),factoryReset:()=>i(`POST`,`/api/factory-reset`),reboot:()=>i(`POST`,`/api/reboot`),storage:()=>i(`GET`,`/api/storage`),startGame:(e,t)=>i(`POST`,`/api/game`,{game_name:e,dm_name:t}),endGame:()=>i(`DELETE`,`/api/game`),addUser:e=>i(`POST`,`/api/game/users`,{name:e}),regenJoinCode:e=>i(`POST`,`/api/game/users/${e}/join-code`),join:(e,t)=>i(`POST`,`/api/join`,{code:e,name:t}),games:()=>i(`GET`,`/api/games`),resumeGame:()=>i(`POST`,`/api/games/resume`),reopenArchive:e=>i(`POST`,`/api/archives/${e}/reopen`),state:()=>i(`GET`,`/api/state`),setScene:e=>i(`PUT`,`/api/scene`,{scene:e}),roll:e=>i(`POST`,`/api/dice`,{expr:e}),setMoney:e=>i(`PUT`,`/api/money`,e),createBag:e=>i(`POST`,`/api/bags`,{name:e}),renameBag:(e,t)=>i(`PUT`,`/api/bags/${e}`,{name:t}),deleteBag:e=>i(`DELETE`,`/api/bags/${e}`),addBagItem:(e,t,n,r)=>i(`POST`,`/api/bags/${e}/items`,{name:t,qty:n,notes:r}),deleteBagItem:(e,t)=>i(`DELETE`,`/api/bags/${e}/items/${t}`),setMapAcl:(e,t,n)=>i(`PUT`,`/api/maps/${e}/acl`,{visible_to:t,revealed_all:n}),setMapFog:(e,t,n,r,a)=>i(`PUT`,`/api/maps/${e}/fog`,{enabled:t,w:n,h:r,bits:a}),deleteMap:e=>i(`DELETE`,`/api/maps/${e}`),movePin:(e,t,n,r)=>i(`PUT`,`/api/maps/${e}/pins`,{user_id:t,x:n,y:r}),proposePin:(e,t,n,r)=>i(`PUT`,`/api/maps/${e}/pins/${t}/proposed`,{x:n,y:r}),clearProposal:(e,t)=>i(`DELETE`,`/api/maps/${e}/pins/${t}/proposed`),clearPin:(e,t)=>i(`DELETE`,`/api/maps/${e}/pins/${t}`),createEnemy:(e,t,n,r,a=!0)=>i(`POST`,`/api/maps/${e}/enemies`,{label:t,x:n,y:r,hidden:a}),moveEnemy:(e,t,n)=>i(`PUT`,`/api/maps/${e}/enemies/${t}`,n),deleteEnemy:(e,t)=>i(`DELETE`,`/api/maps/${e}/enemies/${t}`),addQuote:(e,t)=>i(`POST`,`/api/quotes`,{text:e,said_by:t}),deleteQuote:e=>i(`DELETE`,`/api/quotes/${e}`),addContact:(e,t)=>i(`POST`,`/api/contacts`,{name:e,notes:t}),updateContact:(e,t,n)=>i(`PUT`,`/api/contacts/${e}`,{name:t,notes:n}),deleteContact:e=>i(`DELETE`,`/api/contacts/${e}`),async uploadMap(e,t,n){n?.(`processing`,0);let{blob:i,ext:a}=await u(e),s=t.replace(/[^\x20-\x7e]/g,``).slice(0,80);for(let e=0;;e++){n?.(`uploading`,0);try{return await o(i,s,a,n)}catch(t){if(t instanceof r&&t.status===503&&e<6){n?.(`retrying`,0),await new Promise(t=>setTimeout(t,300*(e+1)));continue}throw t}}}};function o(e,n,i,a){let o=t();return new Promise((t,s)=>{let c=new XMLHttpRequest;c.open(`POST`,`/api/maps`),c.setRequestHeader(`x-map-name`,n),c.setRequestHeader(`x-map-ext`,i),c.setRequestHeader(`content-type`,e.type||`application/octet-stream`),o&&c.setRequestHeader(`authorization`,`Bearer ${o}`),c.timeout=6e4,c.upload.onprogress=e=>{e.lengthComputable&&a?.(`uploading`,e.loaded/e.total)},c.onload=()=>{let e=c.responseText,n;try{n=e?JSON.parse(e):void 0}catch{n=void 0}if(c.status>=200&&c.status<300)n&&typeof n.id==`number`?t(n):s(new r(c.status,`device returned an unreadable response`));else{let t=n&&n.error||e&&e.slice(0,200)||c.statusText||`HTTP ${c.status}`;s(new r(c.status,t))}},c.onerror=()=>s(new r(0,`network error — could not reach the device`)),c.ontimeout=()=>s(new r(0,`upload timed out — the device may be busy or the file too large`)),c.send(e)})}var s=1600,c=.8,l=500*1024;async function u(e){let t=(e.name.split(`.`).pop()||`png`).toLowerCase();if(t===`svg`||t===`gif`||e.type===`image/svg+xml`)return{blob:e,ext:t};try{let n=await d(e),{width:r,height:i}=n,a=Math.max(r,i),o=a>s?s/a:1;if(o===1&&e.size<=l)return p(n),{blob:e,ext:t};let u=document.createElement(`canvas`);u.width=Math.max(1,Math.round(r*o)),u.height=Math.max(1,Math.round(i*o));let f=u.getContext(`2d`);if(!f)return p(n),{blob:e,ext:t};f.drawImage(n,0,0,u.width,u.height),p(n);let m=await new Promise(e=>u.toBlob(e,`image/jpeg`,c));return!m||m.size>=e.size?{blob:e,ext:t}:{blob:m,ext:`jpg`}}catch{return{blob:e,ext:t}}}async function d(e){if(typeof createImageBitmap==`function`)try{return await createImageBitmap(e)}catch{}return await f(e)}async function f(e){let t=URL.createObjectURL(e);try{let e=new Image;return await new Promise((n,r)=>{e.onload=()=>n(),e.onerror=()=>r(Error(`image decode failed`)),e.src=t}),typeof e.decode==`function`&&await e.decode().catch(()=>{}),e}finally{URL.revokeObjectURL(t)}}function p(e){typeof ImageBitmap<`u`&&e instanceof ImageBitmap&&e.close()}var m=document.querySelector(`#app`);function h(e){return e.replace(/[&<>"']/g,e=>({"&":`&amp;`,"<":`&lt;`,">":`&gt;`,'"':`&quot;`,"'":`&#39;`})[e])}function g(e,t=document){return t.querySelector(e)}function _(e,t,n,r=document){let i=r.querySelector(e);i&&i.addEventListener(t,n)}function v(e,t){return e.elements.namedItem(t)}function y(e){let n=t()??``;return`${e.url}?token=${encodeURIComponent(n)}`}var ee=Promise.resolve();function b(e,t){ee=ee.then(()=>new Promise(n=>{let r=0,i=!1,a=()=>{i||(i=!0,n())};e.addEventListener(`load`,a,{once:!0}),e.addEventListener(`error`,()=>{r<6?(r++,setTimeout(()=>{e.src=`${y(t)}&_r=${r}`},300*r)):a()}),e.src=y(t)}))}function x(e){if(e<1024)return`${e} B`;let t=[`KB`,`MB`,`GB`,`TB`],n=e/1024,r=0;for(;n>=1024&&r<t.length-1;)n/=1024,r++;return`${n<10?n.toFixed(1):Math.round(n)} ${t[r]}`}function S(e){let t=`giltFace-${e}`;return`
    <svg class="${e}" viewBox="0 0 100 100" role="img" aria-label="A twenty-sided die">
      <defs>
        <linearGradient id="${t}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#2a2130"/>
          <stop offset="1" stop-color="#120d16"/>
        </linearGradient>
      </defs>
      <polygon class="d20-body" points="50,4 89.8,27 89.8,73 50,96 10.2,73 10.2,27" style="fill:url(#${t})"/>
      <polygon class="d20-face" points="28,34 72,34 50,72"/>
      <path class="d20-edge" d="M50,4 L28,34 M50,4 L72,34 M28,34 L72,34
        M10.2,27 L28,34 M89.8,27 L72,34 M28,34 L10.2,73 M72,34 L89.8,73
        M28,34 L50,72 M72,34 L50,72 M10.2,73 L50,72 M89.8,73 L50,72 M50,72 L50,96"/>
      <text class="d20-num" x="50" y="53" text-anchor="middle" dominant-baseline="middle">20</text>
    </svg>`}function C(e,t=`ok`){let n=document.createElement(`div`);n.className=`toast toast--${t}`,n.textContent=e,document.body.appendChild(n),setTimeout(()=>n.classList.add(`toast--show`),10),setTimeout(()=>{n.classList.remove(`toast--show`),setTimeout(()=>n.remove(),300)},2600)}function w(e,t,n){let r=g(`#map-status`);if(r)if(r.hidden=!1,r.className=`map-status map-status--${e}`,e===`loading`){let e=n===void 0?``:`<div class="map-status__bar"><span style="width:${Math.round(n*100)}%"></span></div>`;r.innerHTML=`<span class="map-status__spin" aria-hidden="true"></span>
      <span class="map-status__msg">${h(t)}</span>${e}`}else r.innerHTML=`<span class="map-status__icon" aria-hidden="true">⚠</span>
      <span class="map-status__msg"><strong>Upload failed.</strong> ${h(t)}</span>
      <button type="button" class="map-status__x" aria-label="Dismiss">✕</button>`,r.querySelector(`.map-status__x`)?.addEventListener(`click`,te)}function te(){let e=g(`#map-status`);e&&(e.hidden=!0,e.innerHTML=``)}var T=null,E,D,O=null;async function k(){if(T)try{let e=await a.state();O=e,T(e)}catch(e){e instanceof r&&e.status===401&&(n(null),Q(``))}}var ne=4e3;function A(e){T=e,clearInterval(E),E=window.setInterval(k,ne),k()}function j(){T=null,clearInterval(E),clearInterval(D),D=void 0}function M(e){return`<svg viewBox="0 0 20 16" width="20" height="16" aria-hidden="true">${[0,1,2,3].map(t=>{let n=4+t*3;return`<rect x="${1+t*5}" y="${16-n}" width="3.4" height="${n}" rx="1"
        fill="currentColor" opacity="${t<e?1:.22}"></rect>`}).join(``)}</svg>`}function N(e){if(e.mode!==`sta`||e.state!==`connected`)return e.state===`connecting`?{level:0,label:`Connecting…`,tone:`warn`}:e.mode===`ap`?{level:0,label:`Setup mode`,tone:`warn`}:{level:0,label:`Offline`,tone:`bad`};let t=e.rssi;return t===void 0?{level:3,label:`Connected`,tone:`ok`}:t>=-55?{level:4,label:`Excellent`,tone:`ok`}:t>=-65?{level:3,label:`Good`,tone:`ok`}:t>=-75?{level:2,label:`Fair`,tone:`warn`}:t>=-85?{level:1,label:`Weak`,tone:`warn`}:{level:1,label:`Very weak`,tone:`bad`}}function re(){return`<span class="wifi-wrap">
      <button class="wifi-chip" id="wifi-indicator" type="button" aria-haspopup="dialog"
        aria-expanded="false" title="Wi-Fi signal"><span id="wifi-bars">${M(0)}</span></button>
      <div class="wifi-pop" id="wifi-pop" role="dialog" aria-label="Wi-Fi signal" hidden></div>
    </span>`}function ie(e){let t=g(`#wifi-indicator`);if(!t)return;t.className=`wifi-chip wifi-chip--${e.tone}`;let n=g(`#wifi-bars`,t);n&&(n.innerHTML=M(e.level)),t.setAttribute(`title`,`Wi-Fi: ${e.label}`)}function ae(e){let t=N(e),n=(e,t)=>`<div class="wifi-row"><span class="muted">${e}</span><span>${t}</span></div>`,r=[`<div class="wifi-pop-head"><span class="wifi-chip wifi-chip--${t.tone}">${M(t.level)}</span><div><strong>${h(t.label)}</strong>${e.rssi===void 0?``:` <span class="muted">· ${e.rssi} dBm</span>`}</div></div>`];e.ssid&&r.push(n(`Network`,h(e.ssid)));let i=e.current_ip??e.ip;return i&&r.push(n(`IP address`,h(i))),r.join(``)}function oe(){let e=g(`#wifi-indicator`),t=g(`#wifi-pop`);if(!e||!t)return;let n=async()=>{try{let e=await a.wifiStatus();ie(N(e)),t.hidden||(t.innerHTML=ae(e))}catch{ie({level:0,label:`Unavailable`,tone:`bad`}),t.hidden||(t.innerHTML=`<p class="muted" style="margin:0">Signal unavailable.</p>`)}};e.addEventListener(`click`,r=>{r.stopPropagation();let i=t.hidden;t.hidden=!i,e.setAttribute(`aria-expanded`,String(i)),i&&n()}),n(),clearInterval(D),D=window.setInterval(n,3e4)}function se(){let e=document.querySelector(`#wifi-pop`);e&&!e.hidden&&(e.hidden=!0,document.querySelector(`#wifi-indicator`)?.setAttribute(`aria-expanded`,`false`))}var P=[{id:``,label:`Default`,icon:`📜`},{id:`battle`,label:`In battle`,icon:`⚔️`},{id:`trade`,label:`Trading`,icon:`🪙`},{id:`explore`,label:`Exploring`,icon:`🧭`},{id:`dungeon`,label:`Dungeon`,icon:`🕯️`},{id:`rest`,label:`Resting`,icon:`🏕️`},{id:`social`,label:`Social`,icon:`🎭`},{id:`travel`,label:`Travel`,icon:`🐎`},{id:`boss`,label:`Boss`,icon:`🐉`},{id:`mystery`,label:`Mystery`,icon:`🔮`}],ce=new Set(P.map(e=>e.id)),F=e=>ce.has(e)?e:``;function I(e){let t=F(e);t?document.body.dataset.scene=t:delete document.body.dataset.scene}function le(){return`
    <section class="card">
      <h2><span class="rune">🎬</span> Scene</h2>
      <p class="muted" style="margin:.1rem 0 .7rem">Set the mood — every screen at the table follows.</p>
      <div class="scene-picker" id="scene-picker">
        ${P.map(e=>`<button class="scene-chip" type="button" data-scene="${e.id}"><span class="scene-ico">${e.icon}</span>${h(e.label)}</button>`).join(``)}
      </div>
    </section>`}function L(e){let t=F(e);document.querySelectorAll(`#scene-picker .scene-chip`).forEach(e=>{e.classList.toggle(`is-active`,(e.dataset.scene??``)===t)})}function ue(e){let t=g(`#scene-picker`,e);t&&t.addEventListener(`click`,async e=>{let t=e.target.closest(`.scene-chip`);if(!t)return;let n=t.dataset.scene??``;I(n),L(n),R(n);try{await a.setScene(n),k()}catch(e){C(e instanceof Error?e.message:`could not set scene`,`err`)}})}function R(e){let t=g(`#scene-badge`);if(!t)return;let n=F(e),r=P.find(e=>e.id===n);if(!n||!r){t.setAttribute(`hidden`,``);return}t.removeAttribute(`hidden`),t.innerHTML=`<span class="scene-ico">${r.icon}</span>${h(r.label)}`}function de(){return`
    <section class="card">
      <h2><span class="rune">⚄</span> Dice</h2>
      <form id="dice-form" class="dice">
        <input id="dice-expr" name="expr" placeholder="e.g. 2d20+5" value="d20" autocomplete="off" />
        <button class="btn btn--gold" type="submit">Roll</button>
      </form>
      <div class="chips">
        ${[`d4`,`d6`,`d8`,`d10`,`d12`,`d20`,`d100`,`2d6`].map(e=>`<button class="chip" data-die="${e}">${e}</button>`).join(``)}
      </div>
      <div id="dice-out" class="dice-out"></div>
    </section>`}function z(e){let t=async t=>{try{let n=await a.roll(t),r=g(`#dice-out`,e);r.innerHTML=`<div class="dice-result"><span class="dice-total">${n.total}</span>
        <span class="dice-detail">${h(n.expr)} · [${n.rolls.join(`, `)}]</span></div>`,k()}catch(e){C(e instanceof Error?e.message:`roll failed`,`err`)}};_(`#dice-form`,`submit`,n=>{n.preventDefault();let r=g(`#dice-expr`,e).value.trim();r&&t(r)},e),e.querySelectorAll(`.chip`).forEach(e=>e.addEventListener(`click`,()=>t(e.dataset.die)))}function B(e){return e.log.length?`<ul class="log">`+e.log.slice().reverse().map(e=>`<li><span class="log-icon">${e.kind===`roll`?`⚄`:e.kind===`join`?`➕`:e.kind===`map`?`🗺`:`•`}</span><span class="log-who">${h(e.who)}</span> ${h(e.detail)}</li>`).join(``)+`</ul>`:`<p class="muted">No events yet.</p>`}function V(e){let t=new Uint8Array(e.w*e.h),n=``;try{n=atob(e.bits)}catch{return t}for(let e=0;e<t.length;e++)t[e]=(e>>3<n.length?n.charCodeAt(e>>3):0)>>(e&7)&1;return t}function fe(e,t,n){let r=new Uint8Array(Math.ceil(t*n/8));for(let i=0;i<t*n;i++)e[i]&&(r[i>>3]|=1<<(i&7));let i=``;for(let e=0;e<r.length;e++)i+=String.fromCharCode(r[e]);return btoa(i)}function pe(e,t,n,r){let i=e.getContext(`2d`);if(!i||(i.clearRect(0,0,e.width,e.height),i.drawImage(t,0,0,e.width,e.height),!n||n.w<1||n.h<1))return;let a=V(n),o=document.createElement(`canvas`);o.width=n.w,o.height=n.h;let s=o.getContext(`2d`),c=s.createImageData(n.w,n.h),l=r?150:255;for(let e=0;e<a.length;e++)c.data[e*4]=9,c.data[e*4+1]=8,c.data[e*4+2]=14,c.data[e*4+3]=a[e]===0?l:0;s.putImageData(c,0,0),i.imageSmoothingEnabled=!0,i.drawImage(o,0,0,n.w,n.h,0,0,e.width,e.height)}function H(e,t){let n=document.createElement(`canvas`);n.className=`map-canvas`,n.width=1,n.height=1;let r=new Image;return r.onload=()=>{let i=r.naturalWidth||1,a=r.naturalHeight||1,o=Math.min(1,1024/i);n.width=Math.max(1,Math.round(i*o)),n.height=Math.max(1,Math.round(a*o)),pe(n,r,e.fog,t)},b(r,e),n}var U=[`#6bd5e8`,`#e8a765`,`#c79be0`,`#9fc06f`,`#f2c14e`,`#7f9bf0`,`#e56d8c`,`#8fe0ea`];function me(e){return U[e%U.length]}function W(e){let t=e.trim();return(t?t[0]:`?`).toUpperCase()}function he(e){return O?.players.find(t=>t.id===e)?.name??`Player`}var G=!1;function K(e,t,n){let r=e.getBoundingClientRect(),i=e=>Math.max(0,Math.min(1e3,Math.round(e)));return{x:i((t-r.left)/Math.max(1,r.width)*1e3),y:i((n-r.top)/Math.max(1,r.height)*1e3)}}function q(e,t,n){let r=!1,i=!1,a=0,o=0;e.addEventListener(`pointerdown`,t=>{t.stopPropagation(),t.preventDefault(),r=!0,i=!1,a=t.clientX,o=t.clientY,G=!0,e.setPointerCapture(t.pointerId),e.classList.add(`token--drag`)}),e.addEventListener(`pointermove`,n=>{if(!r)return;(Math.abs(n.clientX-a)>4||Math.abs(n.clientY-o)>4)&&(i=!0);let{x:s,y:c}=K(t,n.clientX,n.clientY);e.style.left=`${s/10}%`,e.style.top=`${c/10}%`}),e.addEventListener(`pointerup`,async a=>{if(!r)return;if(r=!1,G=!1,e.classList.remove(`token--drag`),!i){n.onTap?.();return}let{x:o,y:s}=K(t,a.clientX,a.clientY);try{await n.onMove(o,s)}catch(e){C(e instanceof Error?e.message:`could not move`,`err`),k()}})}function ge(e,t){document.querySelectorAll(`.token-menu`).forEach(e=>e.remove());let n=document.createElement(`div`);n.className=`token-menu`;for(let e of t){let t=document.createElement(`button`);t.className=`btn btn--sm${e.danger?` btn--danger`:``}`,t.textContent=e.label,t.addEventListener(`click`,t=>{t.stopPropagation(),n.remove(),e.onClick()}),n.appendChild(t)}e.appendChild(n);let r=e=>{n.contains(e.target)||(n.remove(),document.removeEventListener(`pointerdown`,r,!0))};setTimeout(()=>document.addEventListener(`pointerdown`,r,!0),0)}function _e(e,t){document.querySelectorAll(`.token-menu`).forEach(e=>e.remove());let n=document.createElement(`div`);n.className=`token-menu token-menu--input`;let r=document.createElement(`input`);r.type=`text`,r.placeholder=t.placeholder??``,r.value=t.value??``;let i=document.createElement(`button`);i.className=`btn btn--gold btn--sm`,i.textContent=`Save`,n.appendChild(r),n.appendChild(i),e.appendChild(n),r.focus(),r.select();let a=e=>{n.contains(e.target)||(n.remove(),document.removeEventListener(`pointerdown`,a,!0))},o=()=>{let e=r.value.trim();n.remove(),document.removeEventListener(`pointerdown`,a,!0),t.onSubmit(e)};i.addEventListener(`click`,e=>{e.stopPropagation(),o()}),r.addEventListener(`keydown`,e=>{e.key===`Enter`&&(e.preventDefault(),o())}),setTimeout(()=>document.addEventListener(`pointerdown`,a,!0),0)}function J(e,t,n,r){if(G)return;let i=O?.me;e.querySelectorAll(`.token`).forEach(e=>e.remove()),t&&(t.innerHTML=``);let o=n.fog,s=!i?.is_dm&&o&&o.w>=1&&o.h>=1?V(o):null,c=(e,t)=>{if(!s||!o)return!1;let n=Math.min(o.w-1,Math.max(0,Math.floor(e/1e3*o.w))),r=Math.min(o.h-1,Math.max(0,Math.floor(t/1e3*o.h)));return s[r*o.w+n]===0};for(let t of n.enemies){if(c(t.x,t.y))continue;let o=document.createElement(`div`);o.className=`token token--enemy${t.hidden?` token--hidden`:``}`,o.style.left=`${t.x/10}%`,o.style.top=`${t.y/10}%`,o.innerHTML=`<span class="token-face">${t.label?h(W(t.label)):`☠`}</span>`,o.title=`${t.label||`Enemy`}${t.hidden?` (hidden)`:``}`,e.appendChild(o),r&&i?.is_dm&&q(o,e,{onMove:(e,r)=>a.moveEnemy(n.id,t.id,{x:e,y:r}).then(()=>k()),onTap:()=>ve(o,n,t)})}for(let o of n.pins){let s=me(o.user_id),c=he(o.user_id),l=i?o.user_id===i.id:!1,u=r&&(l||!!i?.is_dm);if(o.proposed){if(t){let e=document.createElementNS(`http://www.w3.org/2000/svg`,`line`);e.setAttribute(`x1`,String(o.x/10)),e.setAttribute(`y1`,String(o.y/10)),e.setAttribute(`x2`,String(o.proposed.x/10)),e.setAttribute(`y2`,String(o.proposed.y/10)),e.setAttribute(`class`,`token-line`),e.setAttribute(`stroke`,s),t.appendChild(e)}let r=document.createElement(`div`);r.className=`token token--proposed`,r.style.left=`${o.proposed.x/10}%`,r.style.top=`${o.proposed.y/10}%`,r.style.setProperty(`--pin`,s),r.innerHTML=`<span class="token-face">${h(W(c))}</span>`,r.title=`${c} — proposed move`,e.appendChild(r),u&&q(r,e,{onMove:(e,t)=>a.proposePin(n.id,o.user_id,e,t).then(()=>k())})}let d=document.createElement(`div`);d.className=`token token--pin${l?` token--mine`:``}`,d.style.left=`${o.x/10}%`,d.style.top=`${o.y/10}%`,d.style.setProperty(`--pin`,s),d.innerHTML=`<span class="token-face">${h(W(c))}</span>`,d.title=c,e.appendChild(d),u&&q(d,e,{onMove:(e,t)=>a.movePin(n.id,o.user_id,e,t).then(()=>k()),onTap:()=>ye(d,n,o,l)})}}function ve(e,t,n){ge(e,[{label:n.hidden?`👁 Reveal to players`:`🙈 Hide from players`,onClick:()=>a.moveEnemy(t.id,n.id,{x:n.x,y:n.y,hidden:!n.hidden}).then(()=>k()).catch(e=>C(e instanceof Error?e.message:`could not update`,`err`))},{label:`✎ Rename`,onClick:()=>_e(e,{placeholder:`Enemy name`,value:n.label,onSubmit:e=>{e&&a.moveEnemy(t.id,n.id,{x:n.x,y:n.y,label:e}).then(()=>k()).catch(e=>C(e instanceof Error?e.message:`could not rename`,`err`))}})},{label:`✕ Remove`,danger:!0,onClick:()=>a.deleteEnemy(t.id,n.id).then(()=>k()).catch(e=>C(e instanceof Error?e.message:`could not remove`,`err`))}])}function ye(e,t,n,r){let i=[];r&&i.push({label:n.proposed?`⚑ Move proposal`:`⚑ Propose a move`,onClick:()=>{X(`propose`),C(`Tap the map to show where you might go`)}}),n.proposed&&i.push({label:`⚑ Clear proposal`,onClick:()=>a.clearProposal(t.id,n.user_id).then(()=>k()).catch(e=>C(e instanceof Error?e.message:`could not clear`,`err`))}),i.push({label:`✕ Remove pin`,danger:!0,onClick:()=>a.clearPin(t.id,n.user_id).then(()=>k()).catch(e=>C(e instanceof Error?e.message:`could not remove`,`err`))}),ge(e,i)}function be(e){return JSON.stringify(e.map(e=>({id:e.id,name:e.name,revealed_all:e.revealed_all,visible_to:e.visible_to,fog:e.fog})))}function xe(e,t){e.classList.add(`token-host`);let n=document.createElementNS(`http://www.w3.org/2000/svg`,`svg`);n.setAttribute(`class`,`token-lines`),n.setAttribute(`viewBox`,`0 0 100 100`),n.setAttribute(`preserveAspectRatio`,`none`),n.setAttribute(`data-lines`,String(t));let r=document.createElement(`div`);r.className=`token-layer`,r.setAttribute(`data-tokens`,String(t)),e.appendChild(n),e.appendChild(r)}function Se(e){for(let t of e){let e=document.querySelector(`.token-layer[data-tokens="${t.id}"]`),n=document.querySelector(`.token-lines[data-lines="${t.id}"]`);e&&J(e,n,t,!1)}}function Ce(e){let t=document,n=e;t.fullscreenElement||t.webkitFullscreenElement?(t.exitFullscreen??t.webkitExitFullscreen)?.call(t):(n.requestFullscreen??n.webkitRequestFullscreen)?.call(n)}var Y=null;function we(){let e=g(`#lightbox`);if(!e)return;let t=document;(t.fullscreenElement||t.webkitFullscreenElement)&&(t.exitFullscreen??t.webkitExitFullscreen)?.call(t),e.setAttribute(`hidden`,``),e.innerHTML=``,Y=null}function Te(){_(`#lightbox`,`click`,e=>{let t=e.target;(t.id===`lightbox`||t.closest(`[data-close]`))&&we()})}function X(e){if(!Y)return;Y.mode=e,document.querySelectorAll(`.token-tools [data-mode]`).forEach(t=>{t.classList.toggle(`is-on`,t.dataset.mode===e)});let t={idle:O?.me.is_dm?`Drag any token to move it. Add enemies and reveal them from the map card.`:`Drag your pin to move it. Tap it to propose a move or remove it.`,place:`Tap the map to set your position.`,propose:`Tap the map to show where you might go.`};Y.hint.textContent=t[e]}function Ee(e){if(!Y||G)return;let t=e.maps.find(e=>e.id===Y.map.id);if(!t){we();return}Y.map=t,J(Y.layer,Y.lines,t,!0)}function De(e,t=!1){let n=g(`#lightbox`);if(!n)return;e=O?.maps.find(t=>t.id===e.id)??e,n.innerHTML=``;let r=document.createElement(`div`);r.className=`lightbox-inner`;let i=O?.me,o=document.createElement(`div`);o.className=`token-tools`;let s=i?e.pins.find(e=>e.user_id===i.id):void 0,c=[];i&&!i.is_dm&&(c.push(`<button class="btn btn--sm" data-mode="place">📍 ${s?`Move`:`Place`} my pin</button>`),s&&c.push(`<button class="btn btn--sm" data-mode="propose">⚑ Propose spot</button>`)),o.innerHTML=`${c.length?`<div class="token-tools-row">${c.join(``)}</div>`:``}<span class="token-hint muted"></span>`;let l=document.createElement(`div`);l.className=`token-stage`;let u=H(e,t);u.classList.add(`map-canvas--full`),l.appendChild(u);let d=document.createElement(`div`);d.className=`token-layer token-layer--live`;let f=document.createElementNS(`http://www.w3.org/2000/svg`,`svg`);f.setAttribute(`class`,`token-lines`),f.setAttribute(`viewBox`,`0 0 100 100`),f.setAttribute(`preserveAspectRatio`,`none`),l.appendChild(f),l.appendChild(d),r.appendChild(o),r.appendChild(l),n.appendChild(r);let p=document.createElement(`div`);p.className=`lightbox-controls`,p.innerHTML=`<button class="btn btn--gold btn--sm" data-fs>⛶ Full screen</button>
    <button class="btn btn--ghost btn--sm" data-close>✕ Close</button>`,p.querySelector(`[data-fs]`).addEventListener(`click`,e=>{e.stopPropagation(),Ce(n)}),n.appendChild(p),Y={map:e,preview:t,layer:d,lines:f,hint:o.querySelector(`.token-hint`),mode:`idle`},o.querySelectorAll(`[data-mode]`).forEach(e=>e.addEventListener(`click`,t=>{t.stopPropagation();let n=e.dataset.mode;X(Y?.mode===n?`idle`:n)})),d.addEventListener(`click`,async t=>{let n=t.target;if(n.closest(`.token`)||n.closest(`.token-menu`)||!Y||Y.mode===`idle`||!i)return;let{x:r,y:o}=K(d,t.clientX,t.clientY),s=Y.mode;try{s===`place`?await a.movePin(e.id,i.id,r,o):await a.proposePin(e.id,i.id,r,o),X(`idle`),k()}catch(e){C(e instanceof Error?e.message:`could not update`,`err`)}}),J(d,f,e,!0),X(`idle`),n.removeAttribute(`hidden`)}function Oe(e,t=!1){De(e,t);let n=g(`#lightbox`);n&&Ce(n)}function ke(e){let t=document.createElement(`div`);t.className=`modal`,t.innerHTML=`
    <div class="modal-panel modal-panel--wide">
      <div class="modal-head"><strong>Reveal areas — ${h(e.name)}</strong>
        <button class="btn btn--ghost btn--sm" data-close>✕</button></div>
      <p class="muted fog-hint">Paint to reveal. Whatever you leave dark stays hidden from players.</p>
      <div class="fog-stage"><canvas class="fog-canvas"></canvas></div>
      <div class="fog-tools">
        <span class="seg">
          <button class="chip is-on" data-mode="reveal">Reveal</button>
          <button class="chip" data-mode="hide">Hide</button>
        </span>
        <label class="fog-brush">Brush <input type="range" min="6" max="90" value="30" data-brush/></label>
        <button class="btn btn--sm" data-all>Reveal all</button>
        <button class="btn btn--sm" data-none>Hide all</button>
        <span class="fog-spacer"></span>
        <button class="btn btn--ghost btn--sm" data-off>Turn off fog</button>
        <button class="btn btn--gold btn--sm" data-save>Save</button>
      </div>
    </div>`,document.body.appendChild(t);let n=t.querySelector(`canvas`),r=n.getContext(`2d`),i=0,o=0,s=new Uint8Array,c=`reveal`,l=30,u=!1,d=new Image,f=()=>{r.clearRect(0,0,n.width,n.height),r.drawImage(d,0,0,n.width,n.height);let e=document.createElement(`canvas`);e.width=i,e.height=o;let t=e.getContext(`2d`),a=t.createImageData(i,o);for(let e=0;e<s.length;e++)a.data[e*4]=9,a.data[e*4+1]=8,a.data[e*4+2]=14,a.data[e*4+3]=s[e]===0?150:0;t.putImageData(a,0,0),r.imageSmoothingEnabled=!0,r.drawImage(e,0,0,i,o,0,0,n.width,n.height)};d.onload=()=>{let r=t.querySelector(`.fog-stage`),a=d.naturalWidth||1,c=d.naturalHeight||1,l=Math.min(r.clientWidth||640,a),u=Math.round(window.innerHeight*.58),p=l,m=Math.round(l*c/a);m>u&&(m=u,p=Math.round(u*a/c)),n.width=p,n.height=m,e.fog&&e.fog.w>0&&e.fog.h>0?(i=e.fog.w,o=e.fog.h,s=V(e.fog)):(a>=c?(i=80,o=Math.max(1,Math.round(80*c/a))):(o=80,i=Math.max(1,Math.round(80*a/c))),s=new Uint8Array(i*o)),f()},b(d,e);let p=(e,t)=>{if(!i||!o)return;let r=n.getBoundingClientRect(),a=(e-r.left)*(n.width/r.width),u=(t-r.top)*(n.height/r.height),d=n.width/i,p=n.height/o,m=+(c===`reveal`),h=Math.ceil(l/d)+1,g=Math.ceil(l/p)+1,_=Math.floor(a/d),v=Math.floor(u/p);for(let e=v-g;e<=v+g;e++)for(let t=_-h;t<=_+h;t++){if(e<0||t<0||e>=o||t>=i)continue;let n=(t+.5)*d-a,r=(e+.5)*p-u;n*n+r*r<=l*l&&(s[e*i+t]=m)}f()},m=e=>{u=!0,n.setPointerCapture(e.pointerId),p(e.clientX,e.clientY),e.preventDefault()},g=e=>{u&&p(e.clientX,e.clientY)},_=()=>{u=!1};n.addEventListener(`pointerdown`,m),n.addEventListener(`pointermove`,g),window.addEventListener(`pointerup`,_);let v=()=>{window.removeEventListener(`pointerup`,_),t.remove()};t.querySelector(`[data-close]`).addEventListener(`click`,v),t.addEventListener(`click`,e=>{e.target===t&&v()}),t.querySelectorAll(`[data-mode]`).forEach(e=>e.addEventListener(`click`,()=>{c=e.dataset.mode,t.querySelectorAll(`[data-mode]`).forEach(t=>t.classList.toggle(`is-on`,t===e))})),t.querySelector(`[data-brush]`).addEventListener(`input`,e=>{l=Number(e.target.value)}),t.querySelector(`[data-all]`).addEventListener(`click`,()=>{s.fill(1),f()}),t.querySelector(`[data-none]`).addEventListener(`click`,()=>{s.fill(0),f()}),t.querySelector(`[data-off]`).addEventListener(`click`,async()=>{try{await a.setMapFog(e.id,!1,0,0,``),C(`Fog removed — the whole map is visible.`),v(),k()}catch(e){C(e instanceof Error?e.message:`could not update`,`err`)}}),t.querySelector(`[data-save]`).addEventListener(`click`,async()=>{if(!(!i||!o))try{await a.setMapFog(e.id,!0,i,o,fe(s,i,o)),C(`Reveal saved.`),v(),k()}catch(e){C(e instanceof Error?e.message:`could not save`,`err`)}})}function Ae(e,t){return e.items.length?`<ul class="${t?`bag bag--sm`:`bag`}">`+e.items.map(e=>`<li><span class="qty-badge">${e.qty}×</span><span class="bag-name">${h(e.name)}</span>${e.notes?`<span class="muted">${h(e.notes)}</span>`:``}</li>`).join(``)+`</ul>`:`<p class="muted">Empty.</p>`}function je(e){let t=e.players.filter(t=>t.joined&&!t.is_dm&&t.id!==e.me.id);return t.length?t.map(e=>{let t=e.bags??[],n=t.reduce((e,t)=>e+t.items.length,0)?t.filter(e=>e.items.length).map(e=>`<div class="party-subbag"><span class="party-bagname">${h(e.name)}</span>${Ae(e,!0)}</div>`).join(``):`<p class="muted">Carrying nothing yet.</p>`;return`<div class="party-bag"><h3><span class="rune">🎒</span> ${h(e.name)}</h3>${n}</div>`}).join(``):`<p class="muted">No other adventurers have joined yet.</p>`}var Me=[`pp`,`gp`,`sp`,`cp`];function Ne(e){let t=Me.filter(t=>e[t]>0).map(t=>`<span class="coin coin--${t}">${e[t].toLocaleString()} ${t}</span>`);return t.length?t.join(``):`<span class="muted">empty</span>`}function Pe(e){return e.pp*10+e.gp+e.sp/10+e.cp/100}function Fe(e){return e.reduce((e,t)=>({pp:e.pp+t.purse.pp,gp:e.gp+t.purse.gp,sp:e.sp+t.purse.sp,cp:e.cp+t.purse.cp}),{pp:0,gp:0,sp:0,cp:0})}function Ie(){return`
    <section class="card">
      <h2><span class="rune">🪙</span> Coffers</h2>
      <div id="coffers-party"></div>
      <form id="money-form" class="money-form">
        <span class="money-form-label">My purse</span>
        <label class="coin-field coin--pp">PP<input name="pp" type="number" min="0" value="0" inputmode="numeric" /></label>
        <label class="coin-field coin--gp">GP<input name="gp" type="number" min="0" value="0" inputmode="numeric" /></label>
        <label class="coin-field coin--sp">SP<input name="sp" type="number" min="0" value="0" inputmode="numeric" /></label>
        <label class="coin-field coin--cp">CP<input name="cp" type="number" min="0" value="0" inputmode="numeric" /></label>
        <button class="btn btn--gold btn--sm" type="submit">Save</button>
      </form>
    </section>`}function Le(e){let t=g(`#money-form`,e);t&&t.addEventListener(`submit`,async e=>{e.preventDefault();let n=e=>Math.max(0,Math.floor(Number(v(t,e).value)||0));try{await a.setMoney({pp:n(`pp`),gp:n(`gp`),sp:n(`sp`),cp:n(`cp`)}),t.dataset.init=``,k(),C(`Purse updated.`)}catch(e){C(e instanceof Error?e.message:`could not update purse`,`err`)}})}function Re(e){let t=g(`#coffers-party`);if(t){let n=e.players.filter(e=>e.joined||e.is_dm),r=Fe(n),i=JSON.stringify(n.map(e=>[e.id,e.name,e.purse]));if(t.dataset.sig!==i){t.dataset.sig=i;let e=n.map(e=>`<div class="coffer-row"><span class="coffer-who">${h(e.name)}${e.is_dm?` <span class="muted">· DM</span>`:``}</span><span class="coins">${Ne(e.purse)}</span></div>`).join(``);t.innerHTML=`
        <div class="coffers-total">
          <div><span class="muted">Party total</span>
            <span class="coffers-gp">≈ ${Pe(r).toLocaleString(void 0,{maximumFractionDigits:2})} gp</span></div>
          <div class="coins">${Ne(r)}</div>
        </div>
        <div class="coffers-list">${e||`<p class="muted">No coin yet.</p>`}</div>`}}let n=g(`#money-form`);n&&!n.dataset.init&&(n.dataset.init=`1`,Me.forEach(t=>{let r=v(n,t);r&&(r.value=String(e.me.purse[t]))}))}function ze(e){let t=g(`#bags`);if(!t)return;let n=e.me.bags??[],r=JSON.stringify(n);if(t.dataset.sig===r)return;if(t.dataset.sig=r,!n.length){t.innerHTML=`<p class="muted">No bags yet — add one below to start stashing loot.</p>`;return}let i=n.length>1;t.innerHTML=n.map(e=>{let t=e.items.length?`<ul class="bag">`+e.items.map(t=>`<li><span class="qty-badge">${t.qty}×</span><span class="bag-name">${h(t.name)}</span>${t.notes?`<span class="muted">${h(t.notes)}</span>`:``}
              <button class="btn btn--ghost btn--sm" data-del-item="${t.id}" data-bag="${e.id}">✕</button></li>`).join(``)+`</ul>`:`<p class="muted">Empty.</p>`;return`<div class="bagbox">
        <div class="bagbox-head">
          <span class="bagbox-name"><span class="rune">🎒</span> ${h(e.name)}</span>
          <span class="bagbox-tools">
            <button class="btn btn--ghost btn--sm" data-rename-bag="${e.id}" title="Rename bag">✎</button>
            ${i?`<button class="btn btn--ghost btn--sm" data-del-bag="${e.id}" title="Discard bag">✕</button>`:``}
          </span>
        </div>
        ${t}
        <form class="bagform" data-add-item="${e.id}">
          <input name="name" placeholder="Item" required />
          <input name="qty" type="number" min="1" value="1" class="qty" />
          <input name="notes" placeholder="Notes" />
          <button class="btn btn--sm" type="submit">Add</button>
        </form>
      </div>`}).join(``),t.querySelectorAll(`form[data-add-item]`).forEach(e=>e.addEventListener(`submit`,async t=>{if(t.preventDefault(),v(e,`name`).value.trim())try{await a.addBagItem(Number(e.dataset.addItem),v(e,`name`).value,Number(v(e,`qty`).value)||1,v(e,`notes`).value),k()}catch(e){C(e instanceof Error?e.message:`could not add`,`err`)}})),t.querySelectorAll(`[data-del-item]`).forEach(e=>e.addEventListener(`click`,async()=>{try{await a.deleteBagItem(Number(e.dataset.bag),Number(e.dataset.delItem)),k()}catch(e){C(e instanceof Error?e.message:`could not remove`,`err`)}})),t.querySelectorAll(`[data-rename-bag]`).forEach(e=>e.addEventListener(`click`,async()=>{let t=n.find(t=>t.id===Number(e.dataset.renameBag)),r=prompt(`Rename bag:`,t?.name??``);if(!(r===null||!r.trim()))try{await a.renameBag(Number(e.dataset.renameBag),r.trim()),k()}catch(e){C(e instanceof Error?e.message:`could not rename`,`err`)}})),t.querySelectorAll(`[data-del-bag]`).forEach(e=>e.addEventListener(`click`,async()=>{let t=n.find(t=>t.id===Number(e.dataset.delBag)),r=t?.items.length??0,i=r?`Discard “${t?.name}” and the ${r} item${r===1?``:`s`} inside?`:`Discard “${t?.name}”?`;if(confirm(i))try{await a.deleteBag(Number(e.dataset.delBag)),k()}catch(e){C(e instanceof Error?e.message:`could not discard`,`err`)}}))}function Be(){return`
    <section class="card">
      <h2><span class="rune">💬</span> Quotes</h2>
      <form id="quote-form" class="bagform">
        <input name="text" placeholder="“Memorable line…”" required />
        <input name="said_by" placeholder="Who said it?" />
        <button class="btn" type="submit">Post</button>
      </form>
      <div id="quotes"></div>
    </section>`}function Ve(e){_(`#quote-form`,`submit`,async e=>{e.preventDefault();let t=e.target;if(v(t,`text`).value.trim())try{await a.addQuote(v(t,`text`).value,v(t,`said_by`).value),t.reset(),k()}catch(e){C(e instanceof Error?e.message:`could not post`,`err`)}},e)}function He(e){let t=g(`#quotes`);t&&(t.innerHTML=e.quotes.length?`<ul class="quotes">`+e.quotes.slice().reverse().map(t=>{let n=t.posted_by_id===e.me.id||e.me.is_dm;return`<li class="quote"><blockquote>“${h(t.text)}”</blockquote>
            <div class="quote-meta">${t.said_by?`<span class="quote-said">— ${h(t.said_by)}</span>`:``}<span class="muted">via ${h(t.posted_by)}</span>${n?`<button class="btn btn--ghost btn--sm" data-del-quote="${t.id}">✕</button>`:``}</div></li>`}).join(``)+`</ul>`:`<p class="muted">No quotes yet — immortalize the party's best lines.</p>`,t.querySelectorAll(`[data-del-quote]`).forEach(e=>e.addEventListener(`click`,async()=>{try{await a.deleteQuote(Number(e.dataset.delQuote)),k()}catch(e){C(e instanceof Error?e.message:`could not delete`,`err`)}})))}function Ue(){return`
    <section class="card">
      <h2><span class="rune">📇</span> Contacts</h2>
      <form id="contact-form" class="bagform">
        <input name="name" placeholder="Name (NPC, ally…)" required />
        <input name="notes" placeholder="Notes" />
        <button class="btn" type="submit">Add</button>
      </form>
      <div id="contacts"></div>
    </section>`}function We(e){_(`#contact-form`,`submit`,async e=>{e.preventDefault();let t=e.target;if(v(t,`name`).value.trim())try{await a.addContact(v(t,`name`).value,v(t,`notes`).value),t.reset(),k()}catch(e){C(e instanceof Error?e.message:`could not add`,`err`)}},e)}function Ge(e){let t=g(`#contacts`);t&&(t.innerHTML=e.contacts.length?`<ul class="contacts">`+e.contacts.slice().reverse().map(t=>{let n=t.added_by_id===e.me.id||e.me.is_dm;return`<li class="contact">
            <div class="row"><strong>${h(t.name)}</strong>
              <span class="contact-actions">
                <button class="btn btn--ghost btn--sm" data-edit-contact="${t.id}">✎</button>
                ${n?`<button class="btn btn--ghost btn--sm" data-del-contact="${t.id}">✕</button>`:``}</span></div>
            <div class="contact-notes">${t.notes?h(t.notes):`<span class="muted">No notes yet.</span>`}</div>
            <span class="muted contact-by">added by ${h(t.added_by)}</span></li>`}).join(``)+`</ul>`:`<p class="muted">No contacts yet — keep track of the folk you meet.</p>`,t.querySelectorAll(`[data-del-contact]`).forEach(e=>e.addEventListener(`click`,async()=>{if(confirm(`Delete this contact?`))try{await a.deleteContact(Number(e.dataset.delContact)),k()}catch(e){C(e instanceof Error?e.message:`could not delete`,`err`)}})),t.querySelectorAll(`[data-edit-contact]`).forEach(t=>t.addEventListener(`click`,()=>{let n=e.contacts.find(e=>e.id===Number(t.dataset.editContact));n&&Ke(n)})))}function Ke(e){let t=document.createElement(`div`);t.className=`modal`,t.innerHTML=`
    <div class="modal-panel">
      <div class="modal-head"><strong>Edit contact</strong>
        <button class="btn btn--ghost btn--sm" data-close>✕</button></div>
      <label>Name<input data-name value="${h(e.name)}" /></label>
      <label>Notes<textarea data-notes rows="6">${h(e.notes)}</textarea></label>
      <div class="modal-foot">
        <button class="btn btn--ghost btn--sm" data-close>Cancel</button>
        <button class="btn btn--gold btn--sm" data-save>Save</button></div>
    </div>`,document.body.appendChild(t);let n=()=>t.remove();t.querySelectorAll(`[data-close]`).forEach(e=>e.addEventListener(`click`,n)),t.addEventListener(`click`,e=>{e.target===t&&n()}),t.querySelector(`[data-save]`).addEventListener(`click`,async()=>{let r=t.querySelector(`[data-name]`).value.trim(),i=t.querySelector(`[data-notes]`).value;if(!r){C(`Name is required`,`err`);return}try{await a.updateContact(e.id,r,i),n(),k()}catch(e){C(e instanceof Error?e.message:`could not save`,`err`)}})}function qe(){j(),I(``),m.innerHTML=`
    <div class="hall">
      <div class="tome">
        <div class="tome-crest">${S(`emblem`)}</div>
        <header class="tome-head">
          <p class="tome-eyebrow">Est. at your table</p>
          <h1 class="title">The Adventurer's Table</h1>
          <p class="subtitle">Your party's grimoire, kept by candlelight and hosted at home.</p>
        </header>
        <div class="spread">
          <section class="leaf">
            <h2 class="rubric"><span class="rune">🎲</span> Take up the screen</h2>
            <p class="leaf-flavor">Open a new campaign and run the table as Dungeon Master.</p>
            <form id="start-form" class="stack">
              <label>Campaign name<input name="game" placeholder="Curse of Strahd" required /></label>
              <label>Your name<input name="dm" placeholder="Dungeon Master" required /></label>
              <button class="btn btn--gold" type="submit">Begin the campaign</button>
            </form>
          </section>
          <div class="binding" aria-hidden="true"></div>
          <section class="leaf">
            <h2 class="rubric"><span class="rune">🛡</span> Pull up a chair</h2>
            <p class="leaf-flavor">Join a party already gathered with the code your DM shared.</p>
            <form id="join-form" class="stack">
              <label>Join code<input name="code" placeholder="ABC123" required style="text-transform:uppercase" /></label>
              <label>Your name<input name="name" placeholder="Tavern-goer" /></label>
              <button class="btn btn--ink" type="submit">Join the party</button>
            </form>
          </section>
        </div>
        <div id="games-panel"></div>
        <footer class="tome-foot"><span class="tome-foot-mark">✦</span></footer>
      </div>
    </div>`,_(`#start-form`,`submit`,async e=>{e.preventDefault();let t=e.target;try{n((await a.startGame(v(t,`game`).value,v(t,`dm`).value)).token),Q(`dm`)}catch(e){C(e instanceof Error?e.message:`could not start`,`err`)}}),_(`#join-form`,`submit`,async e=>{e.preventDefault();let t=e.target;try{n((await a.join(v(t,`code`).value,v(t,`name`).value)).token),Q(`play`)}catch(e){C(e instanceof Error?e.message:`could not join`,`err`)}}),Je()}async function Je(){let e=g(`#games-panel`);if(!e)return;let t;try{t=await a.games()}catch{e.innerHTML=``;return}let r=[];if(t.active){let e=t.active.players;r.push(`<div class="game-row game-row--active">
      <div class="game-meta"><span class="game-badge game-badge--live">Now playing</span>
        <strong>${h(t.active.name)}</strong>
        <span class="muted">${e} player${e===1?``:`s`}</span></div>
      <button class="btn btn--gold btn--sm" data-resume="1">Resume as DM</button></div>`)}for(let e of[...t.archives].reverse())r.push(`<div class="game-row">
      <div class="game-meta"><span class="game-badge">Past</span><strong>${h(e.name)}</strong></div>
      <button class="btn btn--ink btn--sm" data-reopen="${e.id}">Reopen as DM</button></div>`);if(!r.length){e.innerHTML=``;return}e.innerHTML=`<section class="card games-card">
    <h2><span class="rune">📖</span> Your tables</h2>
    ${r.join(``)}
  </section>`,e.querySelector(`[data-resume]`)?.addEventListener(`click`,async()=>{try{n((await a.resumeGame()).token),Q(`dm`)}catch(e){C(e instanceof Error?e.message:`could not resume`,`err`)}}),e.querySelectorAll(`[data-reopen]`).forEach(e=>e.addEventListener(`click`,async()=>{if(confirm(`Reopen this game as DM?

The party, their loot and coin, quotes, and contacts return. Maps are not restored, and players will need a fresh join code.`))try{n((await a.reopenArchive(Number(e.dataset.reopen))).token),C(`Game reopened — welcome back.`),Q(`dm`)}catch(e){C(e instanceof Error?e.message:`could not reopen`,`err`)}}))}function Ye(e){return e>=-55?4:e>=-65?3:e>=-72?2:1}function Xe(e){return[`—`,`Weak`,`Fair`,`Good`,`Excellent`][Ye(e)]}function Ze(e){let t=Ye(e),n=``;for(let e=1;e<=4;e++)n+=`<i${e<=t?` class="on"`:``}></i>`;return`<span class="sig sig--${t}" title="${e} dBm (${Xe(e)})">${n}</span>`}function Qe(e){let t=e=>`<span class="dot dot--${e}"></span>`;return e.state?e.mode===`sta`&&e.state===`connected`?`<div class="status-row">${t(`ok`)}
      <div>
        <div class="status-title">Connected to <strong>${h(e.ssid??`network`)}</strong></div>
        <div class="muted status-sub">${e.current_ip?`IP ${h(e.current_ip)}`:``}${typeof e.rssi==`number`?` · ${Xe(e.rssi)} signal (${e.rssi} dBm)`:``}</div>
      </div>
      ${typeof e.rssi==`number`?Ze(e.rssi):``}
    </div>`:e.state===`connecting`?`<div class="status-row">${t(`warn`)}<div><div class="status-title">Connecting to <strong>${h(e.ssid??``)}</strong>…</div></div></div>`:e.mode===`ap`||e.state===`broadcasting`?`<div class="status-row">${t(`warn`)}<div>
      <div class="status-title">Setup mode</div>
      <div class="muted status-sub">Hosting its own network${e.current_ip?` at ${h(e.current_ip)}`:``}. Pick your WiFi below to get it online.</div>
    </div></div>`:`<div class="status-row">${t(`bad`)}<div><div class="status-title">Offline</div></div></div>`:e.configured?`<div class="status-row">${t(`ok`)}<div><div class="status-title">Saved network: <strong>${h(e.ssid??``)}</strong></div>${e.ip?`<div class="muted status-sub">preferred IP ${h(e.ip)}</div>`:``}</div></div>`:`<p class="muted">No network configured yet.</p>`}function $e(e){return`<button type="button" class="net-row" data-ssid="${h(e.ssid)}" data-secure="${e.secure?`1`:`0`}">
    <span class="net-name">${h(e.ssid)}${e.secure?` <span class="lock" title="Password required">🔒</span>`:``}</span>
    ${Ze(e.rssi)}
  </button>`}async function et(){let e=document.querySelector(`#wifi-status`);if(e)try{let t=await a.wifiStatus();e.innerHTML=Qe(t);let n=document.querySelector(`#wifi-form`);n&&t.ip&&!v(n,`ip`).value&&(v(n,`ip`).value=t.ip)}catch{e.innerHTML=`<p class="muted">Connection status unavailable.</p>`}}async function tt(){let e=document.querySelector(`#netlist`);if(e){e.innerHTML=`<p class="muted">Scanning for networks…</p>`;try{let t=await a.wifiScan();if(!t.networks.length){e.innerHTML=t.supported?`<p class="muted">No networks found. Try Rescan, or type your network name below.</p>`:`<p class="muted">This device can't scan right now — enter your network name below.</p>`;return}e.innerHTML=[...t.networks].sort((e,t)=>t.rssi-e.rssi).map($e).join(``)}catch{e.innerHTML=`<p class="muted">Couldn't scan for networks. Enter your network name below.</p>`}}}function nt(e,t){let n=document.querySelector(`#wifi-form`);if(!n)return;v(n,`ssid`).value=e;let r=v(n,`password`);r.value=``,r.required=t,r.placeholder=t?`Network password`:`(open network — no password needed)`,document.querySelectorAll(`.net-row`).forEach(t=>t.classList.toggle(`net-row--sel`,t.dataset.ssid===e)),t?r.focus():n.querySelector(`button[type=submit]`)?.focus()}async function rt(){j(),I(``),m.innerHTML=`
    <div class="wrap wrap--narrow">
      <header class="hero">${S(`emblem`)}<h1 class="title">Settings</h1></header>
      <section class="card" id="wifi-status"><p class="muted">Checking connection…</p></section>
      <section class="card">
        <div class="netlist-head">
          <h2><span class="rune">📶</span> Available networks</h2>
          <button class="btn btn--ghost btn--sm" id="rescan" type="button">↻ Rescan</button>
        </div>
        <div id="netlist" class="netlist"><p class="muted">Scanning for networks…</p></div>
      </section>
      <section class="card">
        <h2><span class="rune">🔐</span> Connect</h2>
        <form id="wifi-form" class="stack">
          <label>Network name (SSID)<input name="ssid" required autocomplete="off" /></label>
          <label>Password<input name="password" type="password" autocomplete="off" placeholder="Network password" /></label>
          <label>Preferred IP address (optional)
            <input name="ip" placeholder="e.g. 192.168.1.50" inputmode="decimal" />
          </label>
          <p class="muted" style="margin:0">Leave the IP blank for automatic (DHCP). If the device can't
            claim it on your network, it falls back to DHCP.</p>
          <button class="btn btn--gold" type="submit">Save &amp; Connect</button>
        </form>
      </section>
      <section class="card">
        <div class="netlist-head">
          <h2><span class="rune">💾</span> SD card</h2>
          <button class="btn btn--ghost btn--sm" id="sd-refresh" type="button">↻ Refresh</button>
        </div>
        <div id="sd-status"><p class="muted">Checking storage…</p></div>
      </section>
      <section class="card">
        <h2><span class="rune">🔌</span> Device</h2>
        <p class="muted" style="margin:.2rem 0 .8rem">Restart the table's computer. Your saved game and
          network are kept — it will be back in a few seconds.</p>
        <button class="btn" id="reboot" type="button">↻ Restart device</button>
      </section>
      <section class="card card--danger">
        <h2><span class="rune">☠</span> Factory reset</h2>
        <p class="muted" style="margin:.2rem 0 .8rem">Zeroize the device: erase the saved network, the
          current game and party, all uploaded maps, and every archived game. The table returns to
          first-time setup. This cannot be undone.</p>
        <button class="btn btn--danger" id="zeroize" type="button">Zeroize — erase everything</button>
      </section>
      <footer class="foot"><a href="#">← Back</a></footer>
    </div>`,document.querySelector(`#netlist`)?.addEventListener(`click`,e=>{let t=e.target.closest(`.net-row`);t&&nt(t.dataset.ssid??``,t.dataset.secure===`1`)}),_(`#rescan`,`click`,()=>void tt()),_(`#sd-refresh`,`click`,()=>void Z()),_(`#wifi-form`,`submit`,async e=>{e.preventDefault();let t=e.target,n=v(t,`ssid`).value.trim();if(!n){C(`Choose or enter a network`,`err`);return}try{let e=await a.setWifi(n,v(t,`password`).value,v(t,`ip`).value.trim());e.rebooting?at(e.message,e.ssid??n):(C(`Saved. The device will reconnect.`),setTimeout(()=>void et(),800))}catch(e){C(e instanceof Error?e.message:`could not save`,`err`)}}),_(`#zeroize`,`click`,async()=>{if(confirm(`Zeroize this device?

This erases the saved network, the current game and party, all maps, and all archives, then returns the table to first-time setup. This cannot be undone.`))try{let e=await a.factoryReset();n(null),e?.rebooting?at(e.message,e.ssid??`DnD-Table-Setup`):(C(`Device erased and reset to factory settings.`),setTimeout(()=>Q(``),800))}catch(e){C(e instanceof Error?e.message:`could not reset`,`err`)}}),_(`#reboot`,`click`,async()=>{if(confirm(`Restart the device now? It will be back in a few seconds.`))try{let e=await a.reboot();j(),m.innerHTML=`
        <div class="wrap wrap--narrow">
          <header class="hero">${S(`emblem`)}<h1 class="title">Restarting…</h1></header>
          <section class="card"><div class="status-row"><span class="dot dot--warn"></span><div>
            <div class="status-title">The table is restarting</div>
            <p class="muted" style="margin:.35rem 0 0">${h(e?.message??`This page will reconnect in a few seconds.`)}</p>
          </div></div></section>
        </div>`;let t=()=>a.wifiStatus().then(()=>rt()).catch(()=>setTimeout(t,2e3));setTimeout(t,6e3)}catch(e){C(e instanceof Error?e.message:`could not restart`,`err`)}}),et(),tt(),Z()}async function Z(){let e=document.querySelector(`#sd-status`);if(e)try{e.innerHTML=it(await a.storage())}catch{e.innerHTML=`<p class="muted">Storage status unavailable.</p>`}}function it(e){let t=[`${e.map_count} map${e.map_count===1?``:`s`}`];e.archive_count&&t.push(`${e.archive_count} archived game${e.archive_count===1?``:`s`}`);let n=`<p class="muted" style="margin:.5rem 0 0">Holding ${t.join(`, `)}.</p>`;if(!e.has_card||e.total_bytes===void 0)return`
      <div class="status-row"><span class="dot dot--warn"></span><div>
        <div class="status-title">No SD card detected</div>
        <p class="muted" style="margin:.35rem 0 0">The table is using <strong>${h(x(e.used_bytes))}</strong> of data. Capacity is only reported when a microSD card is fitted.</p>
      </div></div>
      ${n}`;let r=e.total_bytes,i=Math.min(e.used_bytes,r),a=r>0?Math.min(100,Math.max(+(i>0),i/r*100)):0,o=e.free_bytes??r-i,s=a>=90;return`
    <div class="sd-figures">
      <div><span class="sd-num">${h(x(o))}</span><span class="sd-cap">free of ${h(x(r))}</span></div>
    </div>
    <div class="meter${s?` meter--warn`:``}" role="progressbar"
      aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(a)}"
      aria-label="SD card usage">
      <span class="meter-fill" style="width:${a}%"></span>
    </div>
    <p class="muted" style="margin:.45rem 0 0">${h(x(i))} used by the table${s?` — the card is nearly full.`:`.`}</p>
    ${n}`}function at(e,t){j();let n=e??`This network is closing and the table is restarting. Reconnect your device to “${t}”, then reopen the app to find the table there.`;m.innerHTML=`
    <div class="wrap wrap--narrow">
      <header class="hero">${S(`emblem`)}<h1 class="title">Almost there…</h1></header>
      <section class="card">
        <div class="status-row"><span class="dot dot--warn"></span><div>
          <div class="status-title">The table is restarting…</div>
          <p class="muted" style="margin:.35rem 0 0">${h(n)}</p>
        </div></div>
      </section>
    </div>`}function ot(){m.innerHTML=`
    <div class="wrap">
      <header class="topbar">
        <div>${S(`crest`)}<h1 class="title" id="game-name">Campaign</h1><span class="badge badge--dm">Dungeon Master</span></div>
        <div class="topbar-actions"><span class="scene-badge" id="scene-badge" hidden></span>${re()}<button class="btn btn--ghost" id="end-game">End game</button></div>
      </header>
      <div class="console">
        <aside class="rail">
          <section class="card">
            <h2><span class="rune">⚔</span> The Party</h2>
            <div id="players"></div>
            <form id="add-player" class="dice">
              <input name="name" placeholder="Add a player…" required />
              <button class="btn" type="submit">Add</button>
            </form>
          </section>
          ${le()}
          ${de()}
        </aside>
        <main class="main">
          <section class="card">
            <h2><span class="rune">🗺</span> Maps</h2>
            <form id="map-form" class="dice">
              <input type="file" id="map-file" accept="image/*" required />
              <input name="mapname" placeholder="Map name (optional)" />
              <button class="btn btn--gold" type="submit">Upload</button>
            </form>
            <div id="map-status" class="map-status" hidden></div>
            <div id="maps" class="maps"></div>
          </section>
          <section class="card">
            <h2><span class="rune">🎒</span> Party Bags</h2>
            <div id="party-bags"></div>
          </section>
          ${Ie()}
          <div class="grid grid--2">
            ${Be()}
            ${Ue()}
          </div>
          <section class="card">
            <h2><span class="rune">📜</span> Chronicle</h2>
            <div id="log"></div>
          </section>
        </main>
      </div>
    </div>
    <div id="lightbox" class="lightbox" hidden></div>`,z(m),Ve(m),We(m),Le(m),ue(m),Te(),oe(),_(`#end-game`,`click`,async()=>{if(confirm(`End the game and delete all maps?`)){try{await a.endGame()}catch{}n(null),Q(``)}}),_(`#add-player`,`submit`,async e=>{e.preventDefault();let t=e.target,n=v(t,`name`);try{await a.addUser(n.value),n.value=``,k()}catch(e){C(e instanceof Error?e.message:`could not add`,`err`)}}),_(`#players`,`click`,async e=>{let t=e.target.closest(`.regen-code`);if(!t)return;let n=Number(t.dataset.regen),r=t.dataset.name??`this player`;if(confirm(`Reissue a join code for ${r}? Their current code (if any) stops working.`))try{let e=await a.regenJoinCode(n);k(),C(`New join code for ${r}: ${e.join_code}`)}catch(e){C(e instanceof Error?e.message:`could not reissue code`,`err`)}}),_(`#map-form`,`submit`,async e=>{e.preventDefault();let t=e.target,n=g(`#map-file`).files?.[0];if(!n)return;let r=g(`#map-form [name=mapname]`).value||n.name,i=t.querySelector(`button[type=submit]`);i&&(i.disabled=!0),w(`loading`,`Preparing “${n.name}” (${x(n.size)})…`);try{await a.uploadMap(n,r,(e,t)=>{e===`processing`?w(`loading`,`Preparing image…`):e===`retrying`?w(`loading`,`Device busy — waiting for a free slot…`):w(`loading`,`Uploading to device… ${Math.round(t*100)}%`,t)}),t.reset(),te(),k(),C(`Map uploaded — hidden until you reveal it.`)}catch(e){w(`error`,e instanceof Error?e.message:`upload failed`)}finally{i&&(i.disabled=!1)}}),_(`#maps`,`click`,async e=>{let t=e.target,n=(e,t)=>O?.maps.find(t=>t.id===e)?.enemies.find(e=>e.id===t),r=t.closest(`[data-add-enemy-card]`);if(r){let e=Number(r.dataset.map),t=prompt(`Name this enemy (e.g. Goblin):`,``);if(t===null)return;try{await a.createEnemy(e,t.trim(),500,500,!0),k(),C(`Enemy added — hidden. Drag it on the map, then reveal it when ready.`)}catch(e){C(e instanceof Error?e.message:`could not add enemy`,`err`)}return}let i=t.closest(`[data-en-reveal]`);if(i){let e=Number(i.dataset.map),t=n(e,Number(i.dataset.en));if(!t)return;try{await a.moveEnemy(e,t.id,{x:t.x,y:t.y,hidden:!t.hidden}),k()}catch(e){C(e instanceof Error?e.message:`could not update`,`err`)}return}let o=t.closest(`[data-en-rename]`);if(o){let e=Number(o.dataset.map),t=n(e,Number(o.dataset.en));if(!t)return;let r=prompt(`Rename enemy:`,t.label);if(r===null||!r.trim())return;try{await a.moveEnemy(e,t.id,{x:t.x,y:t.y,label:r.trim()}),k()}catch(e){C(e instanceof Error?e.message:`could not rename`,`err`)}return}let s=t.closest(`[data-en-del]`);if(s){let e=Number(s.dataset.map),t=n(e,Number(s.dataset.en));if(!t||!confirm(`Remove ${t.label||`this enemy`}?`))return;try{await a.deleteEnemy(e,t.id),k()}catch(e){C(e instanceof Error?e.message:`could not remove`,`err`)}}}),A(ct)}function st(e){for(let t of e.maps){let e=document.querySelector(`.enemies-admin[data-enemies="${t.id}"]`);if(!e)continue;let n=JSON.stringify(t.enemies);if(e.dataset.sig===n)continue;e.dataset.sig=n;let r=t.enemies.map(e=>{let n=!e.hidden;return`<div class="enemy-chip${n?` is-shown`:``}">
          <span class="enemy-dot" aria-hidden="true">☠</span>
          <span class="enemy-name">${e.label?h(e.label):`<span class="muted">Unnamed</span>`}</span>
          <button class="btn btn--sm ${n?`btn--gold`:``}" data-en-reveal data-map="${t.id}" data-en="${e.id}"
            title="${n?`Players can see this — click to hide`:`Hidden from players — click to reveal`}">${n?`👁 Shown`:`🚫 Hidden`}</button>
          <button class="btn btn--ghost btn--sm" data-en-rename data-map="${t.id}" data-en="${e.id}" title="Rename">✎</button>
          <button class="btn btn--ghost btn--sm" data-en-del data-map="${t.id}" data-en="${e.id}" title="Remove">✕</button>
        </div>`}).join(``);e.innerHTML=`<div class="enemies-head">
        <span class="enemies-title"><span class="rune">☠</span> Enemies</span>
        <button class="btn btn--sm" data-add-enemy-card data-map="${t.id}">＋ Add enemy</button>
      </div>
      ${r||`<p class="muted enemies-empty">None yet. Add one, then drag it into place on the map.</p>`}`}}function ct(e){g(`#game-name`).textContent=e.game_name;let t=e.players.filter(e=>!e.is_dm).map(e=>{let t=e.joined?`<span class="badge badge--ok">joined</span>`:`<span class="badge">code: <strong>${h(e.join_code??``)}</strong></span>`;return`<div class="row"><span class="row-name">${h(e.name)}</span>
        <span class="row-actions">${t}<button class="btn btn--ghost btn--sm regen-code"
          data-regen="${e.id}" data-name="${h(e.name)}" title="Reissue this player's join code">↻</button></span></div>`}).join(``);g(`#players`).innerHTML=t||`<p class="muted">No players yet. Add one and share the code.</p>`;let n=e.players.filter(e=>!e.is_dm),r=g(`#maps`),i=JSON.stringify({m:be(e.maps),p:n.map(e=>[e.id,e.name])});r.dataset.sig!==i&&(r.dataset.sig=i,r.innerHTML=e.maps.map(e=>{let t=n.map(t=>`<label class="tick"><input type="checkbox" data-map="${e.id}" data-user="${t.id}"
              ${e.visible_to?.includes(t.id)?`checked`:``} ${e.revealed_all?`disabled`:``}/>${h(t.name)}</label>`).join(``),r=e.fog?`<span class="badge badge--dm">partly hidden</span>`:``;return`<div class="map-card">
          <div class="map-canvas-holder" data-holder="${e.id}"></div>
          <div class="map-body">
            <div class="row"><strong>${h(e.name)}</strong>
              <button class="btn btn--ghost btn--sm" data-del-map="${e.id}">Delete</button></div>
            <div class="row row--tools">
              <button class="btn btn--sm" data-fog="${e.id}">✏ Reveal areas</button>
              <button class="btn btn--sm" data-fs="${e.id}">⛶ Positions &amp; tokens</button>${r}</div>
            <label class="tick tick--strong"><input type="checkbox" data-reveal="${e.id}" ${e.revealed_all?`checked`:``}/>Reveal to everyone</label>
            <div class="ticks-row">${t}</div>
            <div class="enemies-admin" data-enemies="${e.id}"></div>
          </div>
        </div>`}).join(``)||`<p class="muted">No maps yet. Upload one above.</p>`,e.maps.forEach(e=>{let t=r.querySelector(`[data-holder="${e.id}"]`);t&&(t.appendChild(H(e,!0)),xe(t,e.id))}),r.querySelectorAll(`[data-fog]`).forEach(t=>t.addEventListener(`click`,()=>{let n=e.maps.find(e=>e.id===Number(t.dataset.fog));n&&ke(n)})),r.querySelectorAll(`[data-fs]`).forEach(t=>t.addEventListener(`click`,()=>{let n=e.maps.find(e=>e.id===Number(t.dataset.fs));n&&Oe(n,!0)})),r.querySelectorAll(`input[data-reveal]`).forEach(e=>e.addEventListener(`change`,()=>lt(e.dataset.reveal))),r.querySelectorAll(`input[data-map]`).forEach(e=>e.addEventListener(`change`,()=>lt(e.dataset.map))),r.querySelectorAll(`[data-del-map]`).forEach(e=>e.addEventListener(`click`,async()=>{confirm(`Delete this map?`)&&(await a.deleteMap(Number(e.dataset.delMap)),k())}))),Se(e.maps),st(e),Ee(e),I(e.scene),L(e.scene),R(e.scene),g(`#party-bags`).innerHTML=je(e),Re(e),He(e),Ge(e),g(`#log`).innerHTML=B(e)}async function lt(e){let t=Number(e),n=g(`#maps input[data-reveal="${t}"]`).checked,r=Array.from(document.querySelectorAll(`#maps input[data-map="${t}"]:checked`)).map(e=>Number(e.dataset.user));try{await a.setMapAcl(t,r,n),k()}catch(e){C(e instanceof Error?e.message:`could not update`,`err`)}}function ut(){m.innerHTML=`
    <div class="wrap">
      <header class="topbar">
        <div>${S(`crest`)}<h1 class="title" id="game-name">Campaign</h1><span class="badge" id="me-name"></span></div>
        <div class="topbar-actions"><span class="scene-badge" id="scene-badge" hidden></span>${re()}<button class="btn btn--ghost" id="leave">Leave</button></div>
      </header>
      <div class="console">
        <aside class="rail">
          ${de()}
          <section class="card">
            <h2><span class="rune">🎒</span> Bags of Holding</h2>
            <div id="bags"></div>
            <button class="btn btn--sm bag-new" id="new-bag" type="button">＋ New bag of holding</button>
          </section>
        </aside>
        <main class="main">
          <section class="card">
            <h2><span class="rune">🗺</span> Maps</h2>
            <div id="maps" class="maps"></div>
          </section>
          <section class="card">
            <h2><span class="rune">⚔</span> Party Bags</h2>
            <div id="party-bags"></div>
          </section>
          ${Ie()}
          <div class="grid grid--2">
            ${Be()}
            ${Ue()}
          </div>
          <section class="card">
            <h2><span class="rune">📜</span> Chronicle</h2>
            <div id="log"></div>
          </section>
        </main>
      </div>
    </div>
    <div id="lightbox" class="lightbox" hidden></div>`,z(m),Ve(m),We(m),Le(m),Te(),oe(),_(`#leave`,`click`,()=>{n(null),Q(``)}),_(`#new-bag`,`click`,async()=>{let e=prompt(`Name your new bag of holding:`,`Bag of Holding`);if(e!==null)try{await a.createBag(e.trim()||`Bag of Holding`),k(),C(`New bag added to your kit.`)}catch(e){C(e instanceof Error?e.message:`could not add bag`,`err`)}}),A(dt)}function dt(e){g(`#game-name`).textContent=e.game_name,g(`#me-name`).textContent=e.me.name;let t=g(`#maps`),n=be(e.maps);t.dataset.sig!==n&&(t.dataset.sig=n,e.maps.length?(t.innerHTML=``,e.maps.forEach(e=>{let n=document.createElement(`figure`);n.className=`map-thumb`;let r=document.createElement(`div`);r.appendChild(H(e,!1)),xe(r,e.id),n.appendChild(r);let i=document.createElement(`figcaption`);i.textContent=e.name,n.appendChild(i);let a=document.createElement(`button`);a.className=`map-fs`,a.title=`Full screen`,a.textContent=`⛶`,a.addEventListener(`click`,t=>{t.stopPropagation(),Oe(e,!1)}),n.appendChild(a),n.addEventListener(`click`,()=>De(e,!1)),t.appendChild(n)})):t.innerHTML=`<p class="muted">The DM hasn't revealed any maps yet.</p>`),Se(e.maps),Ee(e),I(e.scene),R(e.scene),g(`#party-bags`).innerHTML=je(e),Re(e),He(e),Ge(e),ze(e),g(`#log`).innerHTML=B(e)}function Q(e){let t=e?`#${e}`:``;location.hash===t?$():location.hash=t}async function $(){let e=location.hash.replace(/^#/,``);if(document.querySelector(`#settings-gear`)?.classList.toggle(`is-hidden`,e===`setup`),e===`setup`)return rt();if(t()){if(e===`dm`)return ot();if(e===`play`)return ut();try{return(await a.state()).me.is_dm?ot():ut()}catch{n(null)}}qe()}document.addEventListener(`click`,e=>{e.target.closest(`.wifi-wrap`)||se()}),document.addEventListener(`keydown`,e=>{e.key===`Escape`&&se()}),window.addEventListener(`hashchange`,$),$();