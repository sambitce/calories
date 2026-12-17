'use strict';

/* ============================================================
   Calories — a personal calorie tracker.
   All data lives in this browser's localStorage on the phone.
   ============================================================ */

const STORE_KEY = 'calories.v1';
const APP_VERSION = '1.2';
const MEALS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks'];
const KG_PER_LB = 0.45359237;
const OZ_G = 28.3495;
const ACTIVITY = [
  [1.2, 'Sedentary (desk job, little exercise)'],
  [1.375, 'Lightly active (exercise 1–3 days/week)'],
  [1.55, 'Moderately active (exercise 3–5 days/week)'],
  [1.725, 'Very active (exercise 6–7 days/week)'],
];
const RATES = [0, 0.5, 1, 1.5, 2]; // lb per week
const ZXING_URL = 'https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js';

/* ---------- small helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r0 = n => Math.round(n || 0);
const r1 = n => Math.round((n || 0) * 10) / 10;
const num = v => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return iso(d); };
const fmtQty = q => String(Math.round(q * 100) / 100);

function dateLabel(d) {
  const t = today();
  if (d === t) return 'Today';
  if (d === addDays(t, -1)) return 'Yesterday';
  if (d === addDays(t, 1)) return 'Tomorrow';
  return parseISO(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
const shortDate = d => parseISO(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/* ---------- state ---------- */
function defaults() {
  return {
    version: 1,
    units: 'imperial',
    profile: { setup: false, sex: 'female', age: 30, heightCm: 168, weightKg: 75, goalKg: 68, activity: 1.375, rateLbWk: 1, budgetOverride: null },
    entries: {},   // { 'YYYY-MM-DD': [entry, ...] }
    foods: [],     // custom foods
    recents: [],   // [{ key, food, qty, unit, at }]
    weights: [],   // [{ date, kg }]
    usdaKey: '',
    lastBackup: null,
  };
}
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return defaults();
    const d = defaults(), s = JSON.parse(raw);
    return { ...d, ...s, profile: { ...d.profile, ...(s.profile || {}) } };
  } catch (e) {
    console.error(e);
    return defaults();
  }
}
let S = load();
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); }
  catch (e) { toast('Could not save — storage may be full'); }
}

const ui = { tab: 'today', date: today() };

/* ---------- units ---------- */
const imp = () => S.units === 'imperial';
const wUnit = () => (imp() ? 'lb' : 'kg');
const wOut = kg => (imp() ? r1(kg / KG_PER_LB) : r1(kg));
const wIn = v => (imp() ? v * KG_PER_LB : v);

/* ---------- budget math (Mifflin–St Jeor) ---------- */
function sortedWeights() { return [...S.weights].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)); }
function currentWeightKg() { const w = sortedWeights(); return w.length ? w[w.length - 1].kg : S.profile.weightKg; }
function calcBudget() {
  const p = S.profile, w = currentWeightKg();
  const bmr = 10 * w + 6.25 * p.heightCm - 5 * p.age + (p.sex === 'male' ? 5 : -161);
  const tdee = bmr * p.activity;
  const floor = p.sex === 'male' ? 1500 : 1200;
  const budget = Math.round(Math.max(floor, tdee - p.rateLbWk * 500) / 10) * 10;
  return { bmr: r0(bmr), tdee: r0(tdee), budget, floor, floored: tdee - p.rateLbWk * 500 < floor };
}
const budget = () => (S.profile.budgetOverride > 0 ? S.profile.budgetOverride : calcBudget().budget);
const macroTargets = b => ({ p: r0(b * 0.25 / 4), c: r0(b * 0.45 / 4), f: r0(b * 0.30 / 9) });

/* ---------- entries ---------- */
const dayEntries = d => S.entries[d] || [];
const totals = list => list.reduce((t, e) => ({ kcal: t.kcal + e.kcal, p: t.p + e.p, c: t.c + e.c, f: t.f + e.f }), { kcal: 0, p: 0, c: 0, f: 0 });
function nutrition(food, qty, unitIdx) {
  const m = qty * (food.units[unitIdx] || food.units[0]).mult;
  return { kcal: food.per.kcal * m, p: food.per.p * m, c: food.per.c * m, f: food.per.f * m };
}
const unitLabel = (food, idx) => (food.units[idx] || food.units[0]).label;
const qtyLabel = e => `${fmtQty(e.qty)} ${unitLabel(e.food, e.unit)}`;
const fkey = f => `${f.src}:${f.code || f.fdcId || f.id || f.name}`;
function perLabel(food) {
  const u = food.units[0];
  return `${r0(food.per.kcal * u.mult)} cal per ${u.label}`;
}
function customUnits(f) {
  const units = [{ label: f.servingLabel || 'serving', mult: 1 }];
  if (f.servingGrams > 0) units.push({ label: 'g', mult: 1 / f.servingGrams }, { label: 'oz', mult: OZ_G / f.servingGrams });
  return units;
}

/* ---------- UI primitives ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2200);
}
function openSheet(html) {
  const sh = $('#sheet');
  sh.innerHTML = `<div class="grab"></div>${html}`;
  sh.hidden = false; $('#backdrop').hidden = false; sh.scrollTop = 0;
}
function closeSheet() {
  stopScanner();
  $('#sheet').hidden = true; $('#backdrop').hidden = true; $('#sheet').innerHTML = '';
}
const sheetHead = (title, left = '', right = '<button class="btn ghost" data-act="close">Done</button>') =>
  `<div class="sheet-head"><div style="min-width:70px">${left}</div><h3>${esc(title)}</h3><div style="min-width:70px;text-align:right">${right}</div></div>`;

/* ============================================================
   VIEWS
   ============================================================ */
const VIEWS = {};

