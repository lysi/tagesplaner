'use strict';
/* =====================================================================
   Tagesplan – Tagesplaner mit Routinen, Fristen und Abendrückblick.
   Alle Daten liegen nur lokal auf dem Gerät (localStorage).
   ===================================================================== */

// ---------------------------------------------------------------- Helfer
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);
const clone = o => JSON.parse(JSON.stringify(o));
const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
const pad = n => String(n).padStart(2, '0');

const WD_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const WD_LONG = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const MONTHS_SHORT = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sep.', 'Okt.', 'Nov.', 'Dez.'];
const PALETTE = ['#3b82f6', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#64748b'];

// ---------------------------------------------------------------- Datum
const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => key(new Date());
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return key(d); };
const diffDays = (a, b) => Math.round((parseKey(b) - parseKey(a)) / 86400000);
const isoWd = k => ((parseKey(k).getDay() + 6) % 7) + 1; // 1 = Montag … 7 = Sonntag
const mondayOf = k => addDays(k, 1 - isoWd(k));
const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

function fmtDay(k, long) {
  const t = today();
  if (k === t) return 'Heute';
  if (k === addDays(t, 1)) return 'Morgen';
  if (k === addDays(t, -1)) return 'Gestern';
  const d = parseKey(k);
  const wd = long ? WD_LONG[isoWd(k) - 1] : WD_SHORT[isoWd(k) - 1];
  const year = d.getFullYear() !== new Date().getFullYear() ? ' ' + d.getFullYear() : '';
  return `${wd}, ${d.getDate()}. ${MONTHS_SHORT[d.getMonth()]}${year}`;
}
function isoWeek(k) {
  const d = parseKey(k);
  d.setDate(d.getDate() + 4 - (((d.getDay() + 6) % 7) + 1));
  const y0 = new Date(d.getFullYear(), 0, 1);
  return Math.ceil(((d - y0) / 86400000 + 1) / 7);
}

// ---------------------------------------------------------------- Speicher
const STORE = 'tagesplan.v1';
const DEFAULT_CATS = [
  { id: 'arbeit', name: 'Arbeit', color: '#3b82f6' },
  { id: 'haushalt', name: 'Haushalt', color: '#f59e0b' },
  { id: 'privat', name: 'Privat', color: '#10b981' },
  { id: 'sport', name: 'Sport', color: '#ef4444' }
];

function migrate(s) {
  s = s || {};
  return {
    version: 1,
    tasks: Array.isArray(s.tasks) ? s.tasks : [],
    routines: Array.isArray(s.routines) ? s.routines : [],
    categories: Array.isArray(s.categories) ? s.categories : clone(DEFAULT_CATS),
    settings: Object.assign({ reviewTime: '19:00', morning: true, reminderMin: 15, notify: false }, s.settings || {}),
    meta: Object.assign({
      lastOpenDay: null, lastBackup: null, lastReview: null, reviewDismissed: null,
      morningDismissed: null, backupNag: null, installHidden: false, notified: {}, doneCount: 0
    }, s.meta || {})
  };
}
function load() {
  try { const raw = localStorage.getItem(STORE); if (raw) return migrate(JSON.parse(raw)); } catch (e) { console.error(e); }
  return migrate({});
}
let S = load();
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(S)); }
  catch (e) { toast('Speichern fehlgeschlagen – Speicher voll?'); }
}
function commit() { save(); render(); }

// Rückgängig
let undoSnap = null;
const snapshot = () => { undoSnap = JSON.stringify(S); };

// ---------------------------------------------------------------- Modelle
function newTask(o = {}) {
  return Object.assign({
    id: uid(), title: '', date: today(), time: '', deadline: '', priority: 'normal', categoryId: null,
    subtasks: [], notes: '', done: false, doneAt: null, carried: 0, createdAt: Date.now()
  }, o);
}
function newRoutine(o = {}) {
  const r = Object.assign({
    id: uid(), title: '', start: today(), time: '', priority: 'normal', categoryId: null,
    pauses: [], done: {}, skipped: {}, createdAt: Date.now()
  }, o);
  r.rule = Object.assign({ type: 'weekly', every: 1, days: [isoWd(today())], day: parseKey(today()).getDate() }, o.rule || {});
  return r;
}
const catById = id => S.categories.find(c => c.id === id) || null;

// ---------------------------------------------------------------- Routinen-Logik
function occurs(r, k) {
  if (k < r.start) return false;
  const R = r.rule, n = Math.max(1, R.every || 1);
  if (R.type === 'daily') return diffDays(r.start, k) % n === 0;
  if (R.type === 'weekly') {
    if (!R.days || !R.days.includes(isoWd(k))) return false;
    return (diffDays(mondayOf(r.start), mondayOf(k)) / 7) % n === 0;
  }
  if (R.type === 'monthly') {
    const d = parseKey(k), s = parseKey(r.start);
    const months = (d.getFullYear() - s.getFullYear()) * 12 + d.getMonth() - s.getMonth();
    if (months % n) return false;
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return d.getDate() === Math.min(R.day || 1, last);
  }
  return false;
}
const isPaused = (r, k) => (r.pauses || []).some(p => k >= p.from && (!p.to || k <= p.to));
const activeOn = (r, k) => occurs(r, k) && !isPaused(r, k) && !(r.skipped && r.skipped[k]);
function nextOcc(r, from = today()) {
  for (let i = 0; i < 800; i++) { const k = addDays(from, i); if (activeOn(r, k)) return k; }
  return null;
}
function streak(r) {
  let k = today(), count = 0;
  if (!(activeOn(r, k) && r.done[k])) k = addDays(k, -1);
  for (let guard = 0; k >= r.start && guard < 1500; guard++, k = addDays(k, -1)) {
    if (!activeOn(r, k)) continue;
    if (r.done[k]) count++; else break;
  }
  return count;
}
function describeRule(r) {
  const R = r.rule, n = R.every || 1;
  if (R.type === 'daily') return n === 1 ? 'Täglich' : `Alle ${n} Tage`;
  if (R.type === 'weekly') {
    const ds = [...(R.days || [])].sort((a, b) => a - b), j = ds.join();
    let w;
    if (ds.length === 7) w = 'täglich';
    else if (j === '1,2,3,4,5') w = 'werktags';
    else if (j === '6,7') w = 'am Wochenende';
    else if (ds.length === 1) w = WD_LONG[ds[0] - 1];
    else w = ds.map(d => WD_SHORT[d - 1]).join(', ');
    if (n === 1) return ds.length === 1 ? 'Jeden ' + w : cap(w);
    return `Alle ${n} Wochen · ${w}`;
  }
  return n === 1 ? `Monatlich am ${R.day}.` : `Alle ${n} Monate am ${R.day}.`;
}
function setPause(r, until) {
  const t = today();
  r.pauses = r.pauses || [];
  r.pauses.push({ from: t, to: until || null });
}
function resume(r) {
  const t = today(), y = addDays(t, -1);
  r.pauses = (r.pauses || []).flatMap(p => {
    if (t >= p.from && (!p.to || t <= p.to)) return p.from === t ? [] : [{ from: p.from, to: y }];
    if (p.from > t) return [];
    return [p];
  });
}
function pauseInfo(r) {
  const t = today();
  return (r.pauses || []).find(p => t >= p.from && (!p.to || t <= p.to)) || null;
}

// ---------------------------------------------------------------- Einträge eines Tages
function itemsFor(k) {
  const items = [];
  for (const t of S.tasks) if (t.date === k) items.push({ kind: 'task', t, id: t.id, title: t.title, time: t.time, priority: t.priority, cat: t.categoryId, done: !!t.done });
  for (const r of S.routines) if (activeOn(r, k)) items.push({ kind: 'routine', r, id: r.id, title: r.title, time: r.time, priority: r.priority, cat: r.categoryId, done: !!r.done[k] });
  return items.sort(sortItems);
}
function sortItems(a, b) {
  return (a.done - b.done)
    || ((a.time ? 0 : 1) - (b.time ? 0 : 1))
    || (a.time || '').localeCompare(b.time || '')
    || ((b.priority === 'high') - (a.priority === 'high'))
    || a.title.localeCompare(b.title, 'de');
}
const deadlineTasks = () => S.tasks.filter(t => !t.done && t.deadline && !t.date).sort((a, b) => a.deadline.localeCompare(b.deadline));

function deadlineBadge(dl) {
  const d = diffDays(today(), dl);
  let cls, txt;
  if (d < 0) { cls = 'b-over'; txt = `Frist überfällig (${-d} T.)`; }
  else if (d === 0) { cls = 'b-over'; txt = 'Frist heute'; }
  else if (d === 1) { cls = 'b-soon'; txt = 'Frist morgen'; }
  else if (d <= 3) { cls = 'b-mid'; txt = `Frist in ${d} Tagen`; }
  else { cls = 'b-far'; txt = 'bis ' + fmtDay(dl); }
  return `<span class="badge ${cls}">${txt}</span>`;
}

// ---------------------------------------------------------------- Tagwechsel
function rollover() {
  const t = today();
  for (const x of S.tasks) {
    if (!x.done && x.date && x.date < t) { x.date = t; x.carried = (x.carried || 0) + 1; }
  }
}
function prune() {
  const t = today();
  const limitTask = Date.now() - 90 * 86400000;
  S.tasks = S.tasks.filter(x => !(x.done && x.doneAt && x.doneAt < limitTask));
  const lim = addDays(t, -800);
  for (const r of S.routines) {
    for (const k of Object.keys(r.done || {})) if (k < lim) delete r.done[k];
    for (const k of Object.keys(r.skipped || {})) if (k < lim) delete r.skipped[k];
  }
}
function dayCheck() {
  const k = today();
  if (!S.meta.firstUse) S.meta.firstUse = k;
  if (S.meta.lastOpenDay !== k) {
    S.meta.lastOpenDay = k;
    S.meta.notified = {};
    prune();
  }
  rollover();
  save();
}

// ---------------------------------------------------------------- UI-Zustand
const savedTab = sessionStorage.getItem('tab');
const ui = {
  tab: savedTab === 'week' ? 'calendar' : (savedTab || 'today'),
  calMode: 'month', monthOffset: 0, selDay: today(),
  weekOffset: 0, showDone: true, suppressClick: false
};
let lastRenderDay = today();

function render() {
  lastRenderDay = today();
  const v = $('#view');
  v.innerHTML = ui.tab === 'calendar' ? renderCalendar()
    : ui.tab === 'routines' ? renderRoutines()
    : ui.tab === 'more' ? renderMore()
    : renderToday();
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.tab));
  $('#fab').hidden = ui.tab === 'more';
  if (ui.tab === 'more') updatePersistLabel();
}

// ---------------------------------------------------------------- Bausteine
function ring(n, total) {
  const r = 22, c = 2 * Math.PI * r, p = total ? n / total : 0;
  return `<div class="ring ${total && n === total ? 'full' : ''}"><svg viewBox="0 0 52 52">
    <circle cx="26" cy="26" r="${r}" class="ring-bg"/>
    <circle cx="26" cy="26" r="${r}" class="ring-fg" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - p)).toFixed(2)}" transform="rotate(-90 26 26)"/>
  </svg><span>${n}/${total}</span></div>`;
}

