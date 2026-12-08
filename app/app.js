import { firebaseConfig } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, onAuthStateChanged, signInAnonymously, signInWithPopup, signInWithRedirect, GoogleAuthProvider, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, doc, collection, setDoc, updateDoc, deleteDoc, getDoc, getDocs, onSnapshot, query, where, serverTimestamp, Timestamp, writeBatch } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app), db = getFirestore(app);

// ---------- helpers
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 864e5, VIEWS = ['clock', 'me', 'schedule', 'manage'];
const monday = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const pd = s => { const [y, m, d] = s.split('-'); return new Date(+y, m - 1, +d); };
const fT = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fD = d => d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const fHM = s => { const [h, m] = s.split(':'); return new Date(2000, 0, 1, +h, +m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const dtl = ms => { const d = new Date(ms); return ymd(d) + 'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const H = n => (Math.round(n * 100) / 100).toFixed(2);
const hrs = p => ((p.outAt || Date.now()) - p.inAt) / 36e5;
const yr = () => new Date().getFullYear();
const pinOk = p => /^\d{4,6}$/.test(p);
const say = (el, t, bad) => { const e = $(el); e.textContent = t; e.className = 'msg ' + (bad ? 'bad' : 'good'); };
const banner = t => { $('#banner').hidden = !t; $('#banner').textContent = t; };
async function pinHash(emp, pin) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('tc:' + emp + ':' + pin)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
const ms = v => v?.toMillis ? v.toMillis() : (v ?? null);
const rows = q => q.docs.map(d => { const x = d.data({ serverTimestamps: 'estimate' }); return { ...x, id: d.id, inAt: ms(x.inAt), outAt: ms(x.outAt) }; });
const errText = e => e?.code === 'permission-denied' ? 'Not allowed.' : (e?.message || String(e));

// ---------- state
let cfg = null, cfgReady = false, isMgr = false, mgrEmails = [];
let emps = [], shiftsPub = [], drafts = [], wkPunches = [], openPunches = [], leaves = [], balances = {};
let meId = null, myPunches = [], myLeave = [], myBal = null;
let view = 'clock', fixedLoc = null, mTab = 'ts', tsEmp = null, editP = null, editSt = null;
let sWeek = monday(new Date()), tWeek = monday(new Date());
const subs = {};
function sub(key, ref, fn) { subs[key]?.(); subs[key] = onSnapshot(ref, fn, e => banner('Could not load data: ' + errText(e))); }
function unsub(prefix) { for (const k of Object.keys(subs)) if (k.startsWith(prefix)) { subs[k](); delete subs[k]; } }

const locs = () => cfg?.locs || [];
const locName = i => locs()[i] ?? 'Unknown';
const emp = id => emps.find(e => e.id === id);
const empName = id => emp(id)?.name || 'Former staff';
const actEmps = () => emps.filter(e => e.active !== false).sort((a, b) => a.name.localeCompare(b.name));
const weekKeys = w => [...Array(7)].map((_, i) => ymd(addDays(w, i)));
const weekLbl = w => 'Week of ' + w.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
const shiftTxt = s => `${fHM(s.start)}–${fHM(s.end)}`;
const stPill = s => s === 'approved' ? '<span class="pill in">Approved</span>' : s === 'denied' ? '<span class="pill">Denied</span>' : '<span class="pill pend">Pending</span>';
function bal(id, b, lv) {
  const y = yr() + '', used = t => lv.filter(l => l.emp === id && l.type === t && l.status === 'approved' && l.date.startsWith(y)).reduce((s, l) => s + (+l.hours || 0), 0);
  return { ptoGiven: +b?.pto || 0, sickGiven: +b?.sick || 0, pto: (+b?.pto || 0) - used('pto'), sick: (+b?.sick || 0) - used('sick') };
}

// ---------- unlock = prove a staff PIN on this device (checked by the server rules)
async function unlockAs(id, pin) {
  if (!pinOk(pin)) return false;
  try { await setDoc(doc(db, 'unlocks', auth.currentUser.uid), { emp: id, h: await pinHash(id, pin), at: serverTimestamp() }); return true; }
  catch (e) { if (e.code === 'permission-denied') return false; throw e; }
}
const lockDevice = () => deleteDoc(doc(db, 'unlocks', auth.currentUser.uid)).catch(() => {});

// ---------- routing
function route() {
  const h = location.hash.slice(1) || 'clock', m = h.match(/^punch-(\d+)$/);
  if (m) { fixedLoc = +m[1] - 1; view = 'clock'; } else view = VIEWS.includes(h) ? h : 'clock';
  if (cfgReady && !cfg) view = isMgr ? 'setup' : (view === 'manage' ? 'manage' : 'wait');
  $$('.view').forEach(v => v.hidden = v.id !== 'v-' + view);
  $$('#nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + view));
  if (view === 'setup') setupForm();
  renderAll();
}

function fillSel() {
  const eo = actEmps().map(e => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('');
  $$('.empSel').forEach(s => { const v = s.value; s.innerHTML = '<option value="">Choose…</option>' + eo; s.value = v; });
  const lo = locs().map((n, i) => `<option value="${i}">${esc(n)}</option>`).join('');
  $$('.locSel').forEach(s => { const v = s.value; s.innerHTML = (s.dataset.all ? '<option value="">All locations</option>' : '') + lo; if (v !== '') s.value = v; });
  if (fixedLoc != null && fixedLoc < locs().length && !$('#cLoc').dataset.set) { $('#cLoc').value = fixedLoc; $('#cLoc').dataset.set = 1; }
}
function renderAll() {
  if (view === 'manage') renderMgr();
  if (!cfg) return;
  fillSel(); renderClock();
  if (view === 'me') renderMe();
  if (view === 'schedule') renderSch();
}

// ---------- clock
function renderClock() {
  $('#locName').textContent = locName(+$('#cLoc').value);
  $('#whoBox').hidden = !isMgr; if (!isMgr) return;
  const li = +$('#cLoc').value, open = openPunches.filter(p => p.loc === li).sort((a, b) => a.inAt - b.inAt);
  $('#whoIn').innerHTML = open.length ? open.map(p => `<div><b>${esc(empName(p.emp))}</b> <span class="mut">since ${fT(p.inAt)} · ${H(hrs(p))} h</span></div>`).join('') : 'Nobody yet.';
}
function tick() { const d = new Date(); $('#now').textContent = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); $('#today').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }); }

$('#cForm').onsubmit = async ev => {
  ev.preventDefault();
  const id = $('#cEmp').value, e = emp(id), li = +$('#cLoc').value, btn = $('#cBtn');
  if (!e) return say('#cMsg', 'Choose your name first.', 1);
  btn.disabled = true; say('#cMsg', 'Checking…');
  try {
    if (!await unlockAs(id, $('#cPin').value)) { btn.disabled = false; return say('#cMsg', 'That PIN does not match. Try again.', 1); }
    const open = rows(await getDocs(query(collection(db, 'punches'), where('emp', '==', id), where('outAt', '==', null))));
    if (open.length) {
      const p = open.sort((a, b) => b.inAt - a.inAt)[0];
      await updateDoc(doc(db, 'punches', p.id), { outAt: serverTimestamp() });
      const now = Date.now();
      say('#cMsg', `${e.name} clocked OUT at ${fT(now)}. ${H((now - p.inAt) / 36e5)} hours this shift.`);
    } else {
      await setDoc(doc(collection(db, 'punches')), { emp: id, loc: li, inAt: serverTimestamp(), outAt: null });
      const sh = shiftsPub.find(s => s.emp === id && s.date === ymd(new Date()));
      say('#cMsg', `${e.name} clocked IN at ${fT(Date.now())} at ${locName(li)}.` + (sh ? ` Today's shift: ${shiftTxt(sh)}.` : ''));
    }
    if (meId !== id) await lockDevice();
    $('#cPin').value = ''; $('#cEmp').value = '';
  } catch (err) { say('#cMsg', 'Could not save the punch: ' + errText(err), 1); }
  btn.disabled = false;
};

// ---------- my time
function startMe(id) {
  meId = id;
  sub('me:p', query(collection(db, 'punches'), where('emp', '==', id)), q => { myPunches = rows(q); renderMe(); });
  sub('me:l', query(collection(db, 'leave'), where('emp', '==', id)), q => { myLeave = rows(q); renderMe(); });
  sub('me:b', doc(db, 'balances', id), s => { myBal = s.exists() ? s.data() : null; renderMe(); });
  sub('me:s', query(collection(db, 'shifts'), where('date', '>=', ymd(new Date()))), q => { myShifts = rows(q); renderMe(); });
}
let myShifts = [];
function renderMe() {
  const e = emp(meId); $('#meLogin').hidden = !!e; $('#meOut').hidden = !e; if (!e) return;
  const b = bal(e.id, myBal, myLeave), wk = +monday(new Date()), open = myPunches.find(p => !p.outAt);
  const wkH = myPunches.filter(p => p.inAt >= wk).reduce((s, p) => s + hrs(p), 0);
  $('#meName').textContent = e.name;
  $('#meStats').innerHTML = `<div class="stat">Status<b>${open ? 'In' : 'Out'}</b><span class="mut">${open ? 'since ' + fT(open.inAt) + ' · ' + esc(locName(open.loc)) : 'clocked out'}</span></div>
  <div class="stat">This week<b>${H(wkH)} h</b><span class="mut">overtime after ${cfg?.ot || 40} h</span></div>
  <div class="stat">PTO left<b>${H(b.pto)} h</b><span class="mut">of ${H(b.ptoGiven)} h this year</span></div>
  <div class="stat">Sick leave left<b>${H(b.sick)} h</b><span class="mut">of ${H(b.sickGiven)} h this year</span></div>`;
  const up = myShifts.filter(s => s.emp === e.id).sort((a, c) => (a.date + a.start).localeCompare(c.date + c.start)).slice(0, 14);
  $('#meShifts').innerHTML = up.length ? '<table class="stack"><thead><tr><th>Day</th><th>Time</th><th>Location</th></tr></thead><tbody>' + up.map(s => `<tr><td>${fD(pd(s.date))}</td><td class="nw">${shiftTxt(s)}</td><td>${esc(locName(s.loc))}</td></tr>`).join('') + '</tbody></table>' : '<p class="mut">No upcoming shifts posted.</p>';
  const ps = myPunches.filter(p => p.inAt >= Date.now() - 14 * DAY).sort((a, c) => c.inAt - a.inAt);
  $('#mePunches').innerHTML = ps.length ? '<table class="stack"><thead><tr><th>Day</th><th>In</th><th>Out</th><th>Location</th><th class="n">Hours</th></tr></thead><tbody>' + ps.map(p => `<tr><td>${fD(new Date(p.inAt))}</td><td class="nw">${fT(p.inAt)}</td><td class="nw">${p.outAt ? fT(p.outAt) : '<span class="pill in">In now</span>'}</td><td>${esc(locName(p.loc))}</td><td class="n">${H(hrs(p))}</td></tr>`).join('') + '</tbody></table>' : '<p class="mut">No punches in the last 14 days.</p>';
  const lv = [...myLeave].sort((a, c) => c.date.localeCompare(a.date));
  $('#meLeave').innerHTML = lv.length ? '<h3 style="margin-top:18px">My requests</h3><table class="stack"><thead><tr><th>Date</th><th>Type</th><th class="n">Hours</th><th>Status</th></tr></thead><tbody>' + lv.map(l => `<tr><td>${fD(pd(l.date))}</td><td>${l.type === 'sick' ? 'Sick' : 'PTO'}</td><td class="n">${H(+l.hours)}</td><td>${stPill(l.status)}</td></tr>`).join('') + '</tbody></table>' : '';
}
$('#meLogin').onsubmit = async ev => {
  ev.preventDefault(); const id = $('#meEmp').value; if (!emp(id)) return say('#meMsg', 'Choose your name.', 1);
  try { if (!await unlockAs(id, $('#mePin').value)) return say('#meMsg', 'That PIN does not match.', 1); }
  catch (e) { return say('#meMsg', errText(e), 1); }
  $('#mePin').value = ''; say('#meMsg', ''); startMe(id); renderMe();
};
$('#lvForm').onsubmit = async ev => {
  ev.preventDefault(); const e = emp(meId); if (!e) return;
  const t = $('#lvType').value, h = +$('#lvHrs').value, b = bal(e.id, myBal, myLeave), left = t === 'sick' ? b.sick : b.pto;
  try {
    await setDoc(doc(collection(db, 'leave')), { emp: e.id, type: t, date: $('#lvDate').value, hours: h, note: $('#lvNote').value.trim(), status: 'pending', at: serverTimestamp() });
    say('#lvMsg', 'Request sent to your manager.' + (h > left ? ` Heads up: this is more than your ${H(left)} h balance.` : '')); $('#lvNote').value = '';
  } catch (err) { say('#lvMsg', err.code === 'permission-denied' ? 'Your sign-in expired. Sign out and open My time again.' : errText(err), 1); }
};

// ---------- schedule
function watchSchedule() {
  const k = weekKeys(sWeek);
  sub('sch', query(collection(db, 'shifts'), where('date', '>=', k[0]), where('date', '<=', k[6])), q => { shiftsPub = rows(q); renderSch(); });
  if (isMgr) sub('mgr:drafts', query(collection(db, 'drafts'), where('date', '>=', k[0]), where('date', '<=', k[6])), q => { drafts = rows(q); renderSch(); });
}
function renderSch() {
  $('#sAdd').hidden = !isMgr; if (!cfg) return;
  const days = [...Array(7)].map((_, i) => addDays(sWeek, i)), keys = days.map(ymd), lf = $('#sLoc').value;
  $('#sWeek').textContent = 'Schedule · ' + weekLbl(sWeek);
  const all = [...shiftsPub.map(s => ({ ...s, pub: true })), ...(isMgr ? drafts.map(s => ({ ...s, pub: false })) : [])];
  const wk = all.filter(s => keys.includes(s.date) && (lf === '' || s.loc === +lf));
  const off = isMgr ? leaves.filter(l => keys.includes(l.date) && l.status === 'approved') : [];
  const ids = [...new Set(wk.map(s => s.emp))].sort((a, c) => empName(a).localeCompare(empName(c)));
  if (!ids.length) { $('#sOut').innerHTML = '<p class="mut">No shifts posted for this week' + (isMgr ? '. Add them below.' : '.') + '</p>'; return; }
  $('#sOut').innerHTML = '<table><thead><tr><th>Staff</th>' + days.map(d => `<th class="nw">${fD(d)}</th>`).join('') + '<th class="n">Hours</th></tr></thead><tbody>' + ids.map(id => {
    let tot = 0;
    return `<tr><td><b>${esc(empName(id))}</b><div class="mut">${esc(emp(id)?.role || '')}</div></td>` + keys.map(k => {
      const c = wk.filter(s => s.emp === id && s.date === k).sort((a, b) => a.start.localeCompare(b.start));
      c.forEach(s => { const [a, b] = [s.start, s.end].map(t => { const [h, m] = t.split(':'); return +h + m / 60; }); tot += Math.max(0, b - a); });
      const o = off.filter(l => l.emp === id && l.date === k).map(l => `<div class="pill pend">${l.type === 'sick' ? 'Sick' : 'PTO'} ${+l.hours}h</div>`).join('');
      return '<td>' + c.map(s => `<div class="nw">${shiftTxt(s)}${isMgr && !s.pub ? ' <span class="pill pend">Draft</span>' : ''}${isMgr ? ` <button class="link" data-act="sdel" data-id="${esc(s.id)}" data-pub="${s.pub ? 1 : ''}" aria-label="Remove shift">×</button>` : ''}</div>${lf === '' ? `<div class="mut">${esc(locName(s.loc))}</div>` : ''}`).join('') + o + '</td>';
    }).join('') + `<td class="n">${H(tot)}</td></tr>`;
  }).join('') + '</tbody></table>';
}
$('#shForm').onsubmit = async ev => {
  ev.preventDefault(); const e = $('#shEmp').value; if (!e) return say('#shMsg', 'Choose a staff member.', 1);
  if ($('#shE').value <= $('#shS').value) return say('#shMsg', 'End time must be after start time.', 1);
  try { await setDoc(doc(collection(db, 'drafts')), { emp: e, loc: +$('#shLoc').value, date: $('#shDate').value, start: $('#shS').value, end: $('#shE').value }); say('#shMsg', 'Draft shift added. Publish the week when it is ready.'); }
  catch (err) { say('#shMsg', errText(err), 1); }
};

// ---------- manager
function startMgr() {
  sub('mgr:open', query(collection(db, 'punches'), where('outAt', '==', null)), q => { openPunches = rows(q); renderClock(); if (view === 'manage') renderMgr(); });
  sub('mgr:leave', query(collection(db, 'leave'), where('date', '>=', yr() + '-01-01')), q => { leaves = rows(q); renderAll(); });
  sub('mgr:bal', collection(db, 'balances'), q => { balances = Object.fromEntries(q.docs.map(d => [d.id, d.data()])); if (view === 'manage') renderMgr(); });
  sub('mgr:mgrs', doc(db, 'config', 'managers'), s => { mgrEmails = s.exists() ? (s.data().emails || []) : []; if (view === 'manage') renderMgr(); });
  watchWeekPunches(); watchSchedule();
}
function watchWeekPunches() {
  if (!isMgr) return;
  sub('mgr:wk', query(collection(db, 'punches'), where('inAt', '>=', Timestamp.fromMillis(+tWeek)), where('inAt', '<', Timestamp.fromMillis(+addDays(tWeek, 7)))), q => { wkPunches = rows(q); if (view === 'manage') renderMgr(); });
}
function renderMgr() {
  $('#adLogin').hidden = isMgr; $('#adOut').hidden = !isMgr; if (!isMgr || !cfg) return;
  const pn = leaves.filter(l => l.status === 'pending').length; $('#pendN').textContent = pn ? `(${pn})` : '';
  $$('#mNav a[data-t]').forEach(a => a.classList.toggle('on', a.dataset.t === mTab));
  $$('.mp').forEach(p => p.hidden = p.id !== 'm-' + mTab);
  ({ ts: renderTs, lv: renderLv, st: renderSt, qr: renderQr, cf: renderCf })[mTab]();
}
function tsData() {
  const a = +tWeek, lf = $('#tLoc').value;
  const ids = [...new Set(wkPunches.filter(p => lf === '' || p.loc === +lf).map(p => p.emp))].sort((x, y) => empName(x).localeCompare(empName(y)));
  return ids.map(id => {
    const d = Array(7).fill(0); wkPunches.filter(p => p.emp === id).forEach(p => d[Math.min(6, Math.floor((p.inAt - a) / DAY))] += hrs(p));
    const t = d.reduce((s, x) => s + x, 0); return { id, d, t, ot: Math.max(0, t - (cfg.ot || 40)), open: wkPunches.some(p => p.emp === id && !p.outAt) };
  });
}
function renderTs() {
  $('#tWeek').textContent = 'Timesheets · ' + weekLbl(tWeek); const r = tsData(), days = [...Array(7)].map((_, i) => addDays(tWeek, i));
  $('#tOut').innerHTML = r.length ? '<table><thead><tr><th>Staff</th>' + days.map(d => `<th class="n">${d.toLocaleDateString([], { weekday: 'short', day: 'numeric' })}</th>`).join('') + '<th class="n">Total</th><th class="n">Overtime</th></tr></thead><tbody>' + r.map(x => `<tr><td><button class="link" data-act="tsemp" data-id="${esc(x.id)}">${esc(empName(x.id))}</button>${x.open ? ' <span class="pill in">In</span>' : ''}</td>` + x.d.map(h => `<td class="n">${h ? H(h) : ''}</td>`).join('') + `<td class="n"><b>${H(x.t)}</b></td><td class="n" style="color:${x.ot ? 'var(--acc)' : 'inherit'}">${x.ot ? H(x.ot) : ''}</td></tr>`).join('') + '</tbody></table>' : '<p class="mut">No punches this week. To add a missed punch, open the person from the Staff tab.</p>';
  $('#tDet').hidden = !tsEmp; if (!tsEmp) return;
  $('#tDetH').textContent = empName(tsEmp) + ' · punches this week';
  const ps = wkPunches.filter(p => p.emp === tsEmp).sort((a, b) => a.inAt - b.inAt);
  $('#tDetL').innerHTML = ps.length ? '<table class="stack"><thead><tr><th>Day</th><th>In</th><th>Out</th><th>Location</th><th class="n">Hours</th><th></th></tr></thead><tbody>' + ps.map(p => `<tr><td>${fD(new Date(p.inAt))}</td><td class="nw">${fT(p.inAt)}</td><td class="nw">${p.outAt ? fT(p.outAt) : '<span class="pill in">In now</span>'}</td><td>${esc(locName(p.loc))}</td><td class="n">${H(hrs(p))}</td><td><button class="alt" data-act="pedit" data-id="${esc(p.id)}">Edit</button></td></tr>`).join('') + '</tbody></table>' : '<p class="mut">No punches this week.</p>';
}
function renderLv() {
  const all = [...leaves].sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1) || b.date.localeCompare(a.date));
  $('#lvOut').innerHTML = all.length ? '<table class="stack"><thead><tr><th>Staff</th><th>Date</th><th>Type</th><th class="n">Hours</th><th class="n">Balance</th><th>Note</th><th>Status</th></tr></thead><tbody>' + all.map(l => {
    const b = bal(l.emp, balances[l.emp], leaves);
    return `<tr><td>${esc(empName(l.emp))}</td><td class="nw">${fD(pd(l.date))}</td><td>${l.type === 'sick' ? 'Sick' : 'PTO'}</td><td class="n">${H(+l.hours)}</td><td class="n">${H(l.type === 'sick' ? b.sick : b.pto)}</td><td>${esc(l.note || '')}</td><td>${l.status === 'pending' ? `<button data-act="lvok" data-id="${esc(l.id)}">Approve</button> <button class="alt" data-act="lvno" data-id="${esc(l.id)}">Deny</button>` : stPill(l.status)}</td></tr>`;
  }).join('') + '</tbody></table>' : '<p class="mut">No requests this year.</p>';
}
function renderSt() {
  const q = $('#stQ').value.trim().toLowerCase(), all = emps.filter(e => !q || (e.name + ' ' + (e.role || '')).toLowerCase().includes(q)).sort((a, b) => (a.active === false) - (b.active === false) || a.name.localeCompare(b.name));
  $('#stOut').innerHTML = all.length ? '<table class="stack"><thead><tr><th>Name</th><th>Role</th><th>Home location</th><th class="n">PTO given</th><th class="n">PTO left</th><th class="n">Sick given</th><th class="n">Sick left</th><th></th></tr></thead><tbody>' + all.map(e => {
    const b = bal(e.id, balances[e.id], leaves);
    return `<tr><td><b>${esc(e.name)}</b>${e.active === false ? ' <span class="pill">Inactive</span>' : ''}</td><td>${esc(e.role || '')}</td><td>${esc(locName(e.loc))}</td><td class="n">${H(b.ptoGiven)}</td><td class="n">${H(b.pto)}</td><td class="n">${H(b.sickGiven)}</td><td class="n">${H(b.sick)}</td><td class="nw"><button class="alt" data-act="stEdit" data-id="${esc(e.id)}">Edit</button> <button class="alt" data-act="tsemp" data-id="${esc(e.id)}">Punches</button></td></tr>`;
  }).join('') + '</tbody></table>' : '<p class="mut">No staff yet. Add your first staff member below.</p>';
}
function renderQr() {
  const o = $('#qrOut'); o.innerHTML = ''; const base = location.origin + location.pathname;
  locs().forEach((n, i) => {
    const c = document.createElement('div'); c.className = 'card'; c.style.textAlign = 'center';
    c.innerHTML = '<div class="q" style="background:#fff;padding:12px;display:inline-block;border-radius:8px"></div><h3 style="margin-top:10px"></h3><div class="mut">Scan to clock in or out</div>';
    c.querySelector('h3').textContent = n; o.appendChild(c);
    if (window.QRCode) new QRCode(c.querySelector('.q'), { text: base + '#punch-' + (i + 1), width: 170, height: 170, correctLevel: QRCode.CorrectLevel.M });
    else c.querySelector('.q').textContent = 'QR maker did not load. Reload the page.';
  });
}
function locInputs(box, pre) { $(box).innerHTML = [...Array(7)].map((_, i) => `<div><label for="${pre}${i}">Location ${i + 1}</label><input id="${pre}${i}" maxlength="40" required></div>`).join(''); }
function setupForm() { if (!$('#suLocs').children.length) { locInputs('#suLocs', 'su'); for (let i = 0; i < 7; i++) $('#su' + i).value = 'Location ' + (i + 1); } }
function renderCf() {
  if (!$('#cfLocs').children.length) { locInputs('#cfLocs', 'cf'); locs().forEach((n, i) => $('#cf' + i).value = n); $('#cfOt').value = cfg.ot || 40; }
  $('#mgList').innerHTML = mgrEmails.length ? '<table><tbody>' + mgrEmails.map(m => `<tr><td>${esc(m)}</td><td class="n"><button class="alt" data-act="mgDel" data-id="${esc(m)}">Remove</button></td></tr>`).join('') + '</tbody></table>' : '<p class="mut">Only the main manager (set in the security rules) so far.</p>';
}