VIEWS.today = () => {
  const d = ui.date, list = dayEntries(d), t = totals(list), b = budget(), m = macroTargets(b);
  const left = b - t.kcal, over = left < 0, pct = Math.min(1, t.kcal / b);
  const R = 48, C = 2 * Math.PI * R;
  const macro = (name, val, target, color) => `
    <div class="macro"><div class="small muted">${name}</div>
      <div class="num"><b>${r0(val)}</b><span class="muted small"> / ${target} g</span></div>
      <div class="bar"><i style="width:${Math.min(100, (val / target) * 100)}%;background:var(${color})"></i></div></div>`;
  const mealCard = meal => {
    const items = list.filter(e => e.meal === meal), mt = totals(items);
    return `<div class="card meal" style="margin-top:10px">
      <div class="meal-head"><span>${meal}</span><span class="num muted">${r0(mt.kcal)} cal</span></div>
      ${items.map(e => `<button class="entry" data-act="editentry" data-id="${e.id}">
        <div class="grow"><div class="name">${esc(e.food.name)}</div><div class="small muted">${esc(qtyLabel(e))}</div></div>
        <div class="num">${r0(e.kcal)}</div></button>`).join('')}
      <button class="add-btn" data-act="add" data-meal="${meal}">+ Add food</button></div>`;
  };
  return `
    ${!S.profile.setup ? `<div class="card" style="margin-bottom:12px"><b>Welcome!</b>
      <div class="muted small">Set up your profile so the app can work out your daily calorie budget.</div>
      <div class="btns"><button class="btn" data-act="tab" data-tab="settings">Set up profile</button></div></div>` : ''}
    <div class="datenav">
      <button data-act="day" data-n="-1" aria-label="Previous day">‹</button>
      <div style="position:relative"><span class="date">${esc(dateLabel(d))}</span>
        <input type="date" id="datepick" value="${d}" aria-label="Pick a date" style="position:absolute;inset:0;opacity:0;width:100%"></div>
      <button data-act="day" data-n="1" aria-label="Next day">›</button>
    </div>
    <div class="card">
      <div class="budget">
        <div class="ring">
          <svg width="112" height="112" viewBox="0 0 112 112">
            <circle cx="56" cy="56" r="${R}" fill="none" stroke="var(--line)" stroke-width="10"/>
            <circle cx="56" cy="56" r="${R}" fill="none" stroke="${over ? 'var(--over)' : 'var(--accent)'}" stroke-width="10"
              stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct)}"/>
          </svg>
          <div class="center"><div class="big num" style="${over ? 'color:var(--over)' : ''}">${r0(Math.abs(left))}</div>
            <div class="small muted">${over ? 'over' : 'left'}</div></div>
        </div>
        <div class="stats">
          <div class="stat"><span class="muted">Budget</span><b class="num">${b}</b></div>
          <div class="stat"><span class="muted">Eaten</span><b class="num">${r0(t.kcal)}</b></div>
          <div class="stat"><span class="muted">${over ? 'Over by' : 'Remaining'}</span><b class="num" style="${over ? 'color:var(--over)' : ''}">${r0(Math.abs(left))}</b></div>
        </div>
      </div>
      <div class="macros">${macro('Protein', t.p, m.p, '--protein')}${macro('Carbs', t.c, m.c, '--carbs')}${macro('Fat', t.f, m.f, '--fat')}</div>
    </div>
    ${MEALS.map(mealCard).join('')}`;
};

VIEWS.weight = () => {
  const ws = sortedWeights();
  const cur = currentWeightKg(), first = ws.length ? ws[0].kg : cur, goal = S.profile.goalKg;
  const change = cur - first, togo = cur - goal;
  return `
    <h1>Weight</h1>
    <div class="card"><div class="grid4" style="text-align:center">
      <div><div class="small muted">Current</div><b class="num">${wOut(cur)}</b></div>
      <div><div class="small muted">Change</div><b class="num">${change > 0 ? '+' : ''}${wOut(change)}</b></div>
      <div><div class="small muted">Goal</div><b class="num">${wOut(goal)}</b></div>
      <div><div class="small muted">To go</div><b class="num">${togo > 0 ? wOut(togo) : '🎉'}</b></div>
    </div><div class="small muted" style="text-align:center;margin-top:6px">all in ${wUnit()}</div></div>
    <div class="card chart">${weightChart(ws, goal)}</div>
    <div class="card">
      <form id="weightform">
        <div class="grid2">
          <label class="field"><span>Date</span><input type="date" name="date" value="${today()}" required></label>
          <label class="field"><span>Weight (${wUnit()})</span><input type="number" name="w" inputmode="decimal" step="0.1" min="20" placeholder="${wOut(cur)}" required></label>
        </div>
        <button class="btn block" type="submit">Log weight</button>
      </form>
    </div>
    <h2>History</h2>
    <div class="card list">
      ${ws.length ? [...ws].reverse().map(w => `<button class="item" data-act="delweight" data-date="${w.date}">
        <div class="grow">${esc(dateLabel(w.date))}</div><b class="num">${wOut(w.kg)} ${wUnit()}</b><span class="muted small">✕</span></button>`).join('')
      : '<div class="empty">No weigh-ins yet.</div>'}
    </div>`;
};