function itemRow(i, date) {
  const cat = catById(i.cat);
  const meta = [];
  if (i.time) meta.push(`<span class="m-time">${i.time}</span>`);
  if (i.kind === 'routine') {
    meta.push(`<span>↻ ${esc(describeRule(i.r))}</span>`);
    const s = streak(i.r);
    if (s >= 2) meta.push(`<span class="m-streak">🔥 ${s}</span>`);
  } else {
    const t = i.t;
    if (t.subtasks && t.subtasks.length) {
      const d = t.subtasks.filter(s => s.done).length;
      meta.push(`<span>☑︎ ${d}/${t.subtasks.length}</span>`);
    }
    if (t.deadline && !t.done) meta.push(deadlineBadge(t.deadline));
    if (t.carried && !t.done) meta.push(`<span class="m-carried">↪ verschoben${t.carried > 1 ? ' ×' + t.carried : ''}</span>`);
    if (t.notes) meta.push('<span>📝</span>');
  }
  if (cat) meta.push(`<span><i class="dot" style="background:${esc(cat.color)}"></i>${esc(cat.name)}</span>`);
  return `<div class="item ${i.done ? 'done' : ''} ${i.priority === 'high' ? 'prio' : ''} ${i.kind === 'routine' ? 'routine-item' : ''}" data-kind="${i.kind}" data-id="${i.id}" data-date="${date || ''}">
    <button class="check" data-act="toggle" aria-label="Erledigt"></button>
    <div class="body" data-act="open">
      <div class="title">${i.priority === 'high' ? '<span class="flag">!</span>' : ''}${esc(i.title)}</div>
      ${meta.length ? `<div class="meta">${meta.join('')}</div>` : ''}
    </div>
    ${cat ? `<i class="cat-bar" style="background:${esc(cat.color)}"></i>` : ''}
  </div>`;
}
const taskItem = t => ({ kind: 'task', t, id: t.id, title: t.title, time: t.time, priority: t.priority, cat: t.categoryId, done: !!t.done });

function banner(cls, title, text, acts) {
  return `<div class="banner ${cls}"><h4>${title}</h4><p>${text}</p>
    <div class="acts">${acts.map(([l, a], i) => `<button class="${i ? 'sec' : ''}" data-act="${a}">${l}</button>`).join('')}</div></div>`;
}
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

function reviewDue() {
  const k = today();
  if (S.meta.lastReview === k || S.meta.reviewDismissed === k) return false;
  if (nowMinutes() < toMin(S.settings.reviewTime || '19:00')) return false;
  return itemsFor(k).some(i => !i.done);
}
function backupDue() {
  if (!S.tasks.length && !S.routines.length) return false;
  if (S.meta.backupNag === today()) return false;
  if (!S.meta.lastBackup && S.meta.firstUse && diffDays(S.meta.firstUse, today()) < 3) return false;
  return !S.meta.lastBackup || diffDays(S.meta.lastBackup, today()) >= 14;
}

