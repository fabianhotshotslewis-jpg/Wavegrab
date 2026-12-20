// Clean edit: listens to a song, finds the curse words, and makes a clean (radio) version.
// The listening engine (whisper.cpp) and its word model are downloaded the first time they are used,
// the same way the download engine is, so no new installer is needed.
const fs = require('fs'), path = require('path'), os = require('os'), zlib = require('zlib');
const { spawn } = require('child_process');
const WIN = process.platform === 'win32';

const MODELS = {
  standard: { file: 'ggml-base.en.bin', mb: 142 },
  better: { file: 'ggml-small.en.bin', mb: 466 },
};
// pinned: newer releases stopped including the Windows build; tried in order
const BIN_URLS = ['v1.8.4', 'v1.8.0', 'v1.7.6'].map((v) => `https://github.com/ggml-org/whisper.cpp/releases/download/${v}/whisper-bin-x64.zip`);
const MODEL_URL = (f) => 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/' + f;

const DEFAULT_WORDS = ['*claat', '*clot', '*clart', '*klaat', '*claht', 'rass', 'raas', 'bumbo', 'bombo', 'bumba', 'bumbu', '*pussy*', 'punani', 'battyman', 'battybwoy', 'chichiman', '*fuck*', 'shit', 'bitch*', 'nigga'];

let ROOT = null;
function init(userData) { ROOT = path.join(userData, 'engine', 'clean'); }
const binDir = () => path.join(ROOT, 'bin');
const modelPath = (m) => path.join(ROOT, 'models', (MODELS[m] || MODELS.standard).file);

function findExe(dir, depth = 0) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return null; }
  const names = WIN ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli', 'main', 'whisper-cli.exe'];
  for (const n of names) { const f = list.find((x) => x.isFile() && x.name.toLowerCase() === n); if (f) return path.join(dir, f.name); }
  if (depth < 4) for (const x of list) if (x.isDirectory()) { const r = findExe(path.join(dir, x.name), depth + 1); if (r) return r; }
  return null;
}
function exePath() { if (process.env.WG_WHISPER) return process.env.WG_WHISPER; return findExe(binDir()); }
function status() {
  const m = {}; for (const k of Object.keys(MODELS)) { try { m[k] = fs.statSync(modelPath(k)).size > MODELS[k].mb * 0.9e6; } catch (e) { m[k] = false; } }
  return { engine: !!exePath(), models: m, sizes: { standard: MODELS.standard.mb, better: MODELS.better.mb } };
}

/** Download a file to disk with progress, without holding it all in memory. */
async function download(url, dest, onPct) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'SELECTA' } });
  if (!r.ok) throw new Error('Download failed: HTTP ' + r.status);
  const total = Number(r.headers.get('content-length')) || 0; let got = 0;
  const part = dest + '.part', out = fs.createWriteStream(part);
  const reader = r.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
      if (total && onPct) onPct(got / total * 100);
    }
  } finally { await new Promise((res) => out.end(res)); }
  if (total && got < total) throw new Error('Download was cut short. Try again.');
  fs.renameSync(part, dest);
}

/** Small zip reader (stored and deflated files), so no extra tools are needed. */
function unzip(zipFile, outDir) {
  const b = fs.readFileSync(zipFile);
  let e = b.length - 22; while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Not a zip file');
  const n = b.readUInt16LE(e + 10); let p = b.readUInt32LE(e + 16); let count = 0;
  for (let i = 0; i < n; i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip file');
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), nlen = b.readUInt16LE(p + 28), xlen = b.readUInt16LE(p + 30), clen = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42);
    const name = b.slice(p + 46, p + 46 + nlen).toString('utf8').replace(/\\/g, '/');
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    const safe = name.split('/').filter((s) => s && s !== '.' && s !== '..').join(path.sep);
    if (!safe) continue;
    const lh = off, data0 = lh + 30 + b.readUInt16LE(lh + 26) + b.readUInt16LE(lh + 28);
    const raw = b.slice(data0, data0 + csize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) continue;
    const dest = path.join(outDir, safe); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, data); count++;
  }
  return count;
}