function weightChart(ws, goal) {
  const pts = ws.filter(w => w.date >= addDays(today(), -180));
  if (pts.length < 2) return '<div class="empty">Log at least two weigh-ins to see your trend.</div>';
  const W = 340, H = 160, L = 34, Rm = 8, T = 10, B = 22;
  const t0 = parseISO(pts[0].date).getTime(), t1 = parseISO(pts[pts.length - 1].date).getTime();
  const vals = pts.map(p => wOut(p.kg)).concat([wOut(goal)]);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const padv = Math.max(1, (hi - lo) * 0.1); lo -= padv; hi += padv;
  const x = d => L + ((parseISO(d).getTime() - t0) / Math.max(1, t1 - t0)) * (W - L - Rm);
  const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(wOut(p.kg)).toFixed(1)}`).join(' ');
  const ticks = [lo + padv, (lo + hi) / 2, hi - padv];
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight trend">
    ${ticks.map(v => `<line class="axis" x1="${L}" x2="${W - Rm}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${r1(v)}</text>`).join('')}
    <line x1="${L}" x2="${W - Rm}" y1="${y(wOut(goal))}" y2="${y(wOut(goal))}" stroke="var(--accent)" stroke-dasharray="4 4" opacity=".7"/>
    <text x="${W - Rm}" y="${y(wOut(goal)) - 4}" text-anchor="end">goal</text>
    <path d="${path}" fill="none" stroke="var(--protein)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    ${pts.map(p => `<circle cx="${x(p.date)}" cy="${y(wOut(p.kg))}" r="3" fill="var(--protein)"/>`).join('')}
    <text x="${L}" y="${H - 6}">${esc(shortDate(pts[0].date))}</text>
    <text x="${W - Rm}" y="${H - 6}" text-anchor="end">${esc(shortDate(pts[pts.length - 1].date))}</text>
  </svg>`;
}

VIEWS.foods = () => `
  <h1>My Foods</h1>
  <p class="muted small" style="margin:-6px 4px 12px">Foods you create here show up when you search. Handy for home-cooked meals and things the databases don't have.</p>
  <div class="card list">
    ${S.foods.length ? [...S.foods].sort((a, b) => a.name.localeCompare(b.name)).map(f => `<button class="item" data-act="editfood" data-id="${f.id}">
      <div class="grow"><div class="name">${esc(f.name)}</div><div class="small muted">${esc([f.brand, perLabel(f)].filter(Boolean).join(' · '))}</div></div><span class="muted">›</span></button>`).join('')
    : '<div class="empty">No custom foods yet.</div>'}
  </div>
  <div class="btns"><button class="btn block" data-act="newfoodtab">+ Create a food</button></div>`;

VIEWS.settings = () => {
  const p = S.profile, cb = calcBudget();
  const totalIn = p.heightCm / 2.54, ft = Math.floor(totalIn / 12), inch = r0(totalIn - ft * 12);
  return `
  <h1>Settings</h1>
  <h2>Profile</h2>
  <div class="card">
    <div class="seg" style="margin-bottom:14px">
      <button type="button" data-act="setunits" data-u="imperial" class="${imp() ? 'on' : ''}">lb / ft</button>
      <button type="button" data-act="setunits" data-u="metric" class="${!imp() ? 'on' : ''}">kg / cm</button>
    </div>
    <form id="profileform">
      <div class="grid2">
        <label class="field"><span>Sex (for the BMR formula)</span><select name="sex">
          <option value="female" ${p.sex === 'female' ? 'selected' : ''}>Female</option>
          <option value="male" ${p.sex === 'male' ? 'selected' : ''}>Male</option></select></label>
        <label class="field"><span>Age</span><input type="number" name="age" inputmode="numeric" min="13" max="100" value="${p.age}" required></label>
      </div>
      ${imp() ? `<div class="grid2">
        <label class="field"><span>Height (ft)</span><input type="number" name="ft" inputmode="numeric" min="3" max="8" value="${ft}" required></label>
        <label class="field"><span>Height (in)</span><input type="number" name="in" inputmode="numeric" min="0" max="11" value="${inch}" required></label></div>`
      : `<label class="field"><span>Height (cm)</span><input type="number" name="cm" inputmode="numeric" min="100" max="250" value="${r0(p.heightCm)}" required></label>`}
      <div class="grid2">
        <label class="field"><span>Current weight (${wUnit()})</span><input type="number" name="w" inputmode="decimal" step="0.1" value="${wOut(currentWeightKg())}" required></label>
        <label class="field"><span>Goal weight (${wUnit()})</span><input type="number" name="goal" inputmode="decimal" step="0.1" value="${wOut(p.goalKg)}" required></label>
      </div>
      <label class="field"><span>Activity level</span><select name="activity">
        ${ACTIVITY.map(([v, l]) => `<option value="${v}" ${p.activity === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field"><span>Weekly goal</span><select name="rate">
        ${RATES.map(r => `<option value="${r}" ${p.rateLbWk === r ? 'selected' : ''}>${r === 0 ? 'Maintain weight' : `Lose ${imp() ? r + ' lb' : r1(r * KG_PER_LB) + ' kg'} per week`}</option>`).join('')}</select></label>
      <label class="field"><span>Custom daily budget (optional — leave blank to use the calculated one)</span>
        <input type="number" name="override" inputmode="numeric" min="800" max="6000" value="${p.budgetOverride || ''}" placeholder="${cb.budget}"></label>
      <button class="btn block" type="submit">Save profile</button>
    </form>
  </div>
  <div class="card">
    <div class="stat"><span class="muted">Calories your body burns at rest (BMR)</span><b class="num">${cb.bmr}</b></div>
    <div class="stat"><span class="muted">Maintenance calories</span><b class="num">${cb.tdee}</b></div>
    <div class="stat"><span class="muted">Daily budget</span><b class="num">${budget()}</b></div>
    ${cb.floored && !(p.budgetOverride > 0) ? `<div class="small muted" style="margin-top:6px">Your budget is held at a minimum of ${cb.floor} cal/day for safety. Consider a slower weekly goal.</div>` : ''}
  </div>

  <h2>Export &amp; backup</h2>
  <div class="card">
    <p class="small muted" style="margin-top:0">Your data is stored only on this phone. Back it up now and then — if you delete the Home Screen app, the data goes with it.
      Last backup: <b>${S.lastBackup ? esc(dateLabel(S.lastBackup)) : 'never'}</b></p>
    <label class="field"><span>Period to export</span><select id="range">
      <option value="7">Last 7 days</option><option value="14" selected>Last 14 days</option>
      <option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="all">Everything</option></select></label>
    <div class="btns">
      <button class="btn block" data-act="copyclaude">Copy summary for Claude</button>
      <button class="btn secondary block" data-act="shareclaude">Share summary…</button>
      <button class="btn secondary block" data-act="csv">Export food log (CSV)</button>
      <button class="btn secondary block" data-act="backup">Save full backup (JSON)</button>
      <button class="btn ghost block" data-act="restore">Restore from a backup file</button>
    </div>
    <input type="file" id="restorefile" accept="application/json,.json" hidden>
  </div>

  <h2>Food database</h2>
  <div class="card">
    <p class="small muted" style="margin-top:0">Foods come from USDA FoodData Central (basic foods, plus brand-name products supplied by manufacturers)
      and Open Food Facts (a shared, worldwide database, used when USDA doesn't have a barcode). Foods you create or correct always come first.</p>
    <p class="small muted">${S.usdaKey ? '✓ Your USDA key is saved.' : `<b>Get your free USDA key</b> (about 2 minutes): sign up at
      <a href="https://fdc.nal.usda.gov/api-key-signup" target="_blank" rel="noopener">fdc.nal.usda.gov/api-key-signup</a>, then paste the key from the email here.
      Without it, the app shares a test key limited to about 30 lookups an hour.`}</p>
    <form id="usdaform" class="row">
      <input type="text" name="key" placeholder="USDA API key (optional)" value="${esc(S.usdaKey)}" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button class="btn" type="submit">Save</button>
    </form>
  </div>

  <h2>Danger zone</h2>
  <div class="card"><button class="btn danger block" data-act="erase">Erase all data</button></div>
  <p class="small muted" style="text-align:center;margin-top:20px">Calories v${APP_VERSION} · data stays on this device</p>`;
};

function render() {
  $('#view').innerHTML = VIEWS[ui.tab]();
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === ui.tab));
}

/* ============================================================
   ADD FOOD SHEET (search / recents / scan)
   ============================================================ */
let addCtx = null;

function openAdd(meal) {
  addCtx = { meal, q: '', loading: false, online: null, pool: {}, token: 0 };
  showAdd();
}
function showAdd() {
  openSheet(`
    ${sheetHead(`Add to ${addCtx.meal}`)}
    <form id="searchform" class="row">
      <input type="search" id="q" placeholder="Search foods" autocomplete="off" autocorrect="off" enterkeyhint="search" value="${esc(addCtx.q)}">
      <button class="btn" type="submit">Search</button>
    </form>
    <div class="row" style="margin:10px 0 4px;gap:8px">
      <button class="btn secondary grow" data-act="scan">Scan</button>
      <button class="btn secondary grow" data-act="quickadd">Quick add</button>
      <button class="btn secondary grow" data-act="newfood">New food</button>
    </div>
    <div id="results"></div>`);
  renderResults();
}

