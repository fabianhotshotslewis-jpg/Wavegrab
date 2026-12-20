// Clean edit screen: song queue, automatic listening, review editor and saving.
{
const $ = (id) => document.getElementById(id);
const SEL = window.SEL, esc = SEL.esc;
const FXN = { 'reverse-voice': 'Reverse voice', 'mute-voice': 'Mute voice', reverse: 'Reverse all', mute: 'Mute all', bleep: 'Bleep' };
const FXH = { 'reverse-voice': 'Plays the word backwards in the voice only. The beat keeps going, like a proper radio edit.', 'mute-voice': 'Takes the voice out for the word. The beat keeps going.', reverse: 'Plays the whole sound backwards for the word, beat included.', mute: 'Silence for the word, beat included.', bleep: 'Covers the word with a beep.' };
const fmt = (t) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1); };
let ST = { engine: false, models: {} }, DEF = [], SONGS = [], cur = null, sid = 0, busy = false, setup = null;
let audio = null, mode = 'clean', prevPath = null, prevFor = '', stopAt = null, view = { s: 0, d: 30 }, drag = null, selMark = null, hist = [], mid = 0, raf = 0;
const S = () => SEL.S;

// ---------- settings ----------
function opt(k, d) { const s = S(); return s[k] == null ? d : s[k]; }
function setOpt(k, v) { S()[k] = v; SEL.saveSettings(); }
const list = () => $('ceWords').value.split(/\n|,/).map((x) => x.trim()).filter(Boolean);
const skip = () => $('ceSkip').value.split(/\n|,/).map((x) => x.trim()).filter(Boolean);
function drawOpts() {
  const fx = opt('cleanFx', 'reverse-voice');
  $('ceFx').innerHTML = Object.entries(FXN).map(([k, l]) => `<button data-x="${k}" class="${k === fx ? 'on' : ''}">${l}</button>`).join('');
  $('ceFxH').textContent = FXH[fx];
  document.querySelectorAll('#ceModel button').forEach((b) => b.classList.toggle('on', b.dataset.m === opt('cleanModel', 'standard')));
  document.querySelectorAll('#ceWhere button').forEach((b) => b.classList.toggle('on', b.dataset.w === opt('cleanWhere', 'next')));
  $('ceAuto').checked = !!opt('cleanAuto', false);
}
$('ceFx').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; setOpt('cleanFx', b.dataset.x); drawOpts(); };
$('ceModel').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; setOpt('cleanModel', b.dataset.m); drawOpts(); drawSetup(); };
$('ceWhere').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; setOpt('cleanWhere', b.dataset.w); drawOpts(); };
$('ceAuto').onchange = () => setOpt('cleanAuto', $('ceAuto').checked);
$('ceWords').onchange = () => { setOpt('cleanWords', list()); $('ceWordsMsg').textContent = 'Saved. New songs use this list.'; };
$('ceSkip').onchange = () => { setOpt('cleanSkip', skip()); $('ceWordsMsg').textContent = 'Saved.'; };
$('ceReset').onclick = () => { if (list().length && !confirm('Replace your list with the starter list?')) return; $('ceWords').value = DEF.join('\n'); setOpt('cleanWords', list()); };
$('ceRecheck').onclick = async () => {
  setOpt('cleanWords', list()); setOpt('cleanSkip', skip());
  let n = 0;
  for (const s of SONGS) if (s.words && s.state !== 'listen') {
    const auto = await WG.cleanFlag({ words: s.words, list: list(), skip: skip() });
    s.marks = s.marks.filter((m) => !m.auto).concat(auto.map(mk));
    s.marks.sort((a, b) => a.s - b.s); n++;
  }
  $('ceWordsMsg').textContent = n ? `Re-checked ${n} song${n > 1 ? 's' : ''}. Marks you added yourself were kept.` : 'No songs to re-check yet.';
  prevFor = ''; drawList(); if (cur) drawEd();
};