// ---------- manager forms
$('#pForm').onsubmit = async ev => {
  ev.preventDefault(); const a = +new Date($('#pIn').value), b = $('#pOut').value ? +new Date($('#pOut').value) : null;
  if (b && b <= a) return say('#pMsg', 'Out must be after In.', 1);
  try {
    const ref = editP === 'new' ? doc(collection(db, 'punches')) : doc(db, 'punches', editP);
    await setDoc(ref, { emp: tsEmp, loc: +$('#pLoc').value, inAt: Timestamp.fromMillis(a), outAt: b ? Timestamp.fromMillis(b) : null });
    editP = null; $('#pForm').hidden = true; say('#pMsg', 'Punch saved.');
  } catch (err) { say('#pMsg', errText(err), 1); }
};
$('#stForm').onsubmit = async ev => {
  ev.preventDefault(); const pin = $('#stPin').value.trim(), old = editSt ? emp(editSt) : null;
  if (!old && !pinOk(pin)) return say('#stMsg', 'New staff need a 4–6 digit PIN.', 1);
  if (pin && !pinOk(pin)) return say('#stMsg', 'PIN must be 4–6 digits.', 1);
  const ref = old ? doc(db, 'employees', old.id) : doc(collection(db, 'employees')), id = ref.id;
  try {
    const batch = writeBatch(db);
    batch.set(ref, { name: $('#stName').value.trim(), role: $('#stRole').value.trim(), loc: +$('#stLoc').value, active: $('#stAct').value === '1' });
    batch.set(doc(db, 'balances', id), { pto: +$('#stPto').value || 0, sick: +$('#stSick').value || 0 });
    if (pin) batch.set(doc(db, 'pins', id), { h: await pinHash(id, pin) });
    await batch.commit();
    say('#stMsg', `${$('#stName').value.trim()} saved.`); editSt = null; $('#stForm').reset(); $('#stFormH').textContent = 'Add staff member';
  } catch (err) { say('#stMsg', errText(err), 1); }
};
const cfgData = pre => ({ locs: [...Array(7)].map((_, i) => $('#' + pre + i).value.trim() || 'Location ' + (i + 1)), ot: +$('#' + pre + 'Ot').value || 40 });
$('#suForm').onsubmit = async ev => { ev.preventDefault(); try { await setDoc(doc(db, 'config', 'main'), cfgData('su')); location.hash = '#manage'; } catch (err) { say('#suMsg', errText(err), 1); } };
$('#cfForm').onsubmit = async ev => { ev.preventDefault(); try { await setDoc(doc(db, 'config', 'main'), cfgData('cf')); say('#cfMsg', 'Saved.'); } catch (err) { say('#cfMsg', errText(err), 1); } };
$('#mgForm').onsubmit = async ev => {
  ev.preventDefault(); const m = $('#mgEmail').value.trim().toLowerCase(); if (!m) return;
  try { await setDoc(doc(db, 'config', 'managers'), { emails: [...new Set([...mgrEmails, m])] }); $('#mgEmail').value = ''; say('#mgMsg', `${m} is now a manager.`); } catch (err) { say('#mgMsg', errText(err), 1); }
};