function banners() {
  const out = [], k = today();
  if (!isStandalone() && !S.meta.installHidden) {
    out.push(banner('', '📲 Als App installieren',
      'Tippe in Safari unten auf <b>Teilen</b> (□↑) und dann auf <b>Zum Home-Bildschirm</b>. Danach startet der Planer wie eine App – auch offline.',
      [['Verstanden', 'hide-install']]));
  }
  if (reviewDue()) {
    const open = itemsFor(k).filter(i => !i.done).length;
    out.push(banner('review', '🌙 Zeit für den Abendrückblick',
      `${open} Eintrag${open === 1 ? ' ist' : 'e sind'} noch offen. Entscheide kurz, was damit passiert.`,
      [['Rückblick starten', 'review'], ['Später', 'dismiss-review']]));
  }
  if (backupDue()) {
    const last = S.meta.lastBackup;
    out.push(banner('backup', '💾 Zeit für ein Backup',
      last ? `Dein letztes Backup ist ${diffDays(last, today())} Tage her.` : 'Du hast noch kein Backup erstellt. Sichere deine Daten z. B. in iCloud Drive.',
      [['Jetzt sichern', 'backup'], ['Später', 'dismiss-backup']]));
  }
  return out.join('');
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 17 ? 'Hallo' : 'Guten Abend';
}
const shortDate = k => { const d = parseKey(k); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.`; };

// ---------------------------------------------------------------- Vorschläge
const DEFAULT_QUICK = ['Einkaufen', 'Wäsche waschen', 'Aufräumen', 'Sport', 'E-Mails beantworten', 'Lernen', 'Rechnungen bezahlen'];
function quickSuggestions() {
  const k = today();
  const openToday = new Set(itemsFor(k).filter(i => !i.done).map(i => i.title.toLowerCase()));
  const freq = new Map();
  for (const t of S.tasks) {
    const n = t.title.trim(); if (!n || n.length > 28) continue;
    freq.set(n, (freq.get(n) || 0) + 1);
  }
  const used = [...freq.entries()].filter(([n, c]) => c >= 2).sort((a, b) => b[1] - a[1]).map(([n]) => n);
  const list = [];
  for (const n of [...used, ...DEFAULT_QUICK]) {
    if (list.length >= 6) break;
    if (openToday.has(n.toLowerCase()) || list.some(x => x.toLowerCase() === n.toLowerCase())) continue;
    list.push(n);
  }
  return list;
}
function smartHints() {
  const k = today(), hints = [];
  for (const t of S.tasks.filter(t => !t.done && t.deadline && t.deadline < k).slice(0, 2)) {
    hints.push({ icon: '⚠️', tone: 'warn', title: `„${t.title}“ ist überfällig`, text: `Frist war ${fmtDay(t.deadline)} – heute erledigen?`, act: 'plan-today', id: t.id });
  }
  for (const t of S.tasks.filter(t => !t.done && t.deadline && !t.date && t.deadline >= k && diffDays(k, t.deadline) <= 3).slice(0, 2)) {
    const d = diffDays(k, t.deadline);
    hints.push({ icon: '⏳', tone: 'warn', title: `„${t.title}“ ${d === 0 ? 'ist heute fällig' : d === 1 ? 'ist morgen fällig' : `ist in ${d} Tagen fällig`}`, text: 'Für heute einplanen?', act: 'plan-today', id: t.id });
  }
  const stuck = S.tasks.find(t => !t.done && t.date === k && (t.carried || 0) >= 2);
  if (stuck) hints.push({ icon: '🔁', title: `„${stuck.title}“ schon ${stuck.carried}× verschoben`, text: 'Heute anpacken, aufteilen oder löschen?', act: 'open-task', id: stuck.id });
  const y = addDays(k, -1);
  const missed = S.routines.find(r => activeOn(r, y) && !r.done[y] && y >= r.start);
  if (missed) hints.push({ icon: '💪', title: `Gestern „${missed.title}“ verpasst`, text: 'Heute wieder einsteigen – du schaffst das!', act: 'open-routine', id: missed.id });
  const tom = addDays(k, 1);
  if (!itemsFor(tom).length) hints.push({ icon: '🗓️', title: 'Morgen ist noch frei', text: 'Plane schon etwas für morgen ein.', act: 'add-day', day: tom });
  if (!S.routines.length) hints.push({ icon: '🔁', title: 'Lege deine erste Routine an', text: 'z. B. „Jeden Montag Müll rausbringen“', act: 'new-routine' });
  const high = itemsFor(k).filter(i => !i.done && i.priority === 'high');
  if (high.length && new Date().getHours() >= 15) hints.push({ icon: '❗', title: `${high.length} wichtige${high.length === 1 ? 's' : ''} Ding${high.length === 1 ? '' : 'e'} noch offen`, text: high.map(i => i.title).slice(0, 2).join(', '), act: 'noop' });
  return hints.slice(0, 3);
}
function suggestionsCard() {
  const hints = smartHints(), quick = quickSuggestions();
  return `<div class="card">
    <div class="card-h"><span class="card-title"><span class="ci">✨</span>Vorschläge</span></div>
    ${hints.map(h => `<button class="hint-row ${h.tone || ''}" data-act="${h.act}" ${h.id ? `data-id="${h.id}"` : ''} ${h.day ? `data-day="${h.day}"` : ''}>
      <span class="hi">${h.icon}</span><span class="ht"><b>${esc(h.title)}</b><small>${esc(h.text)}</small></span>${h.act !== 'noop' ? '<span class="chev">›</span>' : ''}</button>`).join('')}
    <div class="label" style="margin:${hints.length ? '16px' : '0'} 2px 10px">Schnell für heute hinzufügen</div>
    <div class="chips">${quick.map(q => `<button class="chip" data-act="qadd" data-v="${esc(q)}">+ ${esc(q)}</button>`).join('')}</div>
  </div>`;
}

// ---------------------------------------------------------------- Ansicht: Heute
function weekStrip() {
  const t = today(), s = mondayOf(t);
  let h = '';
  for (let i = 0; i < 7; i++) {
    const k = addDays(s, i), d = parseKey(k), items = itemsFor(k);
    const open = items.filter(x => !x.done).length;
    const all = items.length && !open;
    h += `<button class="ws-cell ${k === t ? 'today' : ''} ${k < t ? 'past' : ''} ${items.length ? 'has' : ''}" data-act="goto-day" data-day="${k}">
      <span>${WD_SHORT[i]}</span><b>${d.getDate()}</b><small>${all ? '✓' : items.length ? open : '·'}</small></button>`;
  }
  return `<div class="card"><div class="card-h"><span class="card-title"><span class="ci">📅</span>Diese Woche</span><button class="link" data-act="goto-day" data-day="${t}">Kalender ›</button></div>
    <div class="week-strip">${h}</div></div>`;
}

function renderToday() {
  const k = today(), d = parseKey(k);
  const items = itemsFor(k);
  const open = items.filter(i => !i.done), done = items.filter(i => i.done);
  const high = open.filter(i => i.priority === 'high').length;
  const next = open.find(i => i.time && toMin(i.time) >= nowMinutes()) || open.find(i => i.time);
  const nd = S.tasks.filter(t => !t.done && t.deadline).sort((a, b) => a.deadline.localeCompare(b.deadline))[0];
  let best = { s: 0, r: null };
  for (const r of S.routines) { const s = streak(r); if (s > best.s) best = { s, r }; }
  const pct = items.length ? Math.round(done.length / items.length * 100) : 0;

  let h = `<header class="top"><div><div class="eyebrow">${WD_LONG[isoWd(k) - 1]}, ${d.getDate()}. ${MONTHS[d.getMonth()]}</div>
    <h1>${greeting()} 👋</h1>
    <p class="subline">${!items.length ? 'Heute ist noch nichts geplant.' : !open.length ? 'Alles erledigt – stark! 🎉' : next ? `Als Nächstes: <b>${next.time} · ${esc(next.title)}</b>` : `Noch <b>${open.length}</b> offen für heute.`}</p></div></header>`;
  h += banners();
  h += `<div class="stats">
    <div class="stat-card hero"><div class="label">Offen heute</div><div class="num">${open.length}</div><div class="sub">${high ? `davon ${high} wichtig` : open.length ? 'Los geht’s!' : 'Feierabend 🎉'}</div></div>
    <div class="stat-card"><div class="label">Fortschritt</div><div class="num">${done.length}<span class="of">/${items.length}</span></div><div class="bar"><i style="width:${pct}%"></i></div></div>
    <button class="stat-card" ${nd ? `data-act="open-task" data-id="${nd.id}"` : 'data-act="quick"'}><div class="label">Nächste Frist</div><div class="num ${nd && nd.deadline <= k ? 'warn' : ''}">${nd ? shortDate(nd.deadline) : '–'}</div><div class="sub">${nd ? esc(nd.title) : 'Keine Fristen'}</div></button>
    <button class="stat-card" ${best.r ? `data-act="open-routine" data-id="${best.r.id}"` : 'data-act="new-routine"'}><div class="label">Beste Serie</div><div class="num">🔥 ${best.s}</div><div class="sub">${best.r ? esc(best.r.title) : 'Routine anlegen ›'}</div></button>
  </div>`;
  h += weekStrip();

  h += `<div class="sec-h"><h2 class="sec">Heute</h2><span>${open.length ? open.length + ' offen' : ''}</span></div>`;
  if (!items.length) h += `<div class="empty card"><div class="big-emoji">🌤️</div><b>Nichts geplant für heute</b>Tippe auf <b style="display:inline">+</b> oder nimm einen Vorschlag unten.</div>`;
  else if (!open.length) h += `<div class="empty card"><div class="big-emoji">🎉</div><b>Alles erledigt!</b>Genieß den Rest des Tages.</div>`;
  h += `<div class="list">${open.map(i => itemRow(i, k)).join('')}</div>`;
  const dl = deadlineTasks();
  if (dl.length) h += `<div class="sec-h"><h2 class="sec">Fristen</h2><span>${dl.length}</span></div><div class="list">${dl.map(t => itemRow(taskItem(t), '')).join('')}</div>`;
  if (done.length) {
    h += `<button class="done-toggle" data-act="toggle-done"><span>Erledigt (${done.length})</span><span>${ui.showDone ? '▾' : '▸'}</span></button>`;
    if (ui.showDone) h += `<div class="list">${done.map(i => itemRow(i, k)).join('')}</div>`;
  }
  h += `<div class="sec-h"><h2 class="sec">Für dich</h2></div>` + suggestionsCard();
  h += `<div class="actions">
    <button class="action-row" data-act="quick"><span class="ai">+</span>Aufgabe planen<span class="chev">›</span></button>
    <button class="action-row" data-act="new-routine"><span class="ai">↻</span>Routine anlegen<span class="chev">›</span></button>
    <button class="action-row" data-act="review"><span class="ai">🌙</span>Abendrückblick<span class="chev">›</span></button>
  </div>`;
  return h;
}

// ---------------------------------------------------------------- Ansicht: Kalender
function renderCalendar() {
  let h = `<header class="top"><div><div class="eyebrow">Planung</div><h1>Kalender</h1></div>
    <button class="pill-btn" data-act="cal-today">Heute</button></header>
    <div class="seg">${[['month', 'Monat'], ['week', 'Woche']].map(([v, l]) => `<button class="${ui.calMode === v ? 'on' : ''}" data-act="calmode" data-v="${v}">${l}</button>`).join('')}</div>`;
  return h + (ui.calMode === 'week' ? renderWeekBody() : renderMonth());
}
function monthStart(offset) { const d = parseKey(today()); return new Date(d.getFullYear(), d.getMonth() + offset, 1); }
function renderMonth() {
  const t = today(), first = monthStart(ui.monthOffset);
  const y = first.getFullYear(), m = first.getMonth(), daysIn = new Date(y, m + 1, 0).getDate();
  const lead = isoWd(key(first)) - 1;
  let total = 0, doneN = 0, free = 0, cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="cal-cell blank"></div>';
  for (let d = 1; d <= daysIn; d++) {
    const k = key(new Date(y, m, d)), items = itemsFor(k), n = items.length;
    const open = items.filter(x => !x.done).length;
    total += n; doneN += n - open; if (!n) free++;
    const dl = S.tasks.some(x => !x.done && x.deadline === k);
    const lvl = !n ? 0 : n <= 2 ? 1 : n <= 4 ? 2 : 3;
    cells += `<button class="cal-cell lvl${lvl} ${k === t ? 'today' : ''} ${k === ui.selDay ? 'sel' : ''} ${k < t ? 'past' : ''} ${isoWd(k) >= 6 ? 'we' : ''}" data-act="selday" data-day="${k}">
      <b>${d}</b>${n ? `<small>${open ? (k < t ? n : open) : '✓'}</small>` : ''}${dl ? '<i class="dl"></i>' : ''}</button>`;
  }
  const sel = ui.selDay, sd = parseKey(sel), selItems = itemsFor(sel);
  const selDl = S.tasks.filter(x => !x.done && !x.date && x.deadline === sel);
  const selOpen = selItems.filter(x => !x.done).length;
  return `
  <div class="stats three">
    <div class="stat-card hero"><div class="label">Einträge</div><div class="num">${total}</div><div class="sub">im ${MONTHS_SHORT[m]}</div></div>
    <div class="stat-card"><div class="label">Erledigt</div><div class="num">${doneN}</div><div class="sub">${total ? Math.round(doneN / total * 100) : 0} %</div></div>
    <div class="stat-card"><div class="label">Freie Tage</div><div class="num">${free}</div><div class="sub">von ${daysIn}</div></div>
  </div>
  <div class="card">
    <div class="card-h"><span class="card-title"><span class="ci">📅</span>Kalender</span><span class="muted small">Tag antippen zum Ansehen</span></div>
    <div class="mnav"><button class="navbtn" data-act="month-prev" aria-label="Vorheriger Monat">‹</button><b>${MONTHS[m]} ${y}</b><button class="navbtn" data-act="month-next" aria-label="Nächster Monat">›</button></div>
    <div class="cal-grid">${WD_SHORT.map((w, i) => `<div class="cal-wd ${i >= 5 ? 'we' : ''}">${w}</div>`).join('')}${cells}</div>
    <div class="cal-legend"><span><i class="lg lvl1"></i>1–2</span><span><i class="lg lvl2"></i>3–4</span><span><i class="lg lvl3"></i>5+</span><span><i class="dl static"></i>Frist</span></div>
  </div>
  <div class="card agenda">
    <div class="card-h"><div><div class="label">${sel === t ? 'Heute' : sel === addDays(t, 1) ? 'Morgen' : sel === addDays(t, -1) ? 'Gestern' : 'Ausgewählt'}</div>
      <div class="agenda-title">${WD_LONG[isoWd(sel) - 1]}, ${sd.getDate()}. ${MONTHS[sd.getMonth()]}</div></div>
      <button class="round-btn" data-act="add-day" data-day="${sel}" aria-label="Hinzufügen">+</button></div>
    ${selItems.length || selDl.length
      ? `<div class="muted small" style="margin:-4px 2px 10px">${selItems.length} Eintr${selItems.length === 1 ? 'ag' : 'äge'} · ${selOpen} offen${selDl.length ? ` · ${selDl.length} Frist${selDl.length === 1 ? '' : 'en'}` : ''}</div>
         <div class="list flat">${selItems.map(x => itemRow(x, sel)).join('')}${selDl.map(x => itemRow(taskItem(x), '')).join('')}</div>`
      : `<div class="empty small-empty">Frei 🌿<br><button class="link" data-act="add-day" data-day="${sel}">Etwas planen ›</button></div>`}
  </div>`;
}
function renderWeekBody() {
  const t = today();
  const start = addDays(mondayOf(t), ui.weekOffset * 7), end = addDays(start, 6);
  const sd = parseKey(start), ed = parseKey(end);
  const range = sd.getMonth() === ed.getMonth()
    ? `${sd.getDate()}.–${ed.getDate()}. ${MONTHS[ed.getMonth()]}`
    : `${sd.getDate()}. ${MONTHS_SHORT[sd.getMonth()]} – ${ed.getDate()}. ${MONTHS_SHORT[ed.getMonth()]}`;
  let h = `<div class="weeknav"><button class="navbtn" data-act="week-prev" aria-label="Vorherige Woche">‹</button>
    <div class="wk">KW ${isoWeek(start)}<small>${range}</small></div>
    <button class="navbtn" data-act="week-next" aria-label="Nächste Woche">›</button></div>
    <div class="drag-hint">Aufgabe gedrückt halten und auf einen anderen Tag ziehen</div>`;
  for (let i = 0; i < 7; i++) {
    const k = addDays(start, i), d = parseKey(k);
    const items = itemsFor(k);
    const dls = S.tasks.filter(x => !x.done && !x.date && x.deadline === k);
    const label = k === t ? 'Heute' : k === addDays(t, 1) ? 'Morgen' : WD_LONG[i];
    h += `<section class="day ${k === t ? 'is-today' : ''} ${k < t ? 'past' : ''}" data-day="${k}">
      <div class="day-h"><span>${label}<small>${d.getDate()}. ${MONTHS_SHORT[d.getMonth()]}</small></span>
      <span class="day-count">${items.length ? items.length : ''}</span>
      <button class="add-day" data-act="add-day" data-day="${k}" aria-label="Aufgabe hinzufügen">+</button></div>
      <div class="list">${items.map(x => itemRow(x, k)).join('')}${dls.map(x => itemRow(taskItem(x), '')).join('')}</div></section>`;
  }
  return h;
}

// ---------------------------------------------------------------- Ansicht: Routinen
function renderRoutines() {
  const list = [...S.routines].sort((a, b) => {
    const pa = !!pauseInfo(a), pb = !!pauseInfo(b);
    return (pa - pb) || (nextOcc(a) || '9').localeCompare(nextOcc(b) || '9') || a.title.localeCompare(b.title, 'de');
  });
  let h = `<header class="top"><div><div class="eyebrow">Feste Aufgaben</div><h1>Routinen</h1></div>
    <button class="round-btn" data-act="new-routine" aria-label="Neue Routine">+</button></header>`;
  if (!list.length) {
    return h + `<div class="empty"><div class="big-emoji">🔁</div><b>Noch keine Routinen</b>
      Lege feste Aufgaben an, die regelmäßig wiederkommen – z. B. „Jeden Montag Müll rausbringen“ oder „Alle 2 Wochen Bettwäsche wechseln“.
      <button class="btn" data-act="new-routine" style="margin-top:18px">Erste Routine anlegen</button></div>`;
  }
  h += '<div class="list">';
  for (const r of list) {
    const p = pauseInfo(r), nx = nextOcc(r), s = streak(r), cat = catById(r.categoryId);
    const side = p ? `⏸ Pausiert${p.to ? '<br>bis ' + fmtDay(p.to) : ''}` : (nx ? (nx === today() ? (r.done[nx] ? '✓ Heute erledigt' : 'Heute') : fmtDay(nx)) : '—');
    h += `<div class="rcard ${p ? 'paused' : ''}" data-act="open-routine" data-id="${r.id}">
      <div class="rmain"><div class="rtitle">${r.priority === 'high' ? '<span class="flag">!</span>' : ''}${esc(r.title)}</div>
      <div class="rsub">${esc(describeRule(r))}${r.time ? ' · ' + r.time : ''}${cat ? ` · <i class="dot" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${esc(cat.color)}"></i> ${esc(cat.name)}` : ''}</div></div>
      <div class="rside">${s >= 1 ? `<span class="m-streak">🔥 ${s}</span>` : ''}${side}</div></div>`;
  }
  return h + '</div><p class="foot">🔥 = Serie: wie oft hintereinander du die Routine erledigt hast.</p>';
}

// ---------------------------------------------------------------- Ansicht: Mehr
function sw(name, checked, attr = '') {
  return `<label class="switch"><input type="checkbox" name="${name}" ${checked ? 'checked' : ''} ${attr}><span></span></label>`;
}
function weekStats() {
  const start = mondayOf(today()), end = addDays(start, 6);
  let tasks = 0, routines = 0;
  for (const t of S.tasks) if (t.done && t.doneAt) { const k = key(new Date(t.doneAt)); if (k >= start && k <= end) tasks++; }
  for (const r of S.routines) for (const k of Object.keys(r.done)) if (k >= start && k <= end) routines++;
  const best = S.routines.reduce((m, r) => Math.max(m, streak(r)), 0);
  return { tasks, routines, best };
}
function renderMore() {
  const st = weekStats();
  const notifSupported = 'Notification' in window;
  return `<header class="top"><div><div class="eyebrow">Einstellungen</div><h1>Mehr</h1></div></header>
  <h2 class="sec">Diese Woche</h2>
  <div class="stat-grid">
    <div class="stat"><b>${st.tasks}</b><span>Aufgaben erledigt</span></div>
    <div class="stat"><b>${st.routines}</b><span>Routinen erledigt</span></div>
    <div class="stat"><b>🔥 ${st.best}</b><span>Beste Serie</span></div>
  </div>

  <h2 class="sec">Kategorien</h2>
  <div class="group">
    ${S.categories.map(c => `<div class="row">
      <input type="color" class="color" value="${esc(c.color)}" data-set="catcolor" data-id="${c.id}" aria-label="Farbe">
      <input class="plain" value="${esc(c.name)}" data-set="catname" data-id="${c.id}" aria-label="Name">
      <button class="x" data-act="catdel" data-id="${c.id}" aria-label="Löschen">✕</button></div>`).join('')}
    <div class="row"><button class="btn-text" data-act="catadd">+ Kategorie hinzufügen</button></div>
  </div>

  <h2 class="sec">Tagesablauf</h2>
  <div class="group">
    <div class="row"><span>Abendrückblick ab</span><input type="time" value="${S.settings.reviewTime}" data-set="reviewTime"></div>
    <div class="row"><button class="btn-text" data-act="review">Abendrückblick jetzt starten</button></div>
  </div>

  <h2 class="sec">Erinnerungen</h2>
  <div class="group">
    <div class="row"><span>Mitteilungen</span>${sw('notify', S.settings.notify && notifSupported && Notification.permission === 'granted', 'data-set="notify"')}</div>
    <div class="row"><span>Vorlaufzeit</span><select data-set="reminderMin">
      ${[0, 5, 10, 15, 30, 60, 120].map(m => `<option value="${m}" ${S.settings.reminderMin === m ? 'selected' : ''}>${m === 0 ? 'Zur Uhrzeit' : m < 60 ? m + ' Min. vorher' : (m / 60) + ' Std. vorher'}</option>`).join('')}
    </select></div>
    <div class="row"><button class="btn-text" data-act="ics-all">📅 Alle Routinen in den Kalender</button></div>
  </div>
  <p class="foot">Mitteilungen der App kommen nur, solange sie geöffnet ist. Für Erinnerungen, die immer zuverlässig kommen,
  trag Aufgaben oder Routinen über „In Kalender eintragen“ in deinen iPhone-Kalender ein – dort klingelt dann der Kalender.</p>

  <h2 class="sec">Datensicherung</h2>
  <div class="group">
    <div class="row"><span>Letztes Backup</span><span class="muted">${S.meta.lastBackup ? fmtDay(S.meta.lastBackup) : 'noch nie'}</span></div>
    <div class="row"><button class="btn-text" data-act="backup">Backup exportieren</button></div>
    <div class="row"><button class="btn-text" data-act="restore">Backup wiederherstellen</button></div>
    <div class="row"><span>Speicher geschützt</span><span class="muted" id="persist">…</span></div>
  </div>
  <p class="foot">Alle Daten bleiben nur auf diesem iPhone. Exportiere ab und zu ein Backup (z. B. in iCloud Drive), damit nichts verloren geht.</p>

  <div class="group" style="margin-top:22px"><div class="row"><button class="btn-text danger" data-act="wipe">Alle Daten löschen</button></div></div>
  <p class="foot" style="text-align:center;margin-top:18px">Tagesplan · Version 1.0</p>`;
}
function updatePersistLabel() {
  const el = $('#persist');
  if (!el) return;
  if (navigator.storage && navigator.storage.persisted) {
    navigator.storage.persisted().then(p => { el.textContent = p ? 'Ja ✓' : 'Nein (nach Installation)'; }).catch(() => { el.textContent = '–'; });
  } else el.textContent = '–';
}

// ---------------------------------------------------------------- Bottom Sheet
let sheet = null;
function openSheet(renderFn, handler) {
  closeSheet(true);
  const bd = document.createElement('div'); bd.className = 'backdrop';
  const sh = document.createElement('div'); sh.className = 'sheet';
  sh.setAttribute('role', 'dialog');
  document.body.append(bd, sh);
  sheet = { bd, sh, renderFn, handler };
  sh.innerHTML = '<div class="grabber"></div>' + renderFn();
  bd.addEventListener('click', () => closeSheet());
  sh.addEventListener('click', e => {
    const a = e.target.closest('[data-a]');
    if (a && sh.contains(a)) handler(a.dataset.a, a, e);
  });
  sh.addEventListener('change', e => { if (e.target.dataset.c) handler('change:' + e.target.dataset.c, e.target, e); });
  sh.addEventListener('input', e => { if (e.target.dataset.i) handler('input:' + e.target.dataset.i, e.target, e); });
  sh.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.enter) { e.preventDefault(); handler(e.target.dataset.enter, e.target, e); } });
  document.body.classList.add('noscroll');
  requestAnimationFrame(() => requestAnimationFrame(() => { bd.classList.add('show'); sh.classList.add('show'); }));
  return sh;
}
function rerenderSheet() {
  if (!sheet) return;
  const top = sheet.sh.scrollTop;
  sheet.sh.innerHTML = '<div class="grabber"></div>' + sheet.renderFn();
  sheet.sh.scrollTop = top;
}
function closeSheet(instant) {
  if (!sheet) return;
  const { bd, sh } = sheet;
  sheet = null;
  document.body.classList.remove('noscroll');
  if (instant) { bd.remove(); sh.remove(); return; }
  bd.classList.remove('show'); sh.classList.remove('show');
  setTimeout(() => { bd.remove(); sh.remove(); }, 300);
}
const field = n => sheet && sheet.sh.querySelector(`[name="${n}"]`);
function shake(el) { if (!el) return; el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }

function catChips(sel) {
  return `<div class="chips">
    <button class="chip ${!sel ? 'on' : ''}" data-a="cat" data-v="">Keine</button>
    ${S.categories.map(c => `<button class="chip ${sel === c.id ? 'on' : ''}" data-a="cat" data-v="${c.id}"><i class="dot" style="background:${esc(c.color)}"></i>${esc(c.name)}</button>`).join('')}
  </div>`;
}

// ---------------------------------------------------------------- Aufgabe bearbeiten
function openTaskEditor(task, preset = {}) {
  const isNew = !task;
  const d = isNew ? newTask(preset) : clone(task);
  const origDate = d.date;

  const sync = () => {
    d.title = field('title').value.trim();
    d.date = field('date').value || null;
    d.time = field('time').value || '';
    d.deadline = field('deadline').value || '';
    d.notes = field('notes').value;
    d.priority = field('prio').checked ? 'high' : 'normal';
    sheet.sh.querySelectorAll('[data-sub]').forEach(inp => { const s = d.subtasks.find(x => x.id === inp.dataset.sub); if (s) s.title = inp.value; });
  };
  const dateChips = [['Heute', today()], ['Morgen', addDays(today(), 1)], ['Übermorgen', addDays(today(), 2)], ['Ohne Datum', '']];

  const html = () => `
    <div class="sheet-h"><button class="btn-text" data-a="cancel">Abbrechen</button><h3>${isNew ? 'Neue Aufgabe' : 'Aufgabe'}</h3><button class="btn-text bold" data-a="save">Fertig</button></div>
    <input class="big" name="title" placeholder="Was ist zu tun?" value="${esc(d.title)}" autocomplete="off" enterkeyhint="done" data-enter="save">
    <h2 class="sec">Wann</h2>
    <div class="chips" style="margin-bottom:10px">${dateChips.map(([l, v]) => `<button class="chip ${(d.date || '') === v ? 'on' : ''}" data-a="setdate" data-v="${v}">${l}</button>`).join('')}</div>
    <div class="group">
      <div class="row"><span>Datum</span><div class="inline"><input type="date" name="date" value="${d.date || ''}" data-c="date"></div></div>
      <div class="row"><span>Uhrzeit</span><div class="inline"><input type="time" name="time" value="${d.time || ''}">${d.time ? '<button class="clear" data-a="clear" data-v="time">✕</button>' : ''}</div></div>
      <div class="row"><span>Frist (spätestens bis)</span><div class="inline"><input type="date" name="deadline" value="${d.deadline || ''}">${d.deadline ? '<button class="clear" data-a="clear" data-v="deadline">✕</button>' : ''}</div></div>
      <div class="row"><span>Wichtig</span>${sw('prio', d.priority === 'high')}</div>
    </div>
    ${!d.date ? '<p class="foot">Ohne Datum erscheint die Aufgabe unter „Fristen“, bis du sie erledigst.</p>' : ''}
    <h2 class="sec">Kategorie</h2>${catChips(d.categoryId)}
    <h2 class="sec">Unteraufgaben</h2>
    <div class="group">
      ${d.subtasks.map(s => `<div class="row"><button class="check sm ${s.done ? 'on' : ''}" data-a="subtoggle" data-id="${s.id}" aria-label="Erledigt"></button>
        <input class="plain" data-sub="${s.id}" value="${esc(s.title)}"><button class="x" data-a="subdel" data-id="${s.id}" aria-label="Entfernen">✕</button></div>`).join('')}
      <div class="row"><input class="plain" name="newsub" placeholder="Unteraufgabe hinzufügen" enterkeyhint="done" data-enter="subadd"><button class="btn-text" data-a="subadd">Hinzufügen</button></div>
    </div>
    <h2 class="sec">Notizen</h2>
    <textarea class="big" name="notes" rows="3" placeholder="Notizen …">${esc(d.notes || '')}</textarea>
    ${isNew ? '<button class="btn" data-a="save">Aufgabe hinzufügen</button>' : `
      <button class="btn secondary" data-a="ics">📅 In Kalender eintragen (mit Erinnerung)</button>
      ${!d.done && d.date ? '<button class="btn secondary" data-a="tomorrow">Auf morgen verschieben</button>' : ''}
      <button class="btn danger" data-a="delete">Aufgabe löschen</button>`}
  `;

  openSheet(html, (a, el) => {
    switch (a) {
      case 'cancel': closeSheet(); break;
      case 'setdate': sync(); d.date = el.dataset.v || null; rerenderSheet(); break;
      case 'change:date': sync(); rerenderSheet(); break;
      case 'clear': sync(); d[el.dataset.v] = ''; rerenderSheet(); break;
      case 'cat': sync(); d.categoryId = el.dataset.v || null; rerenderSheet(); break;
      case 'subtoggle': { sync(); const s = d.subtasks.find(x => x.id === el.dataset.id); if (s) s.done = !s.done; rerenderSheet(); break; }
      case 'subdel': sync(); d.subtasks = d.subtasks.filter(x => x.id !== el.dataset.id); rerenderSheet(); break;
      case 'subadd': {
        sync();
        const v = field('newsub').value.trim();
        if (!v) { field('newsub').focus(); break; }
        d.subtasks.push({ id: uid(), title: v, done: false });
        rerenderSheet(); field('newsub').focus(); break;
      }
      case 'save': {
        sync();
        if (!d.title) { shake(field('title')); field('title').focus(); return; }
        if (!d.date && !d.deadline) d.date = today();
        if (d.date !== origDate) d.carried = 0;
        d.subtasks = d.subtasks.filter(s => s.title.trim());
        if (isNew) S.tasks.push(d);
        else { const i = S.tasks.findIndex(x => x.id === d.id); if (i >= 0) S.tasks[i] = d; }
        closeSheet(); commit();
        if (isNew) toast(d.date ? `Hinzugefügt für ${fmtDay(d.date)}` : 'Hinzugefügt unter Fristen');
        break;
      }
      case 'tomorrow': {
        sync(); if (!d.title) return;
        d.date = addDays(today(), 1); d.carried = 0;
        const i = S.tasks.findIndex(x => x.id === d.id); if (i >= 0) S.tasks[i] = d;
        closeSheet(); commit(); toast('Auf morgen verschoben'); break;
      }
      case 'ics': {
        sync();
        const date = d.date || d.deadline;
        if (!date) { toast('Bitte zuerst ein Datum wählen'); return; }
        downloadICS(`${slug(d.title)}.ics`, icsWrap([vevent({ uid: d.id, title: d.title, date, time: d.time, notes: d.notes })]));
        break;
      }
      case 'delete':
        snapshot();
        S.tasks = S.tasks.filter(x => x.id !== d.id);
        closeSheet(); commit(); toast('Aufgabe gelöscht', true); break;
    }
  });
  if (isNew && !preset.title) field('title').focus();
}

// ---------------------------------------------------------------- Routine bearbeiten
function openRoutineEditor(routine, preset = {}) {
  const isNew = !routine;
  const d = isNew ? newRoutine(preset) : clone(routine);

  const sync = () => {
    d.title = field('title').value.trim();
    d.time = field('time').value || '';
    d.start = field('start').value || d.start;
    d.priority = field('prio').checked ? 'high' : 'normal';
    const ev = parseInt(field('every').value, 10);
    d.rule.every = Math.min(99, Math.max(1, isNaN(ev) ? 1 : ev));
    if (field('mday')) { const md = parseInt(field('mday').value, 10); d.rule.day = Math.min(31, Math.max(1, isNaN(md) ? 1 : md)); }
  };
  const store = () => {
    const i = S.routines.findIndex(x => x.id === d.id);
    if (i >= 0) S.routines[i] = clone(d); else S.routines.push(clone(d));
    commit();
  };

  const html = () => {
    const R = d.rule, unit = R.type === 'daily' ? ['Tag', 'Tage'] : R.type === 'weekly' ? ['Woche', 'Wochen'] : ['Monat', 'Monate'];
    const p = pauseInfo(d), t = today();
    const s = isNew ? 0 : streak(d), total = Object.keys(d.done || {}).length, nx = nextOcc(d);
    return `
    <div class="sheet-h"><button class="btn-text" data-a="cancel">Abbrechen</button><h3>${isNew ? 'Neue Routine' : 'Routine'}</h3><button class="btn-text bold" data-a="save">Fertig</button></div>
    <input class="big" name="title" placeholder="z. B. Müll rausbringen" value="${esc(d.title)}" autocomplete="off" enterkeyhint="done" data-enter="save">
    <h2 class="sec">Rhythmus</h2>
    <div class="seg">${[['daily', 'Täglich'], ['weekly', 'Wöchentlich'], ['monthly', 'Monatlich']].map(([v, l]) => `<button class="${R.type === v ? 'on' : ''}" data-a="rtype" data-v="${v}">${l}</button>`).join('')}</div>
    <div class="group">
      <div class="row"><span>Wiederholen</span><div class="inline">alle <input type="number" name="every" min="1" max="99" inputmode="numeric" value="${R.every || 1}" data-c="every"> ${(R.every || 1) === 1 ? unit[0] : unit[1]}</div></div>
      ${R.type === 'weekly' ? `<div class="chips wd">${WD_SHORT.map((w, i) => `<button class="chip ${R.days.includes(i + 1) ? 'on' : ''}" data-a="wd" data-v="${i + 1}">${w}</button>`).join('')}</div>` : ''}
      ${R.type === 'monthly' ? `<div class="row"><span>Am Tag</span><div class="inline"><input type="number" name="mday" min="1" max="31" inputmode="numeric" value="${R.day || 1}">. des Monats</div></div>` : ''}
      <div class="row"><span>Beginnt am</span><input type="date" name="start" value="${d.start}"></div>
      <div class="row"><span>Uhrzeit</span><div class="inline"><input type="time" name="time" value="${d.time || ''}">${d.time ? '<button class="clear" data-a="clear-time">✕</button>' : ''}</div></div>
      <div class="row"><span>Wichtig</span>${sw('prio', d.priority === 'high')}</div>
    </div>
    <p class="foot">${esc(describeRule(d))}${nx ? ' · nächstes Mal: ' + fmtDay(nx, true) : ''}</p>
    <h2 class="sec">Kategorie</h2>${catChips(d.categoryId)}
    ${isNew ? '<button class="btn" data-a="save">Routine anlegen</button>' : `
      <h2 class="sec">Statistik</h2>
      <div class="stat-grid"><div class="stat"><b>🔥 ${s}</b><span>Aktuelle Serie</span></div>
        <div class="stat"><b>${total}</b><span>Mal erledigt</span></div>
        <div class="stat"><b>${nx ? (nx === t ? 'Heute' : fmtDay(nx).replace(/,.*/, '')) : '–'}</b><span>Nächstes Mal</span></div></div>
      <h2 class="sec">Pause</h2>
      <div class="group">
        ${p ? `<div class="row"><span>⏸ Pausiert${p.to ? ' bis ' + fmtDay(p.to, true) : ''}</span><button class="btn-text bold" data-a="resume">Fortsetzen</button></div>`
          : `<div class="row"><span>Pausieren bis</span><input type="date" name="pauseUntil" min="${t}"></div>
             <div class="row"><button class="btn-text" data-a="pause">⏸ Pausieren (z. B. Urlaub)</button></div>`}
        ${occurs(d, t) && !p ? `<div class="row"><button class="btn-text" data-a="skip">${d.skipped && d.skipped[t] ? '↩︎ Heute doch machen' : '⏭ Heute aussetzen'}</button></div>` : ''}
      </div>
      <p class="foot">Pausen und ausgesetzte Tage unterbrechen deine Serie nicht.</p>
      <button class="btn secondary" data-a="ics">📅 In Kalender eintragen (mit Erinnerung)</button>
      <button class="btn danger" data-a="delete">Routine löschen</button>`}`;
  };

  openSheet(html, (a, el) => {
    switch (a) {
      case 'cancel': closeSheet(); break;
      case 'rtype': {
        sync(); d.rule.type = el.dataset.v;
        if (d.rule.type === 'weekly' && !(d.rule.days || []).length) d.rule.days = [isoWd(today())];
        if (d.rule.type === 'monthly' && !d.rule.day) d.rule.day = parseKey(today()).getDate();
        rerenderSheet(); break;
      }
      case 'change:every': sync(); rerenderSheet(); break;
      case 'wd': {
        sync(); const v = +el.dataset.v;
        d.rule.days = d.rule.days.includes(v) ? d.rule.days.filter(x => x !== v) : [...d.rule.days, v].sort((x, y) => x - y);
        rerenderSheet(); break;
      }
      case 'clear-time': sync(); d.time = ''; rerenderSheet(); break;
      case 'cat': sync(); d.categoryId = el.dataset.v || null; rerenderSheet(); break;
      case 'save': {
        sync();
        if (!d.title) { shake(field('title')); field('title').focus(); return; }
        if (d.rule.type === 'weekly' && !d.rule.days.length) { toast('Bitte mindestens einen Wochentag wählen'); return; }
        closeSheet(); store();
        if (isNew) toast('Routine angelegt: ' + describeRule(d));
        break;
      }
      case 'pause': {
        sync(); if (!d.title) return;
        const until = field('pauseUntil').value || null;
        if (until && until < today()) { toast('Datum liegt in der Vergangenheit'); return; }
        setPause(d, until); store(); rerenderSheet(); toast(until ? `Pausiert bis ${fmtDay(until)}` : 'Routine pausiert'); break;
      }
      case 'resume': sync(); resume(d); store(); rerenderSheet(); toast('Routine läuft wieder'); break;
      case 'skip': {
        sync(); const t = today(); d.skipped = d.skipped || {};
        if (d.skipped[t]) delete d.skipped[t]; else { d.skipped[t] = true; delete d.done[t]; }
        store(); rerenderSheet(); break;
      }
      case 'ics': {
        sync();
        const start = nextOcc(d) || d.start;
        downloadICS(`${slug(d.title)}.ics`, icsWrap([vevent({ uid: d.id, title: d.title, date: start, time: d.time, rrule: rruleOf(d) })]));
        break;
      }
      case 'delete':
        if (!confirm(`Routine „${d.title}“ wirklich löschen? Die Serie geht dabei verloren.`)) return;
        snapshot();
        S.routines = S.routines.filter(x => x.id !== d.id);
        closeSheet(); commit(); toast('Routine gelöscht', true); break;
    }
  });
  if (isNew && !preset.title) field('title').focus();
}

// ---------------------------------------------------------------- Schnelleingabe (deutsche Sprache)
const NUMW = { ein: 1, eine: 1, einen: 1, einer: 1, einem: 1, zwei: 2, drei: 3, vier: 4, 'fünf': 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10 };
const numOf = w => NUMW[String(w).toLowerCase()] || parseInt(w, 10) || 1;
const WDL = 'montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag';
const WDS = 'mo|di|mi|do|fr|sa|so';
const NUMRE = '\\d+|eine[rmn]?|ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn';
const DATE_CORE = `heute|übermorgen|morgen|(?:nächste|kommende) woche|(?:das )?wochenende|ende der woche|in (?:${NUMRE}) (?:tagen|tag|wochen|woche|monaten|monat)|\\d{1,2}\\.\\d{1,2}\\.?(?:\\d{4})?|(?:nächsten |kommenden |diesen )?(?:${WDL})`;

function wdFromWord(w) {
  w = w.toLowerCase().trim();
  if (w.length > 3 && w.endsWith('s')) w = w.slice(0, -1);
  const longs = WDL.split('|'), shorts = WDS.split('|');
  let i = longs.indexOf(w); if (i < 0) i = shorts.indexOf(w);
  return i < 0 ? 0 : i + 1;
}
const wdList = str => [...new Set(str.split(/\s*(?:,|\bund\b|&|\+)\s*/i).map(wdFromWord).filter(Boolean))].sort((a, b) => a - b);

function parseDateExpr(x) {
  x = x.toLowerCase().trim().replace(/^(?:am|das|zum|zur)\s+/, '');
  const t = today();
  if (x === 'heute') return t;
  if (x === 'morgen') return addDays(t, 1);
  if (x === 'übermorgen') return addDays(t, 2);
  if (/^(nächste|kommende) woche$/.test(x)) return addDays(mondayOf(t), 7);
  if (x === 'wochenende') { const wd = isoWd(t); return wd >= 6 ? t : addDays(t, 6 - wd); }
  if (x === 'ende der woche') { const wd = isoWd(t); return wd <= 5 ? addDays(t, 5 - wd) : addDays(t, 7 - wd); }
  let m = x.match(/^in (\S+) (tag|tagen|woche|wochen|monat|monaten)$/);
  if (m) {
    const n = numOf(m[1]);
    if (m[2].startsWith('tag')) return addDays(t, n);
    if (m[2].startsWith('woche')) return addDays(t, 7 * n);
    const d = parseKey(t); d.setMonth(d.getMonth() + n); return key(d);
  }
  m = x.match(/^(\d{1,2})\.(\d{1,2})\.?(\d{4})?$/);
  if (m) {
    const y = m[3] ? +m[3] : new Date().getFullYear();
    let d = new Date(y, +m[2] - 1, +m[1]);
    if (d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[1]) return null;
    if (!m[3] && key(d) < t) d = new Date(y + 1, +m[2] - 1, +m[1]);
    return key(d);
  }
  m = x.match(/^(?:(?:nächsten|kommenden|diesen) )?(\S+)$/);
  if (m) {
    const wd = wdFromWord(m[1]);
    if (wd) { let diff = (wd - isoWd(t) + 7) % 7; if (diff === 0) diff = 7; return addDays(t, diff); }
  }
  return null;
}

function parseQuick(input) {
  let s = ' ' + input + ' ';
  const res = { title: '', date: null, time: '', deadline: '', priority: 'normal', catName: null, routine: null };
  const R = src => new RegExp('(?:^|\\s)(?:' + src + ')(?=[\\s,.!?;]|$)', 'i');
  const take = (re, fn) => {
    const m = s.match(re);
    if (!m) return false;
    if (fn(m) === false) return false;
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    return true;
  };
  const WDANY = `${WDL}|${WDS}`;
  const LIST = (w) => `(?:${w})(?:\\s*(?:,|und|&|\\+)\\s*(?:${w}))*`;

  // Kategorie & Priorität zuerst (stören sonst andere Muster)
  take(/(?:^|\s)#([\wäöüÄÖÜß-]+)/i, m => { res.catName = m[1]; });
  if (take(R('!{1,3}|wichtig|dringend'), () => {})) res.priority = 'high';
  if (/\S!+(?=\s|$)/.test(s)) { res.priority = 'high'; s = s.replace(/(\S)!+(?=\s|$)/g, '$1'); }

  // Routinen
  take(R('jeden tag|täglich|jeden morgen|jeden abend|tagtäglich'), () => { res.routine = { type: 'daily', every: 1 }; })
  || take(R('werktags|jeden werktag|unter der woche'), () => { res.routine = { type: 'weekly', every: 1, days: [1, 2, 3, 4, 5] }; })
  || take(R('jedes wochenende|wochenends'), () => { res.routine = { type: 'weekly', every: 1, days: [6, 7] }; })
  || take(R(`alle (${NUMRE}) (tage|wochen|monate)`), m => {
      const n = numOf(m[1]), u = m[2].toLowerCase();
      res.routine = u === 'tage' ? { type: 'daily', every: n } : u === 'wochen' ? { type: 'weekly', every: n, days: [] } : { type: 'monthly', every: n, day: 0 };
    })
  || take(R('jede zweite woche|zweiwöchentlich'), () => { res.routine = { type: 'weekly', every: 2, days: [] }; })
  || take(R('jeden (\\d{1,2})\\.(?: (?:des monats|im monat))?'), m => { const d = +m[1]; if (d < 1 || d > 31) return false; res.routine = { type: 'monthly', every: 1, day: d }; })
  || take(R('jeden monat|monatlich|einmal im monat'), () => { res.routine = { type: 'monthly', every: 1, day: 0 }; })
  || take(R(`jede[nr]? (${LIST(WDANY)})`), m => { res.routine = { type: 'weekly', every: 1, days: wdList(m[1]) }; })
  || take(R(`(${LIST(`(?:${WDL})s`)})`), m => { res.routine = { type: 'weekly', every: 1, days: wdList(m[1]) }; })
  || take(R('jede woche|wöchentlich|einmal (?:die|pro|in der) woche'), () => { res.routine = { type: 'weekly', every: 1, days: [] }; });
  if (res.routine && res.routine.type === 'weekly' && !res.routine.days.length) {
    take(R(`(?:am |immer )?(${LIST(`(?:${WDL})s?`)})`), m => { res.routine.days = wdList(m[1]); });
  }

  // Kurzer Wochentag am Anfang, gefolgt von einer Zahl: „Fr 9:30 Meeting“ (nicht „So geht das …“)
  if (!res.routine) take(/^\s(mo|di|mi|do|fr|sa|so)\.?(?=\s+\d)/i, m => { res.date = parseDateExpr(m[1]); });

  // Uhrzeit
  const setT = (h, m) => { h = +h; m = +(m || 0); if (h > 23 || m > 59) return false; res.time = pad(h) + ':' + pad(m); };
  take(R('(?:um|ab|gegen) (\\d{1,2})(?:[:.](\\d{2}))?(?: ?uhr)?'), m => setT(m[1], m[2]))
  || take(R('(\\d{1,2}):(\\d{2})(?: ?uhr)?'), m => setT(m[1], m[2]))
  || take(R('(\\d{1,2})(?:[.:](\\d{2}))? ?uhr'), m => setT(m[1], m[2]));

  // Frist
  take(R(`(?:bis|spätestens|fällig)(?: zum| zur| am| bis)? (${DATE_CORE}|${WDS})`), m => { const k = parseDateExpr(m[1]); if (!k) return false; res.deadline = k; });

  // Datum
  take(R(`(?:am |ab )?(${DATE_CORE})`), m => { const k = parseDateExpr(m[1]); if (!k) return false; res.date = k; })
  || take(R(`(?:am|ab) (${WDS})`), m => { const k = parseDateExpr(m[1]); if (!k) return false; res.date = k; });

  // Routine vervollständigen
  if (res.routine) {
    const r = res.routine;
    if (r.type === 'weekly' && !r.days.length) r.days = [isoWd(res.date || today())];
    if (r.type === 'monthly' && !r.day) r.day = parseKey(res.date || today()).getDate();
  }

  // Titel aufräumen
  let title = s.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i++) {
    title = title.replace(/^(?:am|um|ab|bis|und|immer|,|-|–)\s+/i, '').replace(/\s+(?:am|um|ab|bis|und|immer|,|-|–)$/i, '').replace(/[\s,;:–-]+$/, '').trim();
  }
  res.title = cap(title);
  return res;
}

function resolveCat(name) {
  if (!name) return null;
  const n = name.toLowerCase();
  let c = S.categories.find(x => x.name.toLowerCase() === n) || S.categories.find(x => x.name.toLowerCase().startsWith(n));
  if (!c) {
    c = { id: uid(), name: cap(name), color: PALETTE[S.categories.length % PALETTE.length] };
    S.categories.push(c);
  }
  return c.id;
}

function previewChips(p, dayKey) {
  if (!p.title) return '';
  const chips = [];
  if (p.routine) {
    chips.push(`<span class="pchip rt">↻ Routine: ${esc(describeRule({ rule: p.routine }))}</span>`);
    if (p.date) chips.push(`<span class="pchip">ab ${fmtDay(p.date)}</span>`);
  } else {
    const date = p.date || (p.deadline ? null : dayKey || today());
    chips.push(`<span class="pchip">📅 ${date ? fmtDay(date) : 'Ohne Datum'}</span>`);
  }
  if (p.time) chips.push(`<span class="pchip">🕒 ${p.time}</span>`);
  if (p.deadline && !p.routine) chips.push(`<span class="pchip">⏳ bis ${fmtDay(p.deadline)}</span>`);
  if (p.priority === 'high') chips.push('<span class="pchip" style="color:var(--danger)">! Wichtig</span>');
  if (p.catName) chips.push(`<span class="pchip"># ${esc(p.catName)}</span>`);
  chips.push(`<span class="pchip" style="background:var(--fill);color:var(--text)">„${esc(p.title)}“</span>`);
  return chips.join('');
}