// ---------- engine setup ----------
const model = () => opt('cleanModel', 'standard');
const ready = () => ST.engine && ST.models[model()];
function drawSetup() {
  const el = $('ceSetup');
  if (ready() && !setup) { el.classList.add('hide'); return; }
  el.classList.remove('hide');
  const mb = (ST.sizes || {})[model()] || 150;
  if (setup && setup.err) el.innerHTML = `<div class="setup"><div class="tx"><b>Set-up didn't finish</b><span class="hint">${esc(setup.err)}</span></div><button class="pri" id="ceGo">Try again</button></div>`;
  else if (setup) el.innerHTML = `<div class="setup"><div class="tx"><b>${setup.what === 'engine' ? 'Downloading the listening engine' : 'Downloading the word model'}… ${Math.floor(setup.pct || 0)}%</b><div class="bar"><i style="width:${setup.pct || 0}%"></i></div></div></div>`;
  else el.innerHTML = `<div class="setup"><div class="tx"><b>One-time set-up</b><span class="hint">Clean edit listens to songs on this computer. It needs its listening engine and word model the first time: about ${mb + 5} MB for ${model() === 'better' ? 'Better' : 'Standard'} listening.</span></div><button class="pri" id="ceGo">Set up now</button></div>`;
  const g = $('ceGo'); if (g) g.onclick = doSetup;
}
async function doSetup() {
  setup = { what: 'engine', pct: 0 }; drawSetup();
  const r = await WG.cleanSetup(model());
  if (r.ok) { ST = r.status; setup = null; drawSetup(); pump(); }
  else { setup = { err: r.error }; drawSetup(); }
}
WG.on('clean-setup', (d) => { if (setup && !setup.err && d.what !== 'ready') { setup = d; drawSetup(); } });