/** Make sure the listening engine and the chosen word model are on this computer. */
async function ensure(model, onStatus) {
  if (!exePath()) {
    onStatus({ what: 'engine', pct: 0 });
    const zip = path.join(ROOT, 'whisper.zip');
    let lastErr = null;
    for (const url of BIN_URLS) {
      try { await download(url, zip, (pct) => onStatus({ what: 'engine', pct })); lastErr = null; break; }
      catch (e) { lastErr = e; }
    }
    if (lastErr) throw new Error('The listening engine could not be downloaded (' + lastErr.message + '). Check the internet connection and try again.');
    fs.rmSync(binDir(), { recursive: true, force: true });
    unzip(zip, binDir()); try { fs.unlinkSync(zip); } catch (e) {}
    if (!exePath()) throw new Error('The listening engine could not be unpacked.');
    if (!WIN) try { fs.chmodSync(exePath(), 0o755); } catch (e) {}
  }
  const mp = modelPath(model);
  if (!status().models[model in MODELS ? model : 'standard']) {
    onStatus({ what: 'model', pct: 0 });
    try { await download(MODEL_URL((MODELS[model] || MODELS.standard).file), mp, (pct) => onStatus({ what: 'model', pct })); }
    catch (e) { throw new Error('The word model could not be downloaded from Hugging Face (' + e.message + '). Check the internet connection and try again.'); }
  }
  onStatus({ what: 'ready', pct: 100 });
  return status();
}

// ---------- matching curse words, patois spellings included ----------
const letters = (w) => String(w).toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
/** A rough "sound" of a word: spelling differences like claat / clot / clart / klaat come out the same. */
function sound(w) {
  let s = letters(w).replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/[cq]/g, 'k').replace(/z/g, 's').replace(/x/g, 'ks');
  s = s.replace(/r(?=[^aeiou]|$)/g, '');
  s = s.replace(/(.)\1+/g, '$1');
  return (s[0] || '') + s.slice(1).replace(/[aeiouyhw]/g, '');
}
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function rules(list) {
  return list.map((t) => String(t).trim()).filter(Boolean).map((t) => {
    const wild = t.includes('*'), core = t.replace(/\*/g, ''), L = letters(core), S = sound(core);
    const lead = t.startsWith('*'), tail = t.endsWith('*');
    return { t, wild, lead, tail, L, S };
  }).filter((r) => r.L.length >= 2);
}
function matches(cand, r) {
  const L = letters(cand); if (!L) return false;
  const S = sound(cand);
  if (r.wild) {
    if (r.L.length >= 3 && L.includes(r.L)) return r.lead || L.startsWith(r.L);
    if (r.S.length >= 3 && S.includes(r.S)) return r.lead || S.startsWith(r.S);
    return false;
  }
  if (L === r.L) return true;
  if (r.S.length >= 3) { if (S === r.S) return true; if (r.S.length >= 4 && lev(S, r.S) <= 1 && Math.abs(L.length - r.L.length) <= 2) return true; }
  return false;
}
/** words: [{w,s,e}] → marks for every word (or run of up to three words) that matches the list. */
function flag(words, list, skip) {
  const R = rules(list && list.length ? list : DEFAULT_WORDS), never = new Set((skip || []).map(letters).filter(Boolean));
  const marks = [], used = new Set();
  for (let i = 0; i < words.length; i++) {
    if (used.has(i)) continue;
    for (const span of [1, 2, 3]) {
      if (i + span > words.length) break;
      const grp = words.slice(i, i + span);
      if (span > 1 && grp[span - 1].s - grp[span - 2].e > 0.35) break;
      if (span > 1 && grp.slice(1).some((x) => !never.has(letters(x.w)) && R.some((r) => matches(x.w, r)))) break;   // the curse word is on its own: mark just that word
      const cand = grp.map((x) => x.w).join('');
      if (never.has(letters(cand)) || (span === 1 && never.has(letters(grp[0].w)))) continue;
      const hit = R.find((r) => matches(cand, r));
      if (hit) {
        if (span > 1 && R.some((r) => matches(grp[0].w, r))) break;
        let first = grp[0], label = grp.map((x) => x.w).join(' ');
        // a bare ending like "clot" or "claat": its first half ("ras", "blood", "bumbo") is the word just before it
        const prev = words[i - 1];
        if (span === 1 && hit.lead && (letters(grp[0].w) === hit.L || sound(grp[0].w) === hit.S) && prev && !used.has(i - 1) && grp[0].s - prev.e < 0.35) {
          first = prev; label = prev.w + ' ' + label; used.add(i - 1);
          const last = marks[marks.length - 1]; if (last && last.e > prev.s) marks.pop();
        }
        marks.push({ s: Math.max(0, first.s - 0.04), e: grp[span - 1].e + 0.04, word: label, rule: hit.t, auto: true });
        for (let k = 0; k < span; k++) used.add(i + k);
        break;
      }
    }
  }
  return marks;
}