function renderResults() {
  const box = $('#results'); if (!box || !addCtx) return;
  const q = addCtx.q.trim().toLowerCase();
  const pool = addCtx.pool = {};
  const item = (food, sub, extra = '') => {
    const k = fkey(food) + extra; pool[k] = food;
    return `<button class="item" data-act="pickfood" data-k="${esc(k)}">
      <div class="grow"><div class="name">${esc(food.name)}</div><div class="small muted">${esc([food.brand, sub || perLabel(food)].filter(Boolean).join(' · '))}</div></div>
      <span class="muted">›</span></button>`;
  };
  const match = f => !q || `${f.name} ${f.brand || ''}`.toLowerCase().includes(q);
  const recents = S.recents.filter(r => match(r.food));
  const mine = S.foods.filter(match);
  let html = '';
  if (recents.length) html += `<h2>Recent</h2><div class="list">${recents.slice(0, q ? 10 : 25).map(r => {
    return item(r.food, `${fmtQty(r.qty)} ${unitLabel(r.food, r.unit)} · ${r0(nutrition(r.food, r.qty, r.unit).kcal)} cal`, '#recent');
  }).join('')}</div>`;
  if (mine.length) html += `<h2>My foods</h2><div class="list">${mine.map(f => item(f)).join('')}</div>`;

  if (addCtx.loading) html += `<div class="empty"><span class="spinner"></span> Searching food databases…</div>`;
  else if (addCtx.online) {
    const { off, usda, offErr, usdaErr, brand, brandErr } = addCtx.online;
    const keyHint = !S.usdaKey && /too many/.test(`${usdaErr} ${brandErr}`) ? ' Add your free USDA key in Settings to fix this.' : '';
    html += `<h2>Basic foods (USDA)</h2>`;
    html += usda && usda.length ? `<div class="list">${usda.map(f => item(f)).join('')}</div>`
      : `<div class="empty">${usdaErr ? 'USDA search failed: ' + esc(usdaErr) + keyHint : 'No matches.'}</div>`;
    html += `<h2>Brand-name foods (USDA, from manufacturers)</h2>`;
    html += brand && brand.length ? `<div class="list">${brand.map(f => item(f)).join('')}</div>`
      : `<div class="empty">${brandErr ? 'USDA search failed: ' + esc(brandErr) + keyHint : 'No matches.'}</div>`;
    html += `<h2>More packaged foods (Open Food Facts)</h2>`;
    html += off && off.length ? `<div class="list">${off.map(f => item(f)).join('')}</div>`
      : `<div class="empty">${offErr ? 'Open Food Facts search failed: ' + esc(offErr) : 'No matches.'}</div>`;
  } else if (q) {
    html += `<div class="btns"><button class="btn secondary block" data-act="online">Search online for “${esc(addCtx.q.trim())}”</button></div>`;
  } else if (!recents.length && !mine.length) {
    html += `<div class="empty">Type a food and tap Search, or scan a barcode.</div>`;
  }
  box.innerHTML = html;
}

async function searchOnline() {
  const q = addCtx.q.trim(); if (!q) return;
  const token = ++addCtx.token;
  addCtx.loading = true; addCtx.online = null; renderResults();
  const [off, usda, brand] = await Promise.allSettled([searchOFF(q), searchUSDA(q), searchUSDABranded(q)]);
  if (!addCtx || addCtx.token !== token) return;
  addCtx.loading = false;
  const val = r => (r.status === 'fulfilled' ? r.value : null), err = r => (r.status === 'rejected' ? r.reason.message : null);
  addCtx.online = { off: val(off), offErr: err(off), usda: val(usda), usdaErr: err(usda), brand: val(brand), brandErr: err(brand) };
  renderResults();
}

/* ---------- food databases ---------- */
async function fetchJSON(url, ms = 15000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    const body = await r.json().catch(() => null);
    if (!r.ok) { const e = new Error(r.status === 429 ? 'too many requests, try again in a minute' : `HTTP ${r.status}`); e.body = body; e.status = r.status; throw e; }
    return body;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('timed out');
    if (e instanceof TypeError) throw new Error('no connection');
    throw e;
  } finally { clearTimeout(t); }
}

const OFF_FIELDS = 'code,product_name,brands,nutriments,serving_size,serving_quantity';
async function searchOFF(q) {
  let list;
  try {
    const r = await fetchJSON(`https://search.openfoodfacts.org/search?q=${encodeURIComponent(q)}&page_size=25&fields=${OFF_FIELDS}`);
    list = r.hits || [];
  } catch (e) {
    const r = await fetchJSON(`https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=25&fields=${OFF_FIELDS}`);
    list = r.products || [];
  }
  return list.map(fromOFF).filter(Boolean);
}
function fromOFF(p) {
  if (!p) return null;
  const n = p.nutriments || {};
  const name = String(p.product_name || '').trim(); if (!name) return null;
  const brand = (Array.isArray(p.brands) ? p.brands[0] : String(p.brands || '').split(',')[0] || '').trim();
  let k100 = num(n['energy-kcal_100g']);
  if (k100 == null) { const kj = num(n['energy-kj_100g'] ?? n['energy_100g']); if (kj != null) k100 = kj / 4.184; }
  const sq = num(p.serving_quantity);
  const base = { src: 'off', code: p.code, name, brand };
  if (k100 != null) {
    const units = [];
    if (sq > 0 && sq <= 1000) units.push({ label: `serving (${p.serving_size || sq + ' g'})`, mult: sq });
    units.push({ label: '100 g', mult: 100 }, { label: 'g', mult: 1 }, { label: 'oz', mult: OZ_G });
    return { ...base, per: { kcal: k100 / 100, p: (num(n.proteins_100g) || 0) / 100, c: (num(n.carbohydrates_100g) || 0) / 100, f: (num(n.fat_100g) || 0) / 100 }, units };
  }
  const ks = num(n['energy-kcal_serving']);
  if (ks != null) return { ...base, per: { kcal: ks, p: num(n.proteins_serving) || 0, c: num(n.carbohydrates_serving) || 0, f: num(n.fat_serving) || 0 },
    units: [{ label: `serving${p.serving_size ? ` (${p.serving_size})` : ''}`, mult: 1 }] };
  return null;
}

const usdaURL = (q, types, size) => `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(S.usdaKey || 'DEMO_KEY')}`
  + `&query=${encodeURIComponent(q)}&pageSize=${size}&dataType=${encodeURIComponent(types)}`;