// ---------- queue ----------
let mid0 = 0; const mk = (m) => ({ id: ++mid0, s: m.s, e: m.e, word: m.word || 'word', fx: m.fx || opt('cleanFx', 'reverse-voice'), auto: !!m.auto });
async function add(paths) {
  paths = (paths || []).filter((f) => f && /\.(mp3|wav|m4a|aac|flac|ogg|opus|wma)$/i.test(f)); if (!paths.length) return;
  for (const { file: f, edit } of await WG.cleanPair(paths)) {
    if (SONGS.some((s) => s.file === f && s.state !== 'saved')) continue;
    SONGS.push({ id: ++sid, file: f, edit, name: f.split(/[\\/]/).pop(), state: 'wait', pct: 0, words: null, marks: [] });
  }
  SEL.page('ce'); drawList(); pump();
}
async function pump() {
  if (busy) return;
  const s = SONGS.find((x) => x.state === 'wait' && (x.edit || ready())); 
  if (!s) { if (SONGS.some((x) => x.state === 'wait')) { drawSetup(); if (!setup) $('ceSetup').scrollIntoView({ block: 'center' }); } return; }
  busy = true; s.state = 'listen'; s.pct = 0; s.phase = s.edit ? 'compare' : 'prepare'; drawList();
  await processSong(s);
  busy = false;
  if (s.state === 'review' && opt('cleanAuto', false)) await saveSong(s, true);
  drawList(); if (cur === s) drawEd();
  pump();
}
/** Radio edit first (finds the exact spots), then listening (names the words, learns new ones). */
async function processSong(s) {
  const keep = s.marks.filter((m) => !m.auto);
  if (s.edit) {
    s.phase = 'compare'; drawRow(s);
    const c = await WG.cleanCompare({ id: s.id, file: s.file, edit: s.edit });
    if (!c.ok) { s.state = 'fail'; s.err = c.error; return; }
    s.radio = { n: c.marks.length, match: c.match, offset: c.offset, skipped: c.skipped };
    s.marks = keep.concat(c.marks.map(mk));
  }
  if (ready() && !s.words) {
    s.phase = 'prepare'; s.pct = 0; drawRow(s);
    const r = await WG.cleanScan({ id: s.id, file: s.file, model: model(), words: list(), skip: skip() });
    if (r.ok) s.words = r.words;
    else if (r.cancelled) { s.state = 'stop'; return; }
    else if (!s.edit) { s.state = 'fail'; s.err = r.error; return; }
  }
  if (s.words) {
    const auto = (await WG.cleanFlag({ words: s.words, list: list(), skip: skip() })).map(mk);
    if (s.edit) learn(s, auto); else s.marks = keep.concat(auto);
  }
  s.marks.sort((a, b) => a.s - b.s); s.state = 'review';
}
/** Compare what the listener found with the radio edit: name each spot, count hits, and suggest new words. */
function learn(s, auto) {
  const over = (a, b) => a.s < b.e && a.e > b.s;
  const radio = s.marks.filter((m) => m.auto);
  let caught = 0; const sugg = new Set();
  for (const m of radio) {
    const ws = s.words.filter((w) => over(w, m));
    if (ws.length) m.word = ws.map((w) => w.w).join(' ');
    if (auto.some((a) => over(a, m))) caught++;
    else for (const w of ws) { const t = w.w.toLowerCase().replace(/[^a-z']/g, ''); if (t.length >= 3) sugg.add(t); }
  }
  s.radio.caught = caught; s.radio.extra = auto.filter((a) => !radio.some((m) => over(a, m))).length;
  const have = new Set(list().map((x) => x.toLowerCase()));
  s.suggest = [...sugg].filter((w) => !have.has(w)).slice(0, 12);
}
WG.on('clean-progress', (d) => { const s = SONGS.find((x) => x.id === d.id); if (!s) return; s.pct = d.pct; s.phase = d.phase; drawRow(s); });
function status(s) {
  if (s.state === 'wait') return 'Waiting its turn';
  if (s.state === 'listen') return s.phase === 'compare' ? 'Comparing with the radio edit…' : s.phase === 'prepare' ? 'Getting the song ready…' : `Listening for curse words <b>${Math.floor(s.pct || 0)}%</b>`;
  if (s.state === 'review') return `<b>${s.marks.length} word${s.marks.length === 1 ? '' : 's'} marked</b>${s.radio ? ' from the radio edit' : ''} · ready to review and save`;
  if (s.state === 'saving') return 'Saving the clean version…';
  if (s.state === 'saved') return `Saved: ${esc((s.out || '').split(/[\\/]/).pop())} · ${s.marks.length} word${s.marks.length === 1 ? '' : 's'} cleaned`;
  if (s.state === 'stop') return 'Stopped';
  return 'Problem: ' + esc(s.err || 'unknown');
}
function rowHtml(s) {
  const pc = s.state === 'listen' ? Math.floor(s.pct || 0) + '%' : s.state === 'saved' ? '✔' : s.state === 'fail' ? '!' : s.state === 'review' ? s.marks.length : '';
  const btns = s.state === 'listen' ? `<button data-a="stop">Stop</button>` : s.state === 'wait' ? `<button data-a="rm">Remove</button>`
    : s.state === 'review' ? `<button class="pri" data-a="save">Save clean</button><button data-a="rev">Review</button>${s.edit ? '' : '<button data-a="radio">Add radio edit</button>'}`
    : s.state === 'saved' ? `<button data-a="show">Show</button><button data-a="rev">Review</button>`
    : s.state === 'saving' ? '' : `<button data-a="again">Try again</button><button data-a="rev">Mark by hand</button>`;
  return `<div class="job ce${s.state === 'saved' ? ' done' : s.state === 'fail' ? ' fail' : ''}${cur === s ? ' sel' : ''}" id="ce${s.id}" data-id="${s.id}"><div class="ph0">♫</div><div class="tx"><div class="t1" title="${esc(s.file)}">${esc(s.name)}</div>${s.edit ? `<div class="t2" title="${esc(s.edit)}">Radio edit: ${esc(s.edit.split(/[\\/]/).pop())}</div>` : ''}<div class="t2"><span>${status(s)}</span></div><div class="bar"><i style="width:${s.state === 'listen' ? s.pct || 0 : s.state === 'wait' ? 0 : 100}%"></i></div></div><div class="pct">${pc}</div><div class="acts">${btns}</div></div>`;
}
function drawList() {
  $('ceList').innerHTML = SONGS.length ? SONGS.map(rowHtml).join('') : '<div class="empty">Songs you add show up here. Each one is listened to in turn, then you can review the marked words or save straight away.</div>';
  const n = SONGS.filter((s) => s.state === 'listen' || s.state === 'wait').length; $('ceCnt').textContent = n; $('ceCnt').classList.toggle('hide', !n);
}
function drawRow(s) { const el = $('ce' + s.id); if (el) el.outerHTML = rowHtml(s); else drawList(); }
$('ceList').onclick = async (e) => {
  const b = e.target.closest('button'), row = e.target.closest('.job'); if (!row) return;
  const s = SONGS.find((x) => x.id === +row.dataset.id); if (!s) return;
  const a = b ? b.dataset.a : 'rev';
  if (a === 'stop') WG.cleanCancel(s.id);
  else if (a === 'rm') { SONGS.splice(SONGS.indexOf(s), 1); drawList(); }
  else if (a === 'save') saveSong(s);
  else if (a === 'show') WG.showFile(s.out);
  else if (a === 'again') { s.state = 'wait'; s.err = ''; drawList(); pump(); }
  else if (a === 'radio') { const f = await WG.cleanPickOne(); if (!f) return; s.edit = f; s.state = 'wait'; drawList(); pump(); }
  else if (a === 'rev' && s.state !== 'wait' && s.state !== 'listen') open(s);
};
$('ceClr').onclick = () => { SONGS = SONGS.filter((s) => s.state !== 'saved' || s === cur); drawList(); };
$('ceDrop').onclick = async () => add(await WG.cleanPick());
$('ceDrop').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('ceDrop').click(); } };

async function saveSong(s, quiet) {
  s.state = 'saving'; drawRow(s);
  const folder = opt('cleanWhere', 'next') === 'folder' ? (S().folder + (/\\/.test(S().folder) ? '\\' : '/') + 'Clean edits') : '';
  const r = await WG.cleanSave({ file: s.file, marks: s.marks.map(({ s: a, e, fx }) => ({ s: a, e, fx })), folder });
  if (r.ok) { s.state = 'saved'; s.out = r.out; } else { s.state = 'review'; if (!quiet) alert('The clean version could not be saved: ' + r.error); }
  drawRow(s); if (cur === s) drawEd();
}

// ---------- review editor ----------
async function open(s) {
  stopAudio(); cur = s; selMark = null; hist = []; prevFor = ''; mode = 'clean';
  drawList(); $('ceEd').classList.remove('hide');
  $('ceEd').innerHTML = `<div class="empty">Opening ${esc(s.name)}…</div>`; $('ceEd').scrollIntoView({ block: 'start', behavior: 'smooth' });
  if (!s.peaks) { const r = await WG.cleanLoad(s.file); if (cur !== s) return; if (!r.ok) { $('ceEd').innerHTML = `<div class="empty">${esc(r.error)}</div>`; return; } s.peaks = r.peaks; s.dur = r.dur; }
  view = { s: 0, d: Math.min(s.dur, 30) };
  const first = s.marks[0]; if (first) view.s = Math.max(0, Math.min(s.dur - view.d, first.s - 5));
  drawEd();
}
function radioNote(s) {
  const r = s.radio;
  let t = `<b>Radio edit:</b> ${r.n} edited spot${r.n === 1 ? '' : 's'} found (lined up ${Math.abs(r.offset).toFixed(2)} s apart, ${r.match}% the same).`;
  if (r.caught != null) t += ` Listening alone would have caught ${r.caught} of them${r.extra ? `, plus ${r.extra} it marked that the radio edit left in` : ''}.`;
  if (r.skipped) t += ` ${r.skipped} long stretch${r.skipped === 1 ? '' : 'es'} didn't line up (a different intro or re-recorded part) and ${r.skipped === 1 ? 'was' : 'were'} left alone.`;
  const sg = (s.suggest || []).length ? `<div class="sugg">Words heard at edited spots that aren't on your list: ${s.suggest.map((w) => `<button data-add="${esc(w)}">+ ${esc(w)}</button>`).join('')}</div>` : '';
  return `<div class="note info" style="margin:0 0 12px">${t}${sg}</div>`;
}
function edHtml(s) {
  const opts = (v) => Object.entries(FXN).map(([k, l]) => `<option value="${k}"${k === v ? ' selected' : ''}>${l}</option>`).join('');
  const rows = s.marks.length ? s.marks.map((m) => `<tr data-m="${m.id}"${m.id === selMark ? ' class="sel"' : ''}><td><input data-k="word" value="${esc(m.word)}" aria-label="Word"></td><td class="t">${fmt(m.s)}–${fmt(m.e)}</td><td><select data-k="fx" aria-label="Clean with">${opts(m.fx)}</select></td><td><span class="acts"><button data-a="hear">Hear</button><button data-a="del" aria-label="Remove mark">✕</button></span></td></tr>`).join('')
    : '<tr><td colspan="4" class="hint" style="padding:12px 6px">No words marked. Drag across the waveform where you hear one, or double-click a word below.</td></tr>';
  return `<div class="ed-top"><h2>${esc(s.name)}</h2><button id="edClose">Close</button></div>
${s.radio ? radioNote(s) : ''}
<div class="trans"><button class="pri" id="edPlay">Play</button><div class="tg"><button data-l="orig" class="${mode === 'orig' ? 'on' : ''}">Original</button><button data-l="clean" class="${mode === 'clean' ? 'on' : ''}">Clean</button></div>
<span class="time" id="edTime">0:00.0 / ${fmt(s.dur)}</span><button id="edMark" title="Shortcut: M">Mark here</button><button id="edUndo">Undo</button></div>
<div class="wavebox" id="edWave"><canvas id="edCv"></canvas></div>
<div class="wnav"><button id="edZo" aria-label="Zoom out">−</button><input type="range" id="edPos" min="0" max="1000" value="0" aria-label="Move along the song"><button id="edZi" aria-label="Zoom in">+</button></div>
<div class="hint">Drag across the waveform to mark a word you hear. Click to move the playhead. Space plays and pauses; M marks half a second at the playhead.</div>
${s.words && s.words.length ? `<div class="chipsw" id="edWords">${s.words.map((w, i) => `<button data-i="${i}" class="${covered(w) ? 'f' : ''}">${esc(w.w)}</button>`).join('')}</div><div class="hint">Words it heard. Click one to hear it; double-click to mark or unmark it.</div>` : ''}
<table class="mk"><thead><tr><th>Word</th><th>Time</th><th>Clean with</th><th></th></tr></thead><tbody id="edMk">${rows}</tbody></table>
<div class="savebar"><button class="pri" id="edSave">${s.state === 'saved' ? 'Save again' : 'Save clean version'}</button>${s.out ? `<button id="edShow">Show saved file</button>` : ''}<span class="hint">${s.marks.length} word${s.marks.length === 1 ? '' : 's'} will be cleaned.</span></div>`;
}
const covered = (w) => cur && cur.marks.some((m) => m.s < w.e && m.e > w.s);
function drawEd() {
  const s = cur; if (!s || !s.peaks) return;
  $('ceEd').innerHTML = edHtml(s); bindEd(); syncPos(); draw(); tick();
}
function changed() { prevFor = ''; const s = cur; if (s.state === 'saved') s.state = 'review'; s.marks.sort((a, b) => a.s - b.s); drawEd(); drawRow(s); }
function snap() { hist.push(JSON.stringify(cur.marks)); if (hist.length > 80) hist.shift(); }
function addMark(a, b, word) {
  snap(); const w = word || wordAt(a, b);
  const m = mk({ s: Math.max(0, a), e: Math.min(cur.dur, b), word: w }); cur.marks.push(m); selMark = m.id; changed();
}
function wordAt(a, b) { let best = null, o = 0; for (const w of cur.words || []) { const v = Math.min(b, w.e) - Math.max(a, w.s); if (v > o) { o = v; best = w; } } return best ? best.w : 'word'; }
function bindEd() {
  $('edClose').onclick = () => { stopAudio(); cur = null; $('ceEd').classList.add('hide'); drawList(); };
  $('edPlay').onclick = () => (audio && !audio.paused ? pause() : play(cur.head || 0));
  document.querySelectorAll('#ceEd .tg button').forEach((b) => b.onclick = () => setMode(b.dataset.l));
  $('edMark').onclick = () => { const t = curTime(); addMark(t - 0.1, t + 0.4); };
  $('edUndo').onclick = () => { if (!hist.length) return; cur.marks = JSON.parse(hist.pop()); changed(); };
  $('edZi').onclick = () => zoom(0.5); $('edZo').onclick = () => zoom(2);
  $('edPos').oninput = (e) => { view.s = (cur.dur - view.d) * e.target.value / 1000; draw(); };
  $('edSave').onclick = () => saveSong(cur);
  if ($('edShow')) $('edShow').onclick = () => WG.showFile(cur.out);
  document.querySelectorAll('#ceEd .sugg button').forEach((b) => b.onclick = () => {
    const w = b.dataset.add; if (!list().map((x) => x.toLowerCase()).includes(w)) { $('ceWords').value = ($('ceWords').value.trim() + '\n' + w).trim(); setOpt('cleanWords', list()); }
    cur.suggest = cur.suggest.filter((x) => x !== w); b.remove(); $('ceWordsMsg').textContent = `Added "${w}" to your words.`;
  });
  const wd = $('edWords');
  if (wd) {
    wd.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; const w = cur.words[+b.dataset.i]; center(w.s); play(Math.max(0, w.s - 1), w.e + 1); };
    wd.ondblclick = (e) => { const b = e.target.closest('button'); if (!b) return; const w = cur.words[+b.dataset.i]; const i = cur.marks.findIndex((m) => m.s < w.e && m.e > w.s);
      if (i >= 0) { snap(); cur.marks.splice(i, 1); changed(); } else addMark(w.s - 0.04, w.e + 0.04, w.w); };
  }
  const tb = $('edMk');
  tb.onchange = (e) => { const tr = e.target.closest('tr[data-m]'); if (!tr) return; const m = cur.marks.find((x) => x.id === +tr.dataset.m); snap(); m[e.target.dataset.k] = e.target.value; if (e.target.dataset.k === 'word') { m.auto = false; drawRow(cur); return; } changed(); };
  tb.onclick = (e) => { const tr = e.target.closest('tr[data-m]'); if (!tr) return; const m = cur.marks.find((x) => x.id === +tr.dataset.m); const a = e.target.dataset.a;
    if (a === 'del') { snap(); cur.marks = cur.marks.filter((x) => x !== m); changed(); }
    else if (a === 'hear') { selMark = m.id; setMode('clean', true); center(m.s); play(Math.max(0, m.s - 1.5), m.e + 1.5); }
    else if (!e.target.matches('input,select')) { selMark = m.id; center(m.s); cur.head = m.s; draw(); tick(); tb.querySelectorAll('tr').forEach((r) => r.classList.toggle('sel', +r.dataset.m === m.id)); } };
  const box = $('edWave');
  box.onpointerdown = (e) => { box.setPointerCapture(e.pointerId); const t = tAt(e); drag = { t0: t, t1: t, x0: e.clientX, moved: false }; };
  box.onpointermove = (e) => { if (!drag) return; drag.t1 = tAt(e); if (Math.abs(e.clientX - drag.x0) > 5) drag.moved = true; if (drag.moved) draw(); };
  box.onpointerup = () => { if (!drag) return; const d = drag; drag = null;
    if (!d.moved) { const hit = cur.marks.find((m) => d.t0 >= m.s && d.t0 <= m.e); selMark = hit ? hit.id : null; seek(d.t0); return; }
    addMark(Math.min(d.t0, d.t1), Math.max(d.t0, d.t1)); };
  box.onwheel = (e) => { if (!e.ctrlKey && Math.abs(e.deltaX) < Math.abs(e.deltaY)) { e.preventDefault(); view.s = Math.max(0, Math.min(cur.dur - view.d, view.s + Math.sign(e.deltaY) * view.d * 0.15)); syncPos(); draw(); } };
}
function tAt(e) { const r = $('edWave').getBoundingClientRect(); return Math.max(0, Math.min(cur.dur, view.s + (e.clientX - r.left) / r.width * view.d)); }
function syncPos() { const r = cur.dur - view.d; const p = $('edPos'); if (p) { p.value = r > 0 ? view.s / r * 1000 : 0; p.disabled = r <= 0.01; } }
function zoom(f) { const c = curTime(), d = Math.max(3, Math.min(cur.dur, view.d * f)); view.d = d; view.s = Math.max(0, Math.min(cur.dur - d, c - d / 2)); syncPos(); draw(); }
function center(t) { if (t < view.s + 1 || t > view.s + view.d - 1) { view.s = Math.max(0, Math.min(cur.dur - view.d, t - view.d / 3)); syncPos(); } }