// ---------- clicks
document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act, id = b.dataset.id;
  if (b.tagName === 'A') ev.preventDefault();
  try {
    if (a === 'meOut') { unsub('me:'); meId = null; myPunches = []; myLeave = []; myBal = null; await lockDevice(); renderMe(); }
    else if (a === 'google') {
      const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
      try { await signInWithPopup(auth, p); } catch (e) { if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') await signInWithRedirect(auth, p); else say('#adMsg', errText(e), 1); }
    }
    else if (a === 'adOut') { await signOut(auth); }
    else if (a === 'mtab') { mTab = b.dataset.t; renderMgr(); }
    else if (a === 'swk') { sWeek = +b.dataset.d ? addDays(sWeek, +b.dataset.d) : monday(new Date()); watchSchedule(); renderSch(); }
    else if (a === 'twk') { tWeek = addDays(tWeek, +b.dataset.d); tsEmp = null; watchWeekPunches(); renderTs(); }
    else if (a === 'tsemp') { tsEmp = id; mTab = 'ts'; editP = null; $('#pForm').hidden = true; say('#pMsg', ''); renderMgr(); $('#tDet').scrollIntoView({ behavior: 'smooth' }); }
    else if (a === 'pedit' || a === 'padd') {
      const p = a === 'pedit' ? wkPunches.find(x => x.id === id) : null; editP = p ? p.id : 'new';
      $('#pForm').hidden = false; $('#pFormH').textContent = p ? 'Edit punch' : 'Add a missed punch';
      const base = p ? p.inAt : +addDays(tWeek, Math.max(0, Math.min(6, Math.floor((Date.now() - tWeek) / DAY)))) + 8 * 36e5;
      $('#pIn').value = dtl(base); $('#pOut').value = p ? (p.outAt ? dtl(p.outAt) : '') : dtl(base + 9 * 36e5);
      $('#pLoc').value = p ? p.loc : (emp(tsEmp)?.loc ?? 0); $('#pIn').focus();
    }
    else if (a === 'pcancel') { editP = null; $('#pForm').hidden = true; }
    else if (a === 'pdel') {
      if (!editP || editP === 'new') return;
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to delete'; return; }
      await deleteDoc(doc(db, 'punches', editP)); b.dataset.sure = ''; b.textContent = 'Delete'; editP = null; $('#pForm').hidden = true; say('#pMsg', 'Punch deleted.');
    }
    else if (a === 'lvok' || a === 'lvno') await updateDoc(doc(db, 'leave', id), { status: a === 'lvok' ? 'approved' : 'denied' });
    else if (a === 'sdel') await deleteDoc(doc(db, b.dataset.pub ? 'shifts' : 'drafts', id));
    else if (a === 'copyWeek') {
      const pk = weekKeys(addDays(sWeek, -7)), lf = $('#sLoc').value;
      const src = [...rows(await getDocs(query(collection(db, 'shifts'), where('date', '>=', pk[0]), where('date', '<=', pk[6])))), ...rows(await getDocs(query(collection(db, 'drafts'), where('date', '>=', pk[0]), where('date', '<=', pk[6]))))].filter(s => lf === '' || s.loc === +lf);
      if (!src.length) return say('#shMsg', 'Last week has no shifts to copy.', 1);
      const have = [...shiftsPub, ...drafts], batch = writeBatch(db); let n = 0;
      for (const s of src) { const date = ymd(addDays(pd(s.date), 7)); if (have.some(x => x.emp === s.emp && x.date === date && x.start === s.start)) continue; batch.set(doc(collection(db, 'drafts')), { emp: s.emp, loc: s.loc, date, start: s.start, end: s.end }); if (++n >= 450) break; }
      await batch.commit(); say('#shMsg', `Copied ${n} draft shift${n === 1 ? '' : 's'}.`);
    }
    else if (a === 'pubWeek') {
      const lf = $('#sLoc').value, dr = drafts.filter(s => lf === '' || s.loc === +lf).slice(0, 240);
      if (!dr.length) return say('#shMsg', 'No draft shifts to publish this week.', 1);
      const batch = writeBatch(db);
      for (const s of dr) { batch.set(doc(db, 'shifts', s.id), { emp: s.emp, loc: s.loc, date: s.date, start: s.start, end: s.end }); batch.delete(doc(db, 'drafts', s.id)); }
      await batch.commit(); say('#shMsg', `Published ${dr.length} shift${dr.length === 1 ? '' : 's'}. Staff can see them now.` + (drafts.length > dr.length ? ' Tap Publish again for the rest.' : ''));
    }
    else if (a === 'stEdit') {
      const e = emp(id), bl = balances[id] || {}; editSt = id; $('#stFormH').textContent = 'Edit ' + e.name;
      $('#stName').value = e.name; $('#stRole').value = e.role || ''; $('#stLoc').value = e.loc ?? 0; $('#stPin').value = '';
      $('#stPto').value = bl.pto ?? 0; $('#stSick').value = bl.sick ?? 0; $('#stAct').value = e.active === false ? '0' : '1'; $('#stForm').scrollIntoView({ behavior: 'smooth' });
    }
    else if (a === 'stNew') { editSt = null; $('#stForm').reset(); $('#stFormH').textContent = 'Add staff member'; }
    else if (a === 'mgDel') await setDoc(doc(db, 'config', 'managers'), { emails: mgrEmails.filter(m => m !== id) });
    else if (a === 'csv') {
      const days = weekKeys(tWeek);
      const t = [['Staff', 'Role', ...days, 'Total', 'Overtime'], ...tsData().map(r => [empName(r.id), emp(r.id)?.role || '', ...r.d.map(H), H(r.t), H(r.ot)])].map(r => r.map(c => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
      try { await navigator.clipboard.writeText(t); $('#csvBox').innerHTML = '<p class="msg good">Copied. Paste into Excel, Google Sheets or your payroll system.</p>'; }
      catch { $('#csvBox').innerHTML = '<p class="mut">Copy this text:</p><textarea rows="6" readonly></textarea>'; $('#csvBox textarea').value = t; }
    }
  } catch (err) { banner('Could not save: ' + errText(err)); setTimeout(() => banner(''), 6000); }
});
$('#cLoc').onchange = renderClock; $('#sLoc').onchange = renderSch; $('#tLoc').onchange = renderTs; $('#stQ').oninput = renderSt;

// table labels on phones
new MutationObserver(() => { for (const c of document.querySelectorAll('.stack td:not([data-l])')) { let i = 0, p = c; while (p = p.previousElementSibling) i += p.colSpan; c.dataset.l = c.closest('table').rows[0].cells[i]?.textContent || ''; } }).observe(document.body, { childList: true, subtree: true });

// ---------- start
window.addEventListener('hashchange', route);
tick(); setInterval(tick, 1000); setInterval(() => { if (cfg) { renderClock(); if (view === 'me') renderMe(); } }, 30000);
route();
onAuthStateChanged(auth, async user => {
  if (!user) { try { await signInAnonymously(auth); } catch (e) { banner('Could not connect: ' + errText(e)); } return; }
  for (const k of Object.keys(subs)) { subs[k](); delete subs[k]; }
  meId = null; isMgr = false; renderMe();
  if (!user.isAnonymous) {
    try { await getDoc(doc(db, 'config', 'managers')); isMgr = true; say('#adMsg', ''); }
    catch { say('#adMsg', `${user.email} is not a manager. Ask the main manager to add you in Settings.`, 1); }
  }
  sub('cfg', doc(db, 'config', 'main'), s => { if (s.exists()) cfg = s.data(); else if (!s.metadata.fromCache) cfg = null; else return; cfgReady = true; banner(''); route(); });
  sub('emps', collection(db, 'employees'), q => { emps = rows(q); renderAll(); });
  watchSchedule();
  if (isMgr) startMgr();
  route();
});