async function searchUSDA(q) {
  const r = await fetchJSON(usdaURL(q, 'Foundation,SR Legacy,Survey (FNDDS)', 20));
  return (r.foods || []).map(fromUSDA).filter(Boolean);
}
async function searchUSDABranded(q) {
  const r = await fetchJSON(usdaURL(q, 'Branded', 50));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const seen = new Set();
  return (r.foods || []).map(fromUSDABranded).filter(Boolean)
    .filter(f => { const k = `${f.brand}|${f.name}|${r0(f.per.kcal * 100)}`.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .map(f => {
      // Rank: brand matches first, then name matches.
      const brand = f.brand.toLowerCase(), name = f.name.toLowerCase();
      const score = words.reduce((t, w) => t + (brand.includes(w) ? 2 : 0) + (name.includes(w) ? 1 : 0), 0);
      return { f, score };
    })
    .sort((x, y) => y.score - x.score).slice(0, 25).map(x => x.f);
}
// USDA names brand products in ALL CAPS; make them easier to read.
const tidyName = s => {
  s = String(s || '').trim();
  return s && s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s(\/-])([a-z])/g, (m, a, b) => a + b.toUpperCase()) : s;
};
function usdaNutrients(f) {
  const nutr = f.foodNutrients || [];
  const get = ids => { for (const id of ids) { const x = nutr.find(n => String(n.nutrientNumber) === id && n.value != null); if (x) return x.value; } return null; };
  let k = get(['208', '958', '957']);
  if (k == null) { const kj = get(['268']); if (kj != null) k = kj / 4.184; }
  if (k == null) return null;
  return { kcal: k / 100, p: (get(['203']) || 0) / 100, c: (get(['205']) || 0) / 100, f: (get(['204']) || 0) / 100 };
}
function fromUSDA(f) {
  const per = usdaNutrients(f); if (!per) return null;
  return {
    src: 'usda', fdcId: f.fdcId, name: f.description, brand: 'USDA', per,
    units: [{ label: '100 g', mult: 100 }, { label: 'g', mult: 1 }, { label: 'oz', mult: OZ_G }],
  };
}
// Brand-name products: data supplied by the manufacturers. Values are per 100 g (or per 100 ml for drinks).
function fromUSDABranded(f) {
  const per = usdaNutrients(f); if (!per) return null;
  const liquid = /^(ml|mlt)$/i.test(f.servingSizeUnit || '');
  const u = liquid ? 'ml' : 'g';
  const size = num(f.servingSize);
  const units = [];
  if (size > 0 && size <= 2000) {
    const hh = String(f.householdServingFullText || '').trim();
    units.push({ label: hh ? `${hh.toLowerCase()} (${r1(size)} ${u})` : `serving (${r1(size)} ${u})`, mult: size });
  }
  units.push({ label: `100 ${u}`, mult: 100 }, { label: u, mult: 1 },
    liquid ? { label: 'fl oz', mult: 29.5735 } : { label: 'oz', mult: OZ_G });
  return {
    src: 'usda', fdcId: f.fdcId, code: f.gtinUpc || '',
    name: tidyName(f.description), brand: tidyName(f.brandName || f.brandOwner || ''), per, units,
  };
}
async function lookupUSDABarcode(code) {
  const norm = c => String(c || '').replace(/^0+/, '');
  const r = await fetchJSON(usdaURL(norm(code), 'Branded', 10));
  const hit = (r.foods || []).find(f => norm(f.gtinUpc) === norm(code));
  return hit ? fromUSDABranded(hit) : null;
}