// ---------- playback ----------
const curTime = () => (audio && cur && audio.dataset.song == cur.id ? audio.currentTime : (cur && cur.head) || 0);
async function src() {
  if (mode === 'orig') return SEL.fileUrl(cur.file);
  const key = JSON.stringify(cur.marks.map((m) => [m.s, m.e, m.fx]));
  if (prevFor !== key || !prevPath) {
    $('edTime').textContent = 'Preparing the clean version…';
    const r = await WG.cleanPreview({ file: cur.file, marks: cur.marks.map(({ s, e, fx }) => ({ s, e, fx })) });
    if (!r.ok) { alert('The clean version could not be prepared: ' + r.error); return null; }
    prevPath = r.path; prevFor = key;
  }
  return SEL.fileUrl(prevPath);
}
async function play(t, until) {
  if (!cur) return; const s = cur; const url = await src(); if (!url || cur !== s) return;
  if (!audio || audio.dataset.url !== url) { stopAudio(); audio = new Audio(url); audio.dataset.url = url; audio.dataset.song = s.id; audio.onended = () => { s.head = 0; tick(); draw(); }; }
  const go = () => { audio.currentTime = Math.min(t, (s.dur || 1) - 0.05); stopAt = until || null; audio.play().catch(() => {}); loop(); };
  if (audio.readyState >= 1) go(); else audio.addEventListener('loadedmetadata', go, { once: true });
}
function pause() { if (audio) { cur.head = audio.currentTime; audio.pause(); } tick(); }
function stopAudio() { if (audio) { audio.pause(); audio = null; } cancelAnimationFrame(raf); }
function seek(t) { cur.head = t; if (audio && !audio.paused) audio.currentTime = t; draw(); tick(); }
async function setMode(m, quiet) {
  if (mode === m) return; const playing = audio && !audio.paused, t = curTime(); mode = m;
  document.querySelectorAll('#ceEd .tg button').forEach((b) => b.classList.toggle('on', b.dataset.l === m));
  if (playing && !quiet) play(t); else if (audio) { audio.pause(); audio = null; }
}
function loop() {
  cancelAnimationFrame(raf);
  const f = () => { if (!audio || audio.paused || !cur) { tick(); return; }
    const t = audio.currentTime; cur.head = t;
    if (stopAt && t >= stopAt) { audio.pause(); stopAt = null; tick(); draw(); return; }
    if (t > view.s + view.d * 0.92 || t < view.s) { view.s = Math.max(0, Math.min(cur.dur - view.d, t - view.d * 0.1)); syncPos(); }
    draw(); tick(); raf = requestAnimationFrame(f); };
  raf = requestAnimationFrame(f);
}
function tick() { const el = $('edTime'); if (el && cur) el.textContent = fmt(curTime()) + ' / ' + fmt(cur.dur); const b = $('edPlay'); if (b) b.textContent = audio && !audio.paused ? 'Pause' : 'Play'; }