// ---------- audio ----------
function ffmpegRun(ff, args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn(ff, args, { windowsHide: true }); let err = '';
    const out = [];
    p.stdout.on('data', (b) => out.push(b));
    p.stderr.on('data', (b) => { if (err.length < 200000) err += b; });
    p.on('error', reject);
    p.on('close', (code) => code === 0 ? resolve({ out: Buffer.concat(out), err }) : reject(new Error((err.trim().split('\n').pop() || 'ffmpeg failed').slice(0, 200))));
    if (input) { p.stdin.on('error', () => {}); const CH = 1 << 20; let o = 0; const pump = () => { while (o < input.length) { const ok = p.stdin.write(input.subarray(o, o + CH)); o += CH; if (!ok) { p.stdin.once('drain', pump); return; } } p.stdin.end(); }; pump(); }
  });
}
const SR = 44100;
let cache = null;
/** Decode a song to stereo floats (kept for the one song being worked on). */
async function decode(ff, file) {
  const st = fs.statSync(file);
  if (cache && cache.file === file && cache.mtime === st.mtimeMs) return cache;
  const r = await ffmpegRun(ff, ['-hide_banner', '-i', file, '-vn', '-f', 'f32le', '-acodec', 'pcm_f32le', '-ac', '2', '-ar', String(SR), 'pipe:1']);
  const buf = r.out, n = Math.floor(buf.length / 8);
  const f = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + n * 8));
  const L = new Float32Array(n), Rr = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = f[2 * i]; Rr[i] = f[2 * i + 1]; }
  const tm = r.err.match(/^\s{4}title\s*:\s*(.+)$/mi), am = r.err.match(/^\s{4}artist\s*:\s*(.+)$/mi);
  cache = { file, mtime: st.mtimeMs, L, R: Rr, n, dur: n / SR, title: tm ? tm[1].trim() : '', artist: am ? am[1].trim() : '' };
  return cache;
}
/** Loudness outline for drawing: min and max every 10 ms. */
function peaks(d) {
  const step = SR / 100, m = Math.ceil(d.n / step), mn = new Array(m), mx = new Array(m);
  for (let k = 0; k < m; k++) {
    let a = 0, b = 0; const e = Math.min(d.n, (k + 1) * step);
    for (let i = k * step; i < e; i += 2) { const v = (d.L[i] + d.R[i]) * 0.5; if (v < a) a = v; if (v > b) b = v; }
    mn[k] = Math.round(a * 1000) / 1000; mx[k] = Math.round(b * 1000) / 1000;
  }
  return { mn, mx, rate: 100 };
}

// filters for "voice only": the voice band of the middle of the stereo picture, with no delay
function biquad(type, fc) {
  const w = 2 * Math.PI * fc / SR, c = Math.cos(w), s = Math.sin(w), al = s / (2 * Math.SQRT1_2);
  let b0, b1, b2; const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; } else { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
const HP = biquad('hp', 180), LP = biquad('lp', 6500);
function run(co, x) { const [b0, b1, b2, a1, a2] = co, y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; } return y; }
const rev = (x) => x.slice().reverse();
const zeroPhase = (x) => rev(run(LP, rev(run(LP, rev(run(HP, rev(run(HP, x))))))));