async function lookupBarcode(code) {
  const norm = c => String(c || '').replace(/^0+/, '');
  const mine = S.foods.find(f => f.code && norm(f.code) === norm(code)); if (mine) return mine;
  try {
    const usda = await lookupUSDABarcode(code);
    if (usda) return usda;
  } catch (e) { console.warn('USDA barcode lookup failed', e); }
  try {
    const r = await fetchJSON(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`);
    return r && r.product ? fromOFF({ ...r.product, code }) : null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/* ============================================================
   QUANTITY SHEET (add or edit an entry)
   ============================================================ */
let qCtx = null;

function openQty(food, { meal, entry = null, from = null, qty = 1, unit = 0 }) {
  qCtx = { food, meal, entry, from };
  const back = from ? '<button class="btn ghost" data-act="qtyback">‹ Back</button>' : '';
  openSheet(`
    ${sheetHead(entry ? 'Edit entry' : 'Add food', back, '<button class="btn ghost" data-act="close">Cancel</button>')}
    <div class="card" style="background:var(--bg)"><div style="font-weight:600">${esc(food.name)}</div>
      ${food.brand ? `<div class="small muted">${esc(food.brand)}</div>` : ''}</div>
    <div class="grid2" style="margin-top:12px">
      <label class="field"><span>Amount</span><input id="qty" type="number" inputmode="decimal" step="any" min="0" value="${fmtQty(qty)}"></label>
      <label class="field"><span>Unit</span><select id="unit">${food.units.map((u, i) => `<option value="${i}" ${i === unit ? 'selected' : ''}>${esc(u.label)}</option>`).join('')}</select></label>
    </div>
    <div class="field"><span class="small muted">Meal</span><div class="seg" style="margin-top:4px">
      ${MEALS.map(m => `<button type="button" data-act="setmeal" data-m="${m}" class="${m === meal ? 'on' : ''}">${m}</button>`).join('')}</div></div>
    <div class="card" id="preview" style="background:var(--bg);margin-top:12px"></div>
    <div class="btns">
      <button class="btn block" data-act="saveentry">${entry ? 'Save changes' : 'Add to log'}</button>
      ${entry ? '<button class="btn danger block" data-act="delentry">Delete entry</button>' : ''}
      ${food.src === 'quick' ? '' : `<button class="btn ghost block" data-act="fixfood">${food.src === 'custom' ? 'Edit this food' : 'Numbers wrong? Fix them to match the label'}</button>`}
    </div>`);
  updatePreview();
}
function updatePreview() {
  const box = $('#preview'); if (!box || !qCtx) return;
  const q = num($('#qty').value) || 0, u = +$('#unit').value;
  const n = nutrition(qCtx.food, q, u);
  box.innerHTML = `<div class="row between"><div><div class="big num" style="font-size:28px;font-weight:700">${r0(n.kcal)}</div><div class="small muted">calories</div></div>
    <div class="grid4" style="grid-template-columns:repeat(3,auto);gap:14px;text-align:center">
      <div><b class="num">${r1(n.p)}</b><div class="small muted">protein</div></div>
      <div><b class="num">${r1(n.c)}</b><div class="small muted">carbs</div></div>
      <div><b class="num">${r1(n.f)}</b><div class="small muted">fat</div></div></div></div>`;
}
function saveEntry() {
  const qty = num($('#qty').value), unit = +$('#unit').value;
  if (!(qty > 0)) return toast('Enter an amount');
  const { food, meal, entry } = qCtx;
  const n = nutrition(food, qty, unit);
  const rec = { id: entry ? entry.id : uid(), meal, food, qty, unit, ...n, at: entry ? entry.at : Date.now() };
  const list = S.entries[ui.date] = dayEntries(ui.date).slice();
  const i = list.findIndex(e => e.id === rec.id);
  if (i >= 0) list[i] = rec; else list.push(rec);
  if (food.src !== 'quick') {
    const key = fkey(food);
    S.recents = [{ key, food, qty, unit, at: Date.now() }, ...S.recents.filter(r => r.key !== key)].slice(0, 60);
  }
  save(); closeSheet(); render();
  toast(entry ? 'Saved' : `Added to ${meal}`);
}

/* ---------- quick add ---------- */
function openQuick() {
  openSheet(`
    ${sheetHead('Quick add', '<button class="btn ghost" data-act="backadd">‹ Back</button>', '')}
    <form id="quickform">
      <label class="field"><span>Description</span><input type="text" name="name" placeholder="e.g. Restaurant lunch"></label>
      <label class="field"><span>Calories</span><input type="number" name="kcal" inputmode="numeric" min="0" required></label>
      <div class="grid2" style="grid-template-columns:repeat(3,1fr)">
        <label class="field"><span>Protein g</span><input type="number" name="p" inputmode="decimal" step="any" min="0"></label>
        <label class="field"><span>Carbs g</span><input type="number" name="c" inputmode="decimal" step="any" min="0"></label>
        <label class="field"><span>Fat g</span><input type="number" name="f" inputmode="decimal" step="any" min="0"></label>
      </div>
      <button class="btn block" type="submit">Add to ${esc(addCtx.meal)}</button>
    </form>`);
}

/* ---------- custom food form ---------- */
let foodCtx = null;
function openFoodForm({ food = null, code = '', then, back = null, prefill = null, note = '' }) {
  foodCtx = { food, then };
  const f = food || prefill || { name: '', brand: '', servingLabel: '1 serving', servingGrams: '', per: { kcal: '', p: '', c: '', f: '' }, code };
  const v = x => (x === '' || x == null ? '' : r1(x));
  openSheet(`
    ${sheetHead(food ? 'Edit food' : 'New food', back ? `<button class="btn ghost" data-act="${back}">‹ Back</button>` : '', '<button class="btn ghost" data-act="close">Cancel</button>')}
    ${note ? `<p class="small muted" style="margin-top:0">${esc(note)}</p>` : ''}
    <form id="foodform">
      <label class="field"><span>Name</span><input type="text" name="name" value="${esc(f.name)}" required placeholder="e.g. Mom's chicken curry"></label>
      <label class="field"><span>Brand / note (optional)</span><input type="text" name="brand" value="${esc(f.brand)}"></label>
      <div class="grid2">
        <label class="field"><span>Serving size</span><input type="text" name="servingLabel" value="${esc(f.servingLabel)}" placeholder="1 cup"></label>
        <label class="field"><span>Serving weight in g (optional)</span><input type="number" name="servingGrams" inputmode="decimal" step="any" min="0" value="${v(f.servingGrams)}"></label>
      </div>
      <p class="small muted" style="margin:-4px 0 10px">Nutrition for one serving:</p>
      <div class="grid4">
        <label class="field"><span>Calories</span><input type="number" name="kcal" inputmode="decimal" step="any" min="0" value="${v(f.per.kcal)}" required></label>
        <label class="field"><span>Protein g</span><input type="number" name="p" inputmode="decimal" step="any" min="0" value="${v(f.per.p)}"></label>
        <label class="field"><span>Carbs g</span><input type="number" name="c" inputmode="decimal" step="any" min="0" value="${v(f.per.c)}"></label>
        <label class="field"><span>Fat g</span><input type="number" name="f" inputmode="decimal" step="any" min="0" value="${v(f.per.f)}"></label>
      </div>
      <label class="field"><span>Barcode (optional)</span><input type="text" name="code" inputmode="numeric" value="${esc(f.code || code || '')}"></label>
      <button class="btn block" type="submit">Save food</button>
      ${food ? '<div class="btns"><button type="button" class="btn danger block" data-act="delfood">Delete food</button></div>' : ''}
    </form>`);
}
function saveFood(form) {
  const d = Object.fromEntries(new FormData(form));
  const f = {
    src: 'custom', id: foodCtx.food ? foodCtx.food.id : uid(),
    name: d.name.trim(), brand: d.brand.trim(), code: d.code.trim(),
    servingLabel: d.servingLabel.trim() || 'serving', servingGrams: num(d.servingGrams) || null,
    per: { kcal: num(d.kcal) || 0, p: num(d.p) || 0, c: num(d.c) || 0, f: num(d.f) || 0 },
  };
  f.units = customUnits(f);
  if (f.code && !foodCtx.food) {
    const norm = c => String(c || '').replace(/^0+/, '');
    S.foods = S.foods.filter(x => !(x.code && norm(x.code) === norm(f.code)));
  }
  const i = S.foods.findIndex(x => x.id === f.id);
  if (i >= 0) S.foods[i] = f; else S.foods.push(f);
  save();
  toast('Food saved');
  foodCtx.then(f);
}

/* ============================================================
   BARCODE SCANNER
   ============================================================ */
let scanner = null;
function openScanner() {
  openSheet(`
    ${sheetHead('Scan barcode', '<button class="btn ghost" data-act="backadd">‹ Back</button>', '')}
    <div class="scanner"><video id="video" playsinline muted autoplay></video><div class="reticle"></div></div>
    <p class="small muted" id="scanmsg">Starting camera…</p>
    <form id="codeform" class="row">
      <input type="text" name="code" inputmode="numeric" placeholder="Or type the barcode number" autocomplete="off">
      <button class="btn" type="submit">Look up</button>
    </form>
    <div id="scanresult"></div>`);
  startScanner();
}
function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => rej(new Error('Could not load the scanner (are you offline?)'));
    document.head.appendChild(s);
  });
}
async function startScanner() {
  const video = $('#video'), msg = $('#scanmsg');
  const constraints = { video: { facingMode: { ideal: 'environment' } }, audio: false };
  let done = false;
  const found = code => { if (done) return; done = true; stopScanner(); handleCode(code); };
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the camera here (it needs https).');
    if ('BarcodeDetector' in window) {
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      video.srcObject = stream; await video.play();
      const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] });
      let stopped = false;
      scanner = { stop: () => { stopped = true; stream.getTracks().forEach(t => t.stop()); } };
      msg.textContent = 'Point the camera at the barcode.';
      const tick = async () => {
        if (stopped) return;
        try { const c = await det.detect(video); if (c.length) return found(c[0].rawValue); } catch (e) { /* keep trying */ }
        setTimeout(tick, 200);
      };
      tick();
    } else {
      await loadScript(ZXING_URL);
      if (!$('#video')) return; // sheet closed while loading
      const Z = window.ZXing;
      const hints = new Map();
      hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E, Z.BarcodeFormat.CODE_128]);
      const reader = new Z.BrowserMultiFormatReader(hints, 250);
      scanner = { stop: () => reader.reset() };
      msg.textContent = 'Point the camera at the barcode.';
      await reader.decodeFromConstraints(constraints, video, res => { if (res) found(res.getText()); });
    }
  } catch (e) {
    const m = $('#scanmsg'); if (!m) return;
    m.textContent = e.name === 'NotAllowedError'
      ? 'Camera access was blocked. Allow it in Settings › Safari › Camera (or for this app), or type the barcode below.'
      : `Camera unavailable: ${e.message}. You can type the barcode below.`;
  }
}
function stopScanner() { if (scanner) { try { scanner.stop(); } catch (e) { /* ignore */ } scanner = null; } }

async function handleCode(code) {
  code = String(code).replace(/\D/g, '');
  if (!code) return;
  const box = $('#scanresult'), msg = $('#scanmsg');
  if (msg) msg.innerHTML = `<span class="spinner"></span> Looking up ${esc(code)}…`;
  try {
    const food = await lookupBarcode(code);
    if (!$('#scanresult')) return;
    if (food) return openQty(food, { meal: addCtx.meal, from: 'add' });
    if (msg) msg.textContent = `Barcode ${code} isn't in Open Food Facts yet.`;
    box.innerHTML = `<div class="btns"><button class="btn block" data-act="createfromcode" data-code="${esc(code)}">Create it as my own food</button>
      <button class="btn secondary block" data-act="scan">Scan again</button></div>`;
  } catch (e) {
    if (msg) msg.textContent = `Lookup failed: ${e.message}`;
    if (box) box.innerHTML = `<div class="btns"><button class="btn secondary block" data-act="scan">Try again</button></div>`;
  }
}

/* ============================================================
   EXPORT / BACKUP
   ============================================================ */
function rangeStart() {
  const v = ($('#range') || {}).value || '14';
  if (v === 'all') { const ds = Object.keys(S.entries).filter(d => S.entries[d].length).sort(); return ds[0] || today(); }
  return addDays(today(), -(+v - 1));
}
function datesBetween(a, b) { const out = []; for (let d = a; d <= b; d = addDays(d, 1)) out.push(d); return out; }

function claudeSummary() {
  const from = rangeStart(), to = today(), p = S.profile, cb = calcBudget(), b = budget(), mt = macroTargets(b);
  const days = datesBetween(from, to);
  const logged = days.filter(d => dayEntries(d).length);
  const ht = imp() ? `${Math.floor(p.heightCm / 2.54 / 12)} ft ${r0(p.heightCm / 2.54 % 12)} in` : `${r0(p.heightCm)} cm`;
  const L = [];
  L.push(`I track my food with my own calorie app. Below is my data from ${from} to ${to}. Please review it: how am I doing against my budget, are there patterns (days, meals, foods) that are hurting or helping, is my protein adequate, and what 2–3 specific changes would help most?`, '');
  L.push('## Profile');
  L.push(`- Sex: ${p.sex}, age ${p.age}, height ${ht}`);
  L.push(`- Current weight: ${wOut(currentWeightKg())} ${wUnit()}; goal: ${wOut(p.goalKg)} ${wUnit()}`);
  L.push(`- Activity: ${(ACTIVITY.find(a => a[0] === p.activity) || [0, '?'])[1]}`);
  L.push(`- Weekly goal: ${p.rateLbWk ? `lose ${p.rateLbWk} lb/week` : 'maintain'}`);
  L.push(`- Daily calorie budget: ${b}${p.budgetOverride > 0 ? ' (custom)' : ''} (estimated maintenance ${cb.tdee})`);
  L.push(`- Macro targets: protein ${mt.p} g, carbs ${mt.c} g, fat ${mt.f} g`, '');
  if (logged.length) {
    const tt = logged.map(d => totals(dayEntries(d)));
    const avg = k => r0(tt.reduce((s, t) => s + t[k], 0) / tt.length);
    L.push('## Averages (logged days only)');
    L.push(`- Days logged: ${logged.length} of ${days.length}`);
    L.push(`- Average: ${avg('kcal')} cal, ${avg('p')} g protein, ${avg('c')} g carbs, ${avg('f')} g fat`);
    L.push(`- Days over budget: ${tt.filter(t => t.kcal > b).length}`, '');
  }
  L.push('## Daily totals', '| Date | Day | Calories | vs budget | Protein g | Carbs g | Fat g |', '|---|---|---|---|---|---|---|');
  for (const d of days) {
    const list = dayEntries(d);
    const wd = parseISO(d).toLocaleDateString('en-US', { weekday: 'short' });
    if (!list.length) { L.push(`| ${d} | ${wd} | not logged | | | | |`); continue; }
    const t = totals(list), diff = r0(t.kcal - b);
    L.push(`| ${d} | ${wd} | ${r0(t.kcal)} | ${diff > 0 ? '+' : ''}${diff} | ${r0(t.p)} | ${r0(t.c)} | ${r0(t.f)} |`);
  }
  L.push('', '## What I ate');
  for (const d of logged) {
    const list = dayEntries(d);
    L.push(`### ${d} (${r0(totals(list).kcal)} cal)`);
    for (const meal of MEALS) {
      const items = list.filter(e => e.meal === meal); if (!items.length) continue;
      L.push(`- **${meal}** (${r0(totals(items).kcal)} cal): ` + items.map(e => `${e.food.name}${e.food.brand && e.food.brand !== 'USDA' ? ` [${e.food.brand}]` : ''} — ${qtyLabel(e)}, ${r0(e.kcal)} cal, ${r0(e.p)}P/${r0(e.c)}C/${r0(e.f)}F`).join('; '));
    }
  }
  const ws = sortedWeights().filter(w => w.date >= addDays(from, -14));
  if (ws.length) { L.push('', `## Weigh-ins (${wUnit()})`); ws.forEach(w => L.push(`- ${w.date}: ${wOut(w.kg)}`)); }
  return L.join('\n');
}

const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function foodCSV() {
  const rows = [['date', 'meal', 'food', 'brand', 'amount', 'unit', 'calories', 'protein_g', 'carbs_g', 'fat_g']];
  for (const d of datesBetween(rangeStart(), today())) for (const e of dayEntries(d))
    rows.push([d, e.meal, e.food.name, e.food.brand || '', fmtQty(e.qty), unitLabel(e.food, e.unit), r0(e.kcal), r1(e.p), r1(e.c), r1(e.f)]);
  return rows.map(r => r.map(csvCell).join(',')).join('\n');
}

async function shareOrDownload(filename, text, mime) {
  const file = new File([text], filename, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  return true;
}
function showText(title, text) {
  openSheet(`${sheetHead(title)}<p class="small muted">Select all and copy:</p><textarea class="export" readonly>${esc(text)}</textarea>`);
  const ta = $('#sheet textarea'); ta.focus(); ta.select();
}

/* ============================================================
   EVENTS
   ============================================================ */
const ACT = {
  tab: el => { ui.tab = el.dataset.tab; render(); window.scrollTo(0, 0); },
  day: el => { ui.date = addDays(ui.date, +el.dataset.n); render(); },
  close: () => closeSheet(),
  add: el => openAdd(el.dataset.meal),
  online: () => searchOnline(),
  pickfood: el => {
    const k = el.dataset.k, food = addCtx.pool[k];
    const rec = k.endsWith('#recent') ? S.recents.find(r => r.key === k.slice(0, -7)) : null;
    openQty(food, { meal: addCtx.meal, from: 'add', qty: rec ? rec.qty : 1, unit: rec ? rec.unit : 0 });
  },
  qtyback: () => showAdd(),
  backadd: () => { stopScanner(); showAdd(); },
  setmeal: el => { qCtx.meal = el.dataset.m; el.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el)); },
  saveentry: () => saveEntry(),
  delentry: () => {
    if (!confirm('Delete this entry?')) return;
    S.entries[ui.date] = dayEntries(ui.date).filter(e => e.id !== qCtx.entry.id);
    save(); closeSheet(); render(); toast('Deleted');
  },
  editentry: el => {
    const e = dayEntries(ui.date).find(x => x.id === el.dataset.id); if (!e) return;
    openQty(e.food, { meal: e.meal, entry: e, qty: e.qty, unit: e.unit });
  },
  scan: () => openScanner(),
  fixfood: () => {
    const { food, meal, entry } = qCtx;
    const reopen = f => openQty(f, { meal, entry, from: entry ? null : 'add', qty: 1, unit: 0 });
    if (food.src === 'custom') {
      const mine = S.foods.find(x => x.id === food.id) || food;
      return openFoodForm({ food: mine, then: reopen });
    }
    const u = food.units[0], gramBased = food.units.some(x => x.label === 'g');
    const servingGrams = gramBased && u.label !== 'g' ? u.mult : null;
    const label = u.label.replace(/^serving \((.*)\)$/, '$1');
    openFoodForm({
      prefill: {
        name: food.name, brand: food.brand === 'USDA' ? '' : food.brand, code: food.code || '',
        servingLabel: label, servingGrams,
        per: { kcal: food.per.kcal * u.mult, p: food.per.p * u.mult, c: food.per.c * u.mult, f: food.per.f * u.mult },
      },
      note: 'These numbers come from a shared online database and can be wrong. Type in what your package label says. Your version is saved to My Foods, and scanning this barcode will use it from now on.',
      then: reopen,
    });
  },
  quickadd: () => openQuick(),
  newfood: () => openFoodForm({ back: 'backadd', then: f => openQty(f, { meal: addCtx.meal, from: 'add' }) }),
  createfromcode: el => openFoodForm({ code: el.dataset.code, back: 'backadd', then: f => openQty(f, { meal: addCtx.meal, from: 'add' }) }),
  newfoodtab: () => openFoodForm({ then: () => { closeSheet(); render(); } }),
  editfood: el => openFoodForm({ food: S.foods.find(f => f.id === el.dataset.id), then: () => { closeSheet(); render(); } }),
  delfood: () => {
    if (!confirm('Delete this food? Past log entries keep their numbers.')) return;
    S.foods = S.foods.filter(f => f.id !== foodCtx.food.id);
    const key = fkey(foodCtx.food); S.recents = S.recents.filter(r => r.key !== key);
    save(); closeSheet(); render(); toast('Food deleted');
  },
  delweight: el => {
    if (!confirm(`Delete the weigh-in for ${dateLabel(el.dataset.date)}?`)) return;
    S.weights = S.weights.filter(w => w.date !== el.dataset.date); save(); render();
  },
  setunits: el => { S.units = el.dataset.u; save(); render(); },
  copyclaude: async () => {
    const text = claudeSummary();
    try { await navigator.clipboard.writeText(text); toast('Copied — paste it into Claude'); }
    catch (e) { showText('Summary for Claude', text); }
  },
  shareclaude: async () => {
    const text = claudeSummary();
    if (navigator.share) { try { await navigator.share({ title: 'My food log', text }); } catch (e) { /* cancelled */ } }
    else showText('Summary for Claude', text);
  },
  csv: () => shareOrDownload(`food-log-${today()}.csv`, foodCSV(), 'text/csv'),
  backup: async () => {
    const ok = await shareOrDownload(`calories-backup-${today()}.json`, JSON.stringify({ app: 'calories', exported: new Date().toISOString(), data: S }, null, 1), 'application/json');
    if (ok) { S.lastBackup = today(); save(); render(); }
  },
  restore: () => $('#restorefile').click(),
  erase: () => {
    if (!confirm('Erase ALL your data on this phone? This cannot be undone unless you have a backup.')) return;
    if (!confirm('Really erase everything?')) return;
    S = defaults(); save(); ui.tab = 'today'; render(); toast('All data erased');
  },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act], #tabbar button');
  if (!el) return;
  if (!el.dataset.act && el.dataset.tab) return ACT.tab(el);
  const fn = ACT[el.dataset.act];
  if (fn) { e.preventDefault(); fn(el, e); }
});
$('#backdrop').addEventListener('click', closeSheet);