function openQuickAdd(dayKey) {
  let text = '';
  const examples = ['Morgen 15 Uhr Zahnarzt', 'Steuererklärung bis 31.5. !', 'Fr 9:30 Meeting #Arbeit', 'Jeden Montag Müll rausbringen', 'Alle 2 Wochen Bettwäsche wechseln', 'Jeden 1. Miete prüfen'];
  const html = () => `
    <div class="sheet-h"><button class="btn-text" data-a="cancel">Abbrechen</button><h3>${dayKey ? 'Neu · ' + fmtDay(dayKey) : 'Neu'}</h3><button class="btn-text bold" data-a="add">Hinzufügen</button></div>
    <input class="big" name="q" placeholder="z. B. Morgen 15 Uhr Zahnarzt" value="${esc(text)}" autocomplete="off" autocapitalize="sentences" enterkeyhint="done" data-i="q" data-enter="add">
    <div class="qprev" id="qprev">${previewChips(parseQuick(text), dayKey)}</div>
    <div class="hint">Einfach lostippen – Datum, Uhrzeit, Fristen und Wiederholungen werden erkannt. Beispiele:<br>
      ${examples.map(e => `<code data-a="ex">${e}</code>`).join(' ')}</div>
    <div class="two"><button class="btn secondary" data-a="more-task">Aufgabe mit Details</button><button class="btn secondary" data-a="more-routine">Routine mit Details</button></div>`;

  openSheet(html, (a, el) => {
    switch (a) {
      case 'cancel': closeSheet(); break;
      case 'input:q': text = el.value; $('#qprev').innerHTML = previewChips(parseQuick(text), dayKey); break;
      case 'ex': text = el.textContent; field('q').value = text; $('#qprev').innerHTML = previewChips(parseQuick(text), dayKey); break;
      case 'add': {
        text = field('q').value;
        const p = parseQuick(text);
        if (!p.title) { shake(field('q')); field('q').focus(); return; }
        const catId = resolveCat(p.catName);
        if (p.routine) {
          const r = newRoutine({ title: p.title, rule: p.routine, start: p.date || today(), time: p.time, priority: p.priority, categoryId: catId });
          S.routines.push(r);
          toast('Routine angelegt: ' + describeRule(r));
        } else {
          const date = p.date || (p.deadline ? null : (dayKey || today()));
          S.tasks.push(newTask({ title: p.title, date, time: p.time, deadline: p.deadline, priority: p.priority, categoryId: catId }));
          toast(date ? `Hinzugefügt für ${fmtDay(date)}` : 'Hinzugefügt unter Fristen');
        }
        closeSheet(); commit(); break;
      }
      case 'more-task': {
        const p = parseQuick(field('q').value);
        const catId = resolveCat(p.catName);
        closeSheet(true);
        openTaskEditor(null, { title: p.title, date: p.date || (p.deadline ? null : (dayKey || today())), time: p.time, deadline: p.deadline, priority: p.priority, categoryId: catId });
        break;
      }
      case 'more-routine': {
        const p = parseQuick(field('q').value);
        const catId = resolveCat(p.catName);
        closeSheet(true);
        const preset = { title: p.title, time: p.time, priority: p.priority, categoryId: catId, start: p.date || today() };
        if (p.routine) preset.rule = p.routine;
        openRoutineEditor(null, preset);
        break;
      }
    }
  });
  field('q').focus();
}