// ---------- waveform ----------
function draw() {
  const cv = $('edCv'), box = $('edWave'); if (!cv || !cur || !cur.peaks) return;
  const r = window.devicePixelRatio || 1, W = box.clientWidth, H = box.clientHeight; if (!W) return;
  if (cv.width !== Math.round(W * r)) { cv.width = Math.round(W * r); cv.height = Math.round(H * r); }
  const g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, W, H);
  const top = 20, bot = 20, midY = top + (H - top - bot) / 2, amp = (H - top - bot) / 2 - 2, x = (t) => (t - view.s) / view.d * W;
  g.font = '11px Segoe UI, sans-serif'; g.fillStyle = '#8e9bbd';
  const step = [1, 2, 5, 10, 15, 30, 60].find((v) => v >= view.d / (W / 80)) || 120;
  for (let t = Math.ceil(view.s / step) * step; t < view.s + view.d; t += step) { const X = x(t); g.fillRect(X, top - 5, 1, 5); g.fillText(fmt(t).replace(/\.\d$/, ''), X + 3, top - 7); }
  for (const m of cur.marks) { const a = x(m.s), b = x(m.e); if (b < 0 || a > W) continue; g.fillStyle = '#ffc21a'; g.globalAlpha = m.id === selMark ? 0.55 : 0.3; g.fillRect(a, top, Math.max(2, b - a), H - top - bot); g.globalAlpha = 1; g.fillRect(a, top, Math.max(2, b - a), 3); }
  const P = cur.peaks, rate = P.rate; g.fillStyle = '#22d36b';
  for (let px = 0; px < W; px++) {
    const a = Math.floor((view.s + px / W * view.d) * rate), b = Math.max(a + 1, Math.floor((view.s + (px + 1) / W * view.d) * rate));
    let mn = 0, mx = 0; for (let i = a; i < b && i < P.mn.length; i++) { if (P.mn[i] < mn) mn = P.mn[i]; if (P.mx[i] > mx) mx = P.mx[i]; }
    g.fillRect(px, midY - mx * amp, 1, Math.max(1, (mx - mn) * amp));
  }
  let last = -1e9;
  for (const w of cur.words || []) { const X = x(w.s); if (X < -40 || X > W || X < last + 6) continue; const f = covered(w); g.font = (f ? 'bold ' : '') + '12px Segoe UI, sans-serif'; g.fillStyle = f ? '#ffc21a' : '#8e9bbd'; g.fillText(w.w, X, H - 6); last = X + g.measureText(w.w).width; }
  if (drag && drag.moved) { const a = x(Math.min(drag.t0, drag.t1)), b = x(Math.max(drag.t0, drag.t1)); g.strokeStyle = '#ffc21a'; g.lineWidth = 2; g.setLineDash([5, 4]); g.strokeRect(a, top + 1, b - a, H - top - bot - 2); g.setLineDash([]); }
  g.fillStyle = '#ffffff'; g.fillRect(Math.round(x(curTime())) - 1, 0, 2, H);
}
new ResizeObserver(() => draw()).observe($('ceEd'));
document.addEventListener('keydown', (e) => {
  if ($('p-ce').classList.contains('hide') || !cur || e.target.matches('input,textarea,select')) return;
  if (e.key === ' ') { e.preventDefault(); $('edPlay').click(); }
  else if (e.key === 'm' || e.key === 'M') $('edMark').click();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); $('edUndo').click(); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && selMark) { snap(); cur.marks = cur.marks.filter((m) => m.id !== selMark); selMark = null; changed(); }
});

// ---------- start ----------
(async () => {
  for (let i = 0; i < 50 && !S().folder; i++) await new Promise((r) => setTimeout(r, 100));   // wait for settings to load
  DEF = await WG.cleanDefaults(); ST = await WG.cleanStatus();
  $('ceWords').value = (opt('cleanWords', null) || DEF).join('\n'); $('ceSkip').value = (opt('cleanSkip', []) || []).join('\n');
  drawOpts(); drawSetup(); drawList();
})();
window.CleanUI = { add, get songs() { return SONGS; } };
}