const FORMS = {
  searchform: () => { addCtx.q = $('#q').value; $('#q').blur(); searchOnline(); },
  quickform: f => {
    const d = Object.fromEntries(new FormData(f));
    const food = { src: 'quick', name: d.name.trim() || 'Quick add', brand: '',
      per: { kcal: num(d.kcal) || 0, p: num(d.p) || 0, c: num(d.c) || 0, f: num(d.f) || 0 }, units: [{ label: 'serving', mult: 1 }] };
    S.entries[ui.date] = dayEntries(ui.date).concat([{ id: uid(), meal: addCtx.meal, food, qty: 1, unit: 0, ...nutrition(food, 1, 0), at: Date.now() }]);
    save(); closeSheet(); render(); toast(`Added to ${addCtx.meal}`);
  },
  foodform: f => saveFood(f),
  codeform: f => { const code = new FormData(f).get('code'); stopScanner(); handleCode(code); },
  weightform: f => {
    const d = Object.fromEntries(new FormData(f)); const v = num(d.w);
    if (!(v > 0)) return toast('Enter your weight');
    S.weights = S.weights.filter(w => w.date !== d.date).concat([{ date: d.date, kg: wIn(v) }]);
    save(); render(); toast('Weight logged');
  },
  profileform: f => {
    const d = Object.fromEntries(new FormData(f)), p = S.profile;
    p.sex = d.sex; p.age = num(d.age) || p.age;
    p.heightCm = imp() ? ((num(d.ft) || 0) * 12 + (num(d.in) || 0)) * 2.54 : num(d.cm) || p.heightCm;
    const w = wIn(num(d.w)); if (w > 0 && Math.abs(wOut(w) - wOut(currentWeightKg())) >= 0.05) {
      S.weights = S.weights.filter(x => x.date !== today()).concat([{ date: today(), kg: w }]);
    }
    if (w > 0) p.weightKg = w;
    p.goalKg = wIn(num(d.goal)) || p.goalKg;
    p.activity = +d.activity; p.rateLbWk = +d.rate;
    p.budgetOverride = num(d.override) > 0 ? num(d.override) : null;
    p.setup = true;
    save(); render(); toast(`Saved — your budget is ${budget()} cal/day`);
  },
  usdaform: f => { S.usdaKey = String(new FormData(f).get('key') || '').trim(); save(); render(); toast(S.usdaKey ? 'USDA key saved' : 'USDA key removed'); },
};
document.addEventListener('submit', e => {
  const fn = FORMS[e.target.id]; if (!fn) return;
  e.preventDefault(); fn(e.target);
});