// ---------------------------------------------------------------- Abendrückblick
function openReview() {
  const k = today();
  S.meta.lastReview = k; save();
  const html = () => {
    const items = itemsFor(k);
    const done = items.filter(i => i.done).length;
    const openT = S.tasks.filter(t => t.date === k && !t.done);
    const openR = S.routines.filter(r => activeOn(r, k) && !r.done[k]);
    const msg = !items.length ? 'Heute war nichts geplant.'
      : done === items.length ? 'Du hast alles geschafft – stark! 🎉'
      : done / items.length >= .7 ? 'Richtig guter Tag! 💪' : 'Jeder Schritt zählt. 🙂';
    return `
    <div class="sheet-h"><span></span><h3>Abendrückblick</h3><button class="btn-text bold" data-a="close">Fertig</button></div>
    <div style="display:flex;align-items:center;gap:14px;margin:4px 4px 8px">${ring(done, items.length)}<p class="lead" style="margin:0"><b>${done} von ${items.length}</b> erledigt.<br>${msg}</p></div>
    ${openT.length ? `<h2 class="sec">Offene Aufgaben</h2><div class="group">${openT.map(t => `<div class="rv"><div class="rv-t">${t.priority === 'high' ? '<span class="flag">!</span>' : ''}${esc(t.title)}</div>
      <div class="rv-a"><button class="chip" data-a="rv-done" data-id="${t.id}">✓ Doch erledigt</button>
      <button class="chip" data-a="rv-tom" data-id="${t.id}">→ Morgen</button>
      <button class="chip" data-a="rv-week" data-id="${t.id}">→ Nächste Woche</button>
      <button class="chip danger" data-a="rv-del" data-id="${t.id}">Löschen</button></div></div>`).join('')}</div>
      <p class="foot">Was du nicht entscheidest, wird morgen automatisch übernommen.</p>` : ''}
    ${openR.length ? `<h2 class="sec">Offene Routinen</h2><div class="group">${openR.map(r => `<div class="rv"><div class="rv-t">${esc(r.title)}</div>
      <div class="rv-a"><button class="chip" data-a="rv-rdone" data-id="${r.id}">✓ Doch erledigt</button>
      <button class="chip" data-a="rv-rskip" data-id="${r.id}">⏭ Aussetzen (Serie bleibt)</button></div></div>`).join('')}</div>` : ''}
    ${!openT.length && !openR.length ? '<div class="empty"><div class="big-emoji">🌙</div><b>Nichts mehr offen</b>Gute Nacht!</div>' : ''}
    <h2 class="sec">Morgen</h2>
    <div class="list">${itemsFor(addDays(k, 1)).map(i => itemRow(i, addDays(k, 1))).join('') || '<div class="item"><div class="body muted">Noch nichts geplant.</div></div>'}</div>`;
  };
  openSheet(html, (a, el) => {
    const t = S.tasks.find(x => x.id === el.dataset.id);
    const r = S.routines.find(x => x.id === el.dataset.id);
    switch (a) {
      case 'close': closeSheet(); render(); return;
      case 'rv-done': if (t) { t.done = true; t.doneAt = Date.now(); S.meta.doneCount++; } break;
      case 'rv-tom': if (t) { t.date = addDays(k, 1); t.carried = 0; } break;
      case 'rv-week': if (t) { t.date = addDays(mondayOf(k), 7); t.carried = 0; } break;
      case 'rv-del': if (t) S.tasks = S.tasks.filter(x => x !== t); break;
      case 'rv-rdone': if (r) r.done[k] = true; break;
      case 'rv-rskip': if (r) { r.skipped = r.skipped || {}; r.skipped[k] = true; } break;
      default: return;
    }
    save(); rerenderSheet(); render();
  });
}