const FX = ['reverse-voice', 'mute-voice', 'reverse', 'mute', 'bleep'];
/** Apply every mark to copies of the song's channels. */
function render(d, marks, from = 0, to = d.n) {
  const L = d.L.slice(from, to), R = d.R.slice(from, to), n = L.length, F = Math.round(SR * 0.012);
  for (const m of marks) {
    const fx = FX.includes(m.fx) ? m.fx : 'reverse-voice';
    const a = Math.max(0, Math.round(m.s * SR) - from), b = Math.min(n, Math.round(m.e * SR) - from);
    if (b - a < 8) continue;
    const g = (i) => Math.max(0, Math.min(1, (i - a + F) / F, (b + F - i) / F));   // smooth in and out
    if (fx === 'reverse-voice' || fx === 'mute-voice') {
      const p0 = Math.max(0, a - F - 2048), p1 = Math.min(n, b + F + 2048), mid = new Float32Array(p1 - p0);
      for (let i = p0; i < p1; i++) mid[i - p0] = (L[i] + R[i]) * 0.5;
      const v = zeroPhase(mid);
      for (let i = Math.max(0, a - F); i < Math.min(n, b + F); i++) {
        const w = g(i); if (!w) continue;
        const cur = v[i - p0];
        let nv = 0;
        if (fx === 'reverse-voice') { const j = b - 1 - (i - a); nv = j >= a && j < b ? v[j - p0] : cur; }
        const dlt = w * (nv - cur); L[i] += dlt; R[i] += dlt;
      }
    } else if (fx === 'reverse') {
      const sl = L.slice(a, b).reverse(), sr = R.slice(a, b).reverse();
      for (let i = Math.max(0, a - F); i < Math.min(n, b + F); i++) { const w = g(i), k = i - a; if (k >= 0 && k < b - a) { L[i] = L[i] * (1 - w) + sl[k] * w; R[i] = R[i] * (1 - w) + sr[k] * w; } }
    } else {
      for (let i = Math.max(0, a - F); i < Math.min(n, b + F); i++) {
        const w = g(i); L[i] *= 1 - w; R[i] *= 1 - w;
        if (fx === 'bleep' && i >= a && i < b) { const t = 0.2 * w * Math.sin(2 * Math.PI * 1000 * (i - a) / SR); L[i] += t; R[i] += t; }
      }
    }
  }
  return { L, R };
}
function wav16(L, R) {
  const n = L.length, b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(L[i] * 32767))), 44 + 4 * i); b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(R[i] * 32767))), 46 + 4 * i); }
  return b;
}
const tmpDir = () => { const d = path.join(os.tmpdir(), 'selecta-clean'); fs.mkdirSync(d, { recursive: true }); return d; };
/** Write the clean version to a temporary WAV for listening in the app. */
async function preview(ff, file, marks) {
  const d = await decode(ff, file); const { L, R } = render(d, marks);
  for (const f of fs.readdirSync(tmpDir())) { try { fs.unlinkSync(path.join(tmpDir(), f)); } catch (e) {} }
  const out = path.join(tmpDir(), 'preview-' + Date.now() + '.wav'); fs.writeFileSync(out, wav16(L, R)); return out;
}
function uniquePath(p) { if (!fs.existsSync(p)) return p; const ext = path.extname(p), base = p.slice(0, -ext.length); for (let i = 2; i < 1000; i++) { const c = `${base} ${i}${ext}`; if (!fs.existsSync(c)) return c; } return p; }
/** Save the clean version next to the song (or in a chosen folder), keeping its details and cover art. */
async function save(ff, file, marks, o = {}) {
  const d = await decode(ff, file); const { L, R } = render(d, marks);
  const pcm = Buffer.alloc(d.n * 8);
  for (let i = 0; i < d.n; i++) { pcm.writeFloatLE(L[i], 8 * i); pcm.writeFloatLE(R[i], 8 * i + 4); }
  const ext = path.extname(file).toLowerCase(), fmt = ext === '.wav' ? 'wav' : ext === '.m4a' ? 'm4a' : 'mp3';
  const dir = o.folder || path.dirname(file); fs.mkdirSync(dir, { recursive: true });
  const name = path.basename(file, path.extname(file)).replace(/\s*\((clean|radio edit)\)\s*$/i, '');
  const out = uniquePath(path.join(dir, `${name} (Clean).${fmt}`));
  const build = (art) => {
    const a = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', 'pipe:0', '-i', file, '-map', '0:a'];
    if (art && fmt !== 'wav') a.push('-map', '1:v?', '-c:v', 'copy', '-disposition:v', 'attached_pic');
    a.push('-map_metadata', '1');
    if (fmt !== 'wav') a.push('-metadata', 'title=' + (d.title || name) + ' (Clean)');
    if (fmt === 'mp3') a.push('-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3');
    else if (fmt === 'm4a') a.push('-c:a', 'aac', '-b:a', '256k');
    else a.push('-c:a', 'pcm_s16le');
    a.push(out); return a;
  };
  try { await ffmpegRun(ff, build(true), pcm); }
  catch (e) { await ffmpegRun(ff, build(false), pcm); }   // cover art trouble: save without it
  return out;
}