document.addEventListener('input', e => {
  if (e.target.id === 'q') { addCtx.q = e.target.value; addCtx.online = null; addCtx.loading = false; addCtx.token++; renderResults(); }
  if (e.target.id === 'qty') updatePreview();
});
document.addEventListener('change', e => {
  if (e.target.id === 'unit') updatePreview();
  if (e.target.id === 'datepick' && e.target.value) { ui.date = e.target.value; render(); }
  if (e.target.id === 'restorefile' && e.target.files[0]) {
    e.target.files[0].text().then(txt => {
      const parsed = JSON.parse(txt), data = parsed.data || parsed;
      if (!data || typeof data.entries !== 'object') throw new Error('not a backup file');
      if (!confirm('Replace everything on this phone with this backup?')) return;
      const d = defaults();
      S = { ...d, ...data, profile: { ...d.profile, ...(data.profile || {}) } };
      save(); render(); toast('Backup restored');
    }).catch(err => toast(`Could not restore: ${err.message}`)).finally(() => { e.target.value = ''; });
  }
});

// Re-render when the day changes while the app sits open overnight.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (ui.lastSeen && ui.lastSeen !== today() && ui.date === ui.lastSeen) { ui.date = today(); render(); }
  ui.lastSeen = today();
});
ui.lastSeen = today();

/* ---------- start ---------- */
render();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