// ---------------------------------------------------------------- Kalender (.ics)
const slug = s => (s || 'termin').toLowerCase().replace(/[äöüß]/g, c => ({ 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss' }[c])).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'termin';
const icsEsc = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function vevent({ uid: id, title, date, time, rrule, notes }) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const L = ['BEGIN:VEVENT', `UID:${id}@tagesplan`, `DTSTAMP:${stamp}`];
  const ymd = k => k.replace(/-/g, '');
  if (time) {
    const [h, m] = time.split(':').map(Number);
    const s = parseKey(date); s.setHours(h, m);
    const e = new Date(s.getTime() + 30 * 60000);
    const fmt = d => `${ymd(key(d))}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
    L.push(`DTSTART:${fmt(s)}`, `DTEND:${fmt(e)}`);
  } else {
    L.push(`DTSTART;VALUE=DATE:${ymd(date)}`, `DTEND;VALUE=DATE:${ymd(addDays(date, 1))}`);
  }
  if (rrule) L.push('RRULE:' + rrule);
  L.push('SUMMARY:' + icsEsc(title));
  if (notes) L.push('DESCRIPTION:' + icsEsc(notes));
  L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEsc(title),
    time ? (S.settings.reminderMin ? `TRIGGER:-PT${S.settings.reminderMin}M` : 'TRIGGER:PT0M') : 'TRIGGER:PT9H',
    'END:VALARM', 'END:VEVENT');
  return L;
}
const icsWrap = events => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Tagesplan//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
function rruleOf(r) {
  const R = r.rule, n = R.every || 1;
  if (R.type === 'daily') return `FREQ=DAILY;INTERVAL=${n}`;
  if (R.type === 'weekly') return `FREQ=WEEKLY;INTERVAL=${n};WKST=MO;BYDAY=${R.days.map(d => ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'][d - 1]).join(',')}`;
  return `FREQ=MONTHLY;INTERVAL=${n};BYMONTHDAY=${R.day}`;
}
function downloadICS(name, content) {
  // Safari öffnet .ics-Dateien direkt mit „Zum Kalender hinzufügen“.
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast('Kalender-Eintrag geöffnet');
}

// ---------------------------------------------------------------- Backup
async function exportBackup() {
  const k = today();
  const json = JSON.stringify({ app: 'tagesplan', version: 1, exported: new Date().toISOString(), data: S }, null, 1);
  const name = `tagesplan-backup-${k}.json`;
  const file = new File([json], name, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Tagesplan Backup' });
    } else {
      const url = URL.createObjectURL(file);
      const a = document.createElement('a'); a.href = url; a.download = name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
    S.meta.lastBackup = k; commit(); toast('Backup erstellt ✓');
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('Backup fehlgeschlagen');
  }
}
function importBackup() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'application/json,.json';
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      const data = obj && obj.data ? obj.data : obj;
      if (!data || !Array.isArray(data.tasks) || !Array.isArray(data.routines)) throw new Error('format');
      if (!confirm(`Backup vom ${obj.exported ? new Date(obj.exported).toLocaleDateString('de-DE') : 'unbekannten Datum'} wiederherstellen?\n\n${data.tasks.length} Aufgaben, ${data.routines.length} Routinen.\nDeine aktuellen Daten werden ersetzt.`)) return;
      snapshot();
      S = migrate(data);
      dayCheck(); commit(); toast('Backup wiederhergestellt', true);
    } catch (e) {
      toast('Das ist keine gültige Backup-Datei');
    }
  };
  inp.click();
}

// ---------------------------------------------------------------- Mitteilungen
function notify(title, body) {
  const opts = { body, icon: 'icon-192.png', badge: 'icon-192.png', tag: title };
  if (navigator.serviceWorker && navigator.serviceWorker.controller) {
    navigator.serviceWorker.ready.then(reg => reg.showNotification(title, opts)).catch(() => {});
  } else {
    try { new Notification(title, opts); } catch (e) { /* nicht unterstützt */ }
  }
}
function checkReminders() {
  if (!S.settings.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  const k = today(), now = nowMinutes();
  let changed = false;
  for (const i of itemsFor(k)) {
    if (i.done || !i.time) continue;
    const at = toMin(i.time) - (S.settings.reminderMin || 0);
    const tag = i.id + '@' + k;
    if (now >= at && now <= toMin(i.time) + 5 && !S.meta.notified[tag]) {
      S.meta.notified[tag] = 1; changed = true;
      notify(i.title, `${i.time} Uhr${S.settings.reminderMin && now < toMin(i.time) ? ` · in ${toMin(i.time) - now} Min.` : ''}`);
    }
  }
  if (changed) save();
}
async function setNotify(on) {
  if (!on) { S.settings.notify = false; commit(); return; }
  if (!('Notification' in window)) {
    toast('Erst zum Home-Bildschirm hinzufügen, dann gehen Mitteilungen');
    S.settings.notify = false; commit(); return;
  }
  const p = await Notification.requestPermission();
  S.settings.notify = p === 'granted';
  commit();
  toast(p === 'granted' ? 'Mitteilungen aktiviert' : 'Mitteilungen wurden nicht erlaubt');
}

// ---------------------------------------------------------------- Abhaken
function toggleItem(el) {
  const kind = el.dataset.kind, id = el.dataset.id, date = el.dataset.date || today();
  let nowDone;
  if (kind === 'task') {
    const t = S.tasks.find(x => x.id === id); if (!t) return;
    t.done = !t.done; t.doneAt = t.done ? Date.now() : null; nowDone = t.done;
    if (t.done) S.meta.doneCount++;
  } else {
    const r = S.routines.find(x => x.id === id); if (!r) return;
    if (r.done[date]) delete r.done[date]; else r.done[date] = true;
    nowDone = !!r.done[date];
    if (nowDone && r.skipped) delete r.skipped[date];
  }
  el.classList.toggle('done', nowDone);
  save();
  setTimeout(() => {
    render();
    if (nowDone && ui.tab === 'today') {
      const items = itemsFor(today());
      if (items.length && items.every(i => i.done)) toast('Alles erledigt für heute! 🎉');
      else if (kind === 'routine') { const r = S.routines.find(x => x.id === id); const s = r ? streak(r) : 0; if (s >= 3) toast(`🔥 Serie: ${s}× in Folge!`); }
    }
  }, 280);
}
function openItem(el) {
  if (el.dataset.kind === 'task') { const t = S.tasks.find(x => x.id === el.dataset.id); if (t) openTaskEditor(t); }
  else { const r = S.routines.find(x => x.id === el.dataset.id); if (r) openRoutineEditor(r); }
}

// ---------------------------------------------------------------- Toast
let toastTimer;
function toast(msg, withUndo) {
  const el = $('#toast');
  el.innerHTML = esc(msg) + (withUndo ? '<button id="undo">Rückgängig</button>' : '');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), withUndo ? 5000 : 2400);
  if (withUndo) $('#undo').onclick = () => {
    if (undoSnap) { S = JSON.parse(undoSnap); undoSnap = null; commit(); }
    el.classList.remove('show');
  };
}

// ---------------------------------------------------------------- Drag & Drop (Woche)
let drag = null;
function setupDrag() {
  const view = $('#view');
  view.addEventListener('pointerdown', e => {
    if (ui.tab !== 'calendar' || ui.calMode !== 'week' || e.button > 0) return;
    const it = e.target.closest('.item[data-kind="task"]');
    if (!it || e.target.closest('.check')) return;
    drag = { it, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, id: it.dataset.id, active: false };
    drag.timer = setTimeout(() => startDrag(), e.pointerType === 'mouse' ? 180 : 400);
  });
  window.addEventListener('pointermove', e => {
    if (!drag) return;
    drag.x = e.clientX; drag.y = e.clientY;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 8) { clearTimeout(drag.timer); drag = null; }
      return;
    }
    moveDrag();
  });
  window.addEventListener('pointerup', () => endDrag(false));
  window.addEventListener('pointercancel', () => endDrag(true));
  document.addEventListener('touchmove', e => { if (drag && drag.active) e.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', e => { if (drag) e.preventDefault(); });
}
function startDrag() {
  if (!drag) return;
  const r = drag.it.getBoundingClientRect();
  const g = drag.it.cloneNode(true);
  g.classList.add('drag-ghost');
  g.style.width = r.width + 'px';
  drag.offX = drag.sx - r.left; drag.offY = drag.sy - r.top;
  document.body.append(g);
  drag.ghost = g; drag.active = true;
  drag.it.classList.add('dragging');
  if (navigator.vibrate) navigator.vibrate(12);
  moveDrag();
  const loop = () => {
    if (!drag || !drag.active) return;
    const edge = 90, bottomEdge = innerHeight - 150;
    if (drag.y < edge) scrollBy(0, -Math.ceil((edge - drag.y) / 6));
    else if (drag.y > bottomEdge) scrollBy(0, Math.ceil((drag.y - bottomEdge) / 6));
    moveDrag();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
function dayAt(x, y) { const el = document.elementFromPoint(x, y); return el && el.closest('.day'); }
function moveDrag() {
  drag.ghost.style.transform = `translate(${drag.x - drag.offX}px, ${drag.y - drag.offY}px) scale(1.03)`;
  const day = dayAt(drag.x, drag.y);
  document.querySelectorAll('.day.drop-over').forEach(d => { if (d !== day) d.classList.remove('drop-over'); });
  if (day) day.classList.add('drop-over');
}
function endDrag(cancelled) {
  if (!drag) return;
  clearTimeout(drag.timer);
  const d = drag; drag = null;
  if (!d.active) return;
  ui.suppressClick = true; setTimeout(() => { ui.suppressClick = false; }, 80);
  d.ghost.remove();
  d.it.classList.remove('dragging');
  const day = cancelled ? null : dayAt(d.x, d.y);
  document.querySelectorAll('.day.drop-over').forEach(x => x.classList.remove('drop-over'));
  const t = S.tasks.find(x => x.id === d.id);
  if (day && t && day.dataset.day !== t.date) {
    snapshot();
    t.date = day.dataset.day; t.carried = 0;
    commit();
    toast(`Verschoben auf ${fmtDay(t.date)}`, true);
  }
}

// ---------------------------------------------------------------- Ereignisse
function setTab(tab) {
  ui.tab = tab; sessionStorage.setItem('tab', tab);
  render(); scrollTo(0, 0);
}
$('#tabbar').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });
$('#fab').addEventListener('click', () => {
  if (ui.tab === 'routines') openRoutineEditor(null);
  else if (ui.tab === 'calendar' && ui.calMode === 'month') openQuickAdd(ui.selDay === today() ? undefined : ui.selDay);
  else openQuickAdd();
});

$('#view').addEventListener('click', e => {
  if (ui.suppressClick) return;
  const a = e.target.closest('[data-act]');
  if (!a) return;
  const act = a.dataset.act, item = a.closest('.item');
  switch (act) {
    case 'toggle': if (item) toggleItem(item); break;
    case 'open': if (item) openItem(item); break;
    case 'toggle-done': ui.showDone = !ui.showDone; render(); break;
    case 'hide-install': S.meta.installHidden = true; commit(); break;
    case 'dismiss-review': S.meta.reviewDismissed = today(); commit(); break;
    case 'dismiss-backup': S.meta.backupNag = today(); commit(); break;
    case 'review': openReview(); break;
    case 'backup': exportBackup(); break;
    case 'restore': importBackup(); break;
    case 'quick': openQuickAdd(); break;
    case 'noop': break;
    case 'calmode': ui.calMode = a.dataset.v; render(); break;
    case 'cal-today': ui.monthOffset = 0; ui.weekOffset = 0; ui.selDay = today(); render(); break;
    case 'month-prev': case 'month-next': {
      ui.monthOffset += act === 'month-next' ? 1 : -1;
      ui.selDay = ui.monthOffset === 0 ? today() : key(monthStart(ui.monthOffset));
      render(); break;
    }
    case 'selday': ui.selDay = a.dataset.day; render(); break;
    case 'goto-day': {
      const k = a.dataset.day, d = parseKey(k), n = parseKey(today());
      ui.monthOffset = (d.getFullYear() - n.getFullYear()) * 12 + d.getMonth() - n.getMonth();
      ui.selDay = k; ui.calMode = 'month'; setTab('calendar'); break;
    }
    case 'open-task': { const t = S.tasks.find(x => x.id === a.dataset.id); if (t) openTaskEditor(t); break; }
    case 'plan-today': {
      const t = S.tasks.find(x => x.id === a.dataset.id); if (!t) break;
      snapshot(); t.date = today(); t.carried = 0; commit(); toast(`„${t.title}“ ist jetzt für heute geplant`, true); break;
    }
    case 'qadd': {
      snapshot(); S.tasks.push(newTask({ title: a.dataset.v })); commit();
      toast(`„${a.dataset.v}“ für heute hinzugefügt`, true); break;
    }
    case 'week-prev': ui.weekOffset--; render(); break;
    case 'week-next': ui.weekOffset++; render(); break;
    case 'week-today': ui.weekOffset = 0; render(); break;
    case 'add-day': openQuickAdd(a.dataset.day); break;
    case 'new-routine': openRoutineEditor(null); break;
    case 'open-routine': { const r = S.routines.find(x => x.id === a.dataset.id); if (r) openRoutineEditor(r); break; }
    case 'catadd': S.categories.push({ id: uid(), name: 'Neue Kategorie', color: PALETTE[S.categories.length % PALETTE.length] }); commit(); break;
    case 'catdel': {
      const c = catById(a.dataset.id); if (!c) break;
      if (!confirm(`Kategorie „${c.name}“ löschen? Die Einträge bleiben erhalten.`)) break;
      S.categories = S.categories.filter(x => x !== c);
      for (const x of [...S.tasks, ...S.routines]) if (x.categoryId === c.id) x.categoryId = null;
      commit(); break;
    }
    case 'ics-all': {
      const list = S.routines.filter(r => !pauseInfo(r));
      if (!list.length) { toast('Keine aktiven Routinen vorhanden'); break; }
      downloadICS('tagesplan-routinen.ics', icsWrap(list.map(r => vevent({ uid: r.id, title: r.title, date: nextOcc(r) || r.start, time: r.time, rrule: rruleOf(r) }))));
      break;
    }
    case 'wipe':
      if (!confirm('Wirklich ALLE Aufgaben, Routinen und Einstellungen löschen?')) break;
      if (!confirm('Bist du sicher? Das kann nicht rückgängig gemacht werden (außer mit einem Backup).')) break;
      S = migrate({}); S.meta.lastOpenDay = today(); commit(); toast('Alle Daten gelöscht'); break;
  }
});

$('#view').addEventListener('change', e => {
  const t = e.target, k = t.dataset.set;
  if (!k) return;
  switch (k) {
    case 'reviewTime': S.settings.reviewTime = t.value || '19:00'; break;
    case 'reminderMin': S.settings.reminderMin = +t.value; break;
    case 'notify': setNotify(t.checked); return;
    case 'catname': { const c = catById(t.dataset.id); if (c) c.name = t.value.trim() || c.name; break; }
    case 'catcolor': { const c = catById(t.dataset.id); if (c) c.color = t.value; break; }
  }
  commit();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { dayCheck(); if (!sheet) render(); checkReminders(); }
});
setInterval(() => {
  if (today() !== lastRenderDay) { dayCheck(); if (!sheet) render(); }
  checkReminders();
}, 30000);

// ---------------------------------------------------------------- Start
dayCheck();
setupDrag();
render();
checkReminders();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('SW', e));
}