// ---------- compare with an official radio edit ----------
async function voiceTrack(ff, file, rate) {
  const r = await ffmpegRun(ff, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-af', 'aformat=channel_layouts=stereo,pan=mono|c0=0.5*c0+0.5*c1,highpass=f=180,lowpass=f=6500', '-ac', '1', '-ar', String(rate), '-f', 'f32le', 'pipe:1']);
  const n = Math.floor(r.out.length / 4); return new Float32Array(r.out.buffer.slice(r.out.byteOffset, r.out.byteOffset + n * 4));
}
/** Line the radio edit up with the song and find where the two differ: those are the edited words.
 *  Returns marks on the song's timeline, how far the edit is shifted, and how well the two matched. */
async function compare(ff, file, edit, onPct) {
  const RATE = 16000, FR = 320;   // 20 ms frames
  onPct(5); const a = await voiceTrack(ff, file, RATE);
  onPct(25); const b = await voiceTrack(ff, edit, RATE);
  onPct(45);
  // 1. rough line-up from where sounds start (works even if one version has a longer intro)
  const env = (x) => { const n = Math.floor(x.length / FR), e = new Float32Array(n); let prev = 0; for (let k = 0; k < n; k++) { let s = 0; for (let i = k * FR; i < (k + 1) * FR; i++) s += x[i] * x[i]; const l = Math.log(Math.sqrt(s / FR) + 1e-4); e[k] = Math.max(0, l - prev); prev = l; } return e; };
  const ea = env(a), eb = env(b), maxLag = Math.min(1500, Math.max(ea.length, eb.length));   // up to 30 s apart
  let bestLag = 0, best = -1;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let s = 0; const i0 = Math.max(0, -lag), i1 = Math.min(ea.length, eb.length - lag);
    for (let i = i0; i < i1; i++) s += ea[i] * eb[i + lag];
    if (s > best) { best = s; bestLag = lag; }
  }
  onPct(65);
  // 2. exact line-up to the sample, using a few loud stretches
  const loud = []; for (let k = 0; k + 100 < ea.length; k += 100) { let s = 0; for (let i = k * FR; i < (k + 100) * FR && i < a.length; i++) s += a[i] * a[i]; loud.push([s, k]); }
  loud.sort((x, y) => y[0] - x[0]);
  const lags = [];
  for (const [, k] of loud.slice(0, 5)) {
    const s0 = k * FR, len = RATE * 2; let bl = 0, bc = -Infinity;
    for (let d = bestLag * FR - FR; d <= bestLag * FR + FR; d++) {
      let c = 0; const o = s0 + d; if (o < 0 || o + len > b.length || s0 + len > a.length) continue;
      for (let i = 0; i < len; i += 2) c += a[s0 + i] * b[o + i];
      if (c > bc) { bc = c; bl = d; }
    }
    lags.push(bl);
  }
  lags.sort((x, y) => x - y); const lag = lags.length ? lags[Math.floor(lags.length / 2)] : bestLag * FR;
  onPct(80);
  // 3. frame by frame: where the voice differs
  const nf = Math.floor(a.length / FR), corr = new Float32Array(nf), ra = new Float32Array(nf), rb = new Float32Array(nf), ok = new Uint8Array(nf);
  for (let k = 0; k < nf; k++) {
    const p = k * FR, q = p + lag; if (q < 0 || q + FR > b.length) continue;
    let xx = 0, yy = 0, xy = 0; for (let i = 0; i < FR; i++) { const x = a[p + i], y = b[q + i]; xx += x * x; yy += y * y; xy += x * y; }
    ra[k] = xx; rb[k] = yy; corr[k] = xy / (Math.sqrt(xx * yy) + 1e-12); ok[k] = 1;
  }
  const loudA = [...ra].filter((v, k) => ok[k] && v > 0).sort((x, y) => x - y);
  const floor = loudA.length ? loudA[Math.floor(loudA.length * 0.5)] * 0.08 : 0;   // quieter than this is treated as silence
  const gains = []; for (let k = 0; k < nf; k++) if (ok[k] && ra[k] > floor && corr[k] > 0.9) gains.push(rb[k] / ra[k]);
  gains.sort((x, y) => x - y); const g = gains.length ? gains[Math.floor(gains.length / 2)] : 1;
  const flag = new Uint8Array(nf); let voiced = 0, matched = 0;
  for (let k = 0; k < nf; k++) {
    if (!ok[k] || ra[k] <= floor) continue; voiced++;
    if (corr[k] > 0.8) matched++;
    if (corr[k] < 0.55 || rb[k] / (ra[k] * g) < 0.2) flag[k] = 1;
  }
  const match = voiced ? matched / voiced : 0;
  if (match < 0.45) throw new Error("These two don't sound like the same recording, so they can't be lined up. Check that the radio edit is the same version of the song.");
  // 4. join flagged frames into words; long stretches mean the versions differ there (different intro, re-recorded line)
  const marks = []; let skipped = 0;
  for (let k = 0; k < nf;) {
    if (!flag[k]) { k++; continue; }
    let e = k; while (e + 1 < nf && (flag[e + 1] || (e + 7 < nf && flag.subarray(e + 1, e + 7).some(Boolean)))) e++;
    const len = (e - k + 1) * FR / RATE;
    if (len >= 0.08 && len <= 3) marks.push({ s: Math.max(0, k * FR / RATE - 0.04), e: (e + 1) * FR / RATE + 0.04, word: 'radio edit', auto: true, radio: true });
    else if (len > 3) skipped++;
    k = e + 1;
  }
  onPct(100);
  return { marks, offset: lag / RATE, match: Math.round(match * 100), skipped };
}
/** Pair "Song.mp3" with "Song (Radio Edit).mp3" when both are added together. */
const EDIT_RX = /[\s\-_]*[\(\[]?\s*(radio\s*edit|radio\s*version|radio|clean\s*(version|edit)?|edited)\s*[\)\]]?/i;
function pairUp(files) {
  const base = (f) => path.basename(f, path.extname(f)).replace(EDIT_RX, '').replace(/[\(\[]\s*(dirty|explicit|original|raw)\s*[\)\]]/i, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const isEdit = (f) => EDIT_RX.test(path.basename(f, path.extname(f)));
  const songs = [], used = new Set();
  for (const f of files) if (!isEdit(f)) {
    const ed = files.find((x) => x !== f && !used.has(x) && isEdit(x) && base(x) === base(f));
    if (ed) used.add(ed);
    songs.push({ file: f, edit: ed || null });
  }
  for (const f of files) if (isEdit(f) && !used.has(f)) songs.push({ file: f, edit: null });
  return songs;
}

// ---------- listening ----------
const procs = new Map();
/** Listen to a song and return its words with times. */
async function transcribe(ff, file, o, onPct, id) {
  const exe = exePath(); if (!exe) throw new Error('The listening engine is not set up yet.');
  const model = modelPath(o.model); if (!fs.existsSync(model)) throw new Error('The word model is not downloaded yet.');
  const base = path.join(tmpDir(), 'listen-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7));
  const wav = base + '.wav';
  onPct(0, 'prepare');
  // voice-focused copy: the middle of the stereo picture, voice band, evened out, 16 kHz mono
  await ffmpegRun(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-af', 'aformat=channel_layouts=stereo,pan=mono|c0=0.5*c0+0.5*c1,highpass=f=120,lowpass=f=7000,dynaudnorm=f=150:g=15', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
  const words = (o.words || DEFAULT_WORDS).map((w) => w.replace(/\*/g, '')).filter((w) => w.length > 2);
  const prompt = ('Jamaican dancehall and reggae song in patois. ' + [...new Set(words)].slice(0, 30).join(', ') + '.').slice(0, 400);
  const threads = Math.max(2, Math.min(8, (os.cpus() || []).length - 1));
  const args = ['-m', model, '-f', wav, '-l', 'en', '-ojf', '-of', base, '-ml', '1', '-sow', '-pp', '-mc', '0', '-t', String(threads), '--prompt', prompt];
  const res = await new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe) });
    if (id != null) procs.set(id, p);
    try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) {}   // keeps the computer responsive
    let err = '';
    const feed = (b) => { const t = b.toString(); if (err.length < 200000) err += t; const m = t.match(/progress\s*=\s*(\d+)%/g); if (m) onPct(+m[m.length - 1].match(/(\d+)/)[1], 'listen'); };
    p.stderr.on('data', feed); p.stdout.on('data', () => {});
    p.on('error', (e) => reject(e));
    p.on('close', (code) => {
      if (id != null) procs.delete(id);
      if (p.killed) return reject(Object.assign(new Error('Stopped'), { cancelled: true }));
      if (code === 0) return resolve();
      if (code === 3221225781 || code === -1073741515) return reject(new Error('The listening engine needs the Microsoft Visual C++ Redistributable (free from microsoft.com). Install it, then try again.'));
      reject(new Error((err.trim().split('\n').filter((l) => /error|fail/i.test(l)).pop() || 'The listening engine stopped with code ' + code).slice(0, 200)));
    });
  }).finally(() => { try { fs.unlinkSync(wav); } catch (e) {} });
  let j; try { j = JSON.parse(fs.readFileSync(base + '.json', 'utf8')); } finally { try { fs.unlinkSync(base + '.json'); } catch (e) {} }
  return parseWords(j);
}
/** Turn the engine's JSON into a word list. */
function parseWords(j) {
  const out = [];
  for (const seg of (j && j.transcription) || []) {
    const t = String(seg.text || '').trim();
    if (!t || /^[\[(♪*].*[\])♪*]$/.test(t)) continue;
    const s = seg.offsets ? seg.offsets.from / 1000 : 0, e = seg.offsets ? seg.offsets.to / 1000 : s + 0.3;
    // a segment can still hold a few words: share its time out by length
    const parts = t.split(/\s+/).filter(Boolean), tot = parts.reduce((a, w) => a + w.length, 0) || 1; let at = s;
    for (const w of parts) { const d = (e - s) * w.length / tot; const clean = w.replace(/^[^\w']+|[^\w']+$/g, ''); if (clean) out.push({ w: clean, s: at, e: Math.max(at + 0.05, at + d) }); at += d; }
  }
  return out;
}
function cancel(id) { const p = procs.get(id); if (p) { try { p.kill(); } catch (e) {} } }

module.exports = { compare, pairUp, init, status, ensure, transcribe, parseWords, flag, decode, peaks, preview, save, cancel, unzip, sound, DEFAULT_WORDS, FX, render };
