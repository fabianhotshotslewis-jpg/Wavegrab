const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, Notification } = require('electron');
const path = require('path'); const fs = require('fs'); const { spawn } = require('child_process');
const WIN = process.platform === 'win32';
const splitter = require('./split');
const sorter = require('./sorter');
const clean = require('./clean');
clean.init(app.getPath('userData'));
let win = null; const jobs = new Map();
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
const binDir = () => path.join(app.getPath('userData'), 'engine');
const ytdlpPath = () => process.env.WG_YTDLP || path.join(binDir(), WIN ? 'yt-dlp.exe' : 'yt-dlp');
function ffmpegPath() {
  const pkg = WIN ? '@ffmpeg-installer/win32-x64' : '@ffmpeg-installer/linux-x64';
  const exe = WIN ? 'ffmpeg.exe' : 'ffmpeg';
  const BASE_DIR = global.WG_BOOT ? global.WG_BOOT.builtIn : __dirname;   // libraries always come with the installer
  let p = path.join(BASE_DIR, 'node_modules', pkg, exe);
  p = p.replace('app.asar', 'app.asar.unpacked');
  return p;
}
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (e) { return {}; } }
function saveSettings(s) { try { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 1)); } catch (e) {} }

function run(args, onLine) {
  const cmd = process.env.WG_YTDLP_CMD ? process.env.WG_YTDLP_CMD.split(' ') : [ytdlpPath()];
  const p = spawn(cmd[0], [...cmd.slice(1), ...args], { windowsHide: true });
  let out = '', err = '';
  const feed = (buf, isErr) => { const t = buf.toString(); if (isErr) err += t; else out += t; if (onLine) t.split(/\r?\n|\r/).forEach((l) => l && onLine(l, isErr)); };
  p.stdout.on('data', (b) => feed(b, false)); p.stderr.on('data', (b) => feed(b, true));
  const done = new Promise((res) => p.on('close', (code) => res({ code, out, err })));
  p.on('error', (e) => { err += String(e.message || e); });
  return { proc: p, done };
}

async function ensureEngine(send) {
  if (process.env.WG_YTDLP_CMD) return true;
  const p = ytdlpPath();
  if (fs.existsSync(p) && fs.statSync(p).size > 1000000) return true;
  fs.mkdirSync(binDir(), { recursive: true });
  const url = WIN ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
  send('engine', { state: 'downloading', pct: 0 });
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error('Download engine failed: HTTP ' + r.status);
  const total = Number(r.headers.get('content-length')) || 0; let got = 0; const chunks = [];
  const reader = r.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(Buffer.from(value)); got += value.length; if (total) send('engine', { state: 'downloading', pct: Math.round(got / total * 100) }); }
  fs.writeFileSync(p + '.part', Buffer.concat(chunks)); fs.renameSync(p + '.part', p);
  if (!WIN) fs.chmodSync(p, 0o755);
  return true;
}

function create() {
  win = new BrowserWindow({ width: 980, height: 760, minWidth: 560, minHeight: 520, title: 'SELECTA', icon: path.join(__dirname, 'icon.png'), backgroundColor: '#1a0f2e',
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.js') } });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'index.html'), process.env.WG_TEST ? { hash: 'test' } : undefined);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  let last = clipboard.readText();
  setInterval(() => { try { const t = clipboard.readText().trim(); if (t !== last) { last = t; if (/^https?:\/\/\S+$/i.test(t) && win) win.webContents.send('clip', t); } } catch (e) {} }, 1200);
}
const send = (ch, d) => { if (win && !win.isDestroyed()) win.webContents.send(ch, d); };

ipcMain.handle('settings', () => { const s = loadSettings(); if (!s.folder) s.folder = path.join(app.getPath('music'), 'WAVEGRAB'); return s; });
ipcMain.handle('save-settings', (e, s) => { saveSettings(s); return true; });
ipcMain.handle('pick-folder', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('open-folder', (e, f) => { fs.mkdirSync(f, { recursive: true }); shell.openPath(f); });
ipcMain.handle('show-file', (e, f) => shell.showItemInFolder(f));
ipcMain.handle('engine', async () => { try { await ensureEngine(send); const r = await run(['--version']).done; return { ok: true, version: r.out.trim() }; } catch (e) { return { ok: false, error: String(e.message || e) }; } });
ipcMain.handle('update-engine', async () => { try { if (process.env.WG_YTDLP_CMD) return { ok: true, msg: 'Test mode' }; const r = await run(['-U']).done; return { ok: r.code === 0, msg: (r.out + r.err).trim().split('\n').pop() }; } catch (e) { return { ok: false, msg: String(e) }; } });
ipcMain.handle('info', async (e, url) => {
  await ensureEngine(send);
  const r = await run(['-J', '--flat-playlist', '--no-warnings', url]).done;
  if (r.code !== 0) return { ok: false, error: cleanErr(r.err) };
  try { const j = JSON.parse(r.out); const entries = Array.isArray(j.entries) ? j.entries.length : 0;
    return { ok: true, title: j.title || url, uploader: j.uploader || j.channel || j.playlist_uploader || '', duration: j.duration || 0, thumb: j.thumbnail || (j.thumbnails && j.thumbnails.length ? j.thumbnails[j.thumbnails.length - 1].url : ''), site: j.extractor_key || j.extractor || '', entries, downloadable: !!(j.formats || []).find((f) => f.format_id === 'download'), genre: j.genre || '', tags: (j.tags || []).slice(0, 15), long: (j.duration || 0) > 900 };
  } catch (er) { return { ok: false, error: 'Could not read the page details.' }; }
});
function cleanErr(t) { const l = String(t).split('\n').filter((x) => /ERROR/.test(x)).pop() || String(t).trim().split('\n').pop() || 'Unknown error'; return l.replace(/^ERROR:\s*/, '').replace(/\[[^\]]+\]\s*/, '').slice(0, 300); }
const genre = require('./genre');
app.whenReady().then(() => genre.initCache(path.join(app.getPath('userData'), 'genres.json')));
app.on('will-quit', () => genre.saveCache());

const CODEC = { mp3: (q) => ['-c:a', 'libmp3lame', '-b:a', (q || 320) + 'k', '-id3v2_version', '3'], m4a: () => ['-c:a', 'aac', '-b:a', '256k'], wav: () => ['-c:a', 'pcm_s16le'] };
const LOUD = 'loudnorm=I=-16:TP=-1.5:LRA=11';

/** One ffmpeg pass: format conversion, loudness and cover art together, with progress. */
function encode(id, src, out, o, onPct) {
  return new Promise((resolve) => {
    const fmt = o.fmt;
    const srcExt = path.extname(src).toLowerCase().slice(1);
    const same = srcExt === fmt && !o.loud;   // already the right format: just copy (fast)
    const args = ['-y', '-hide_banner', '-nostats', '-i', src];
    const art = o.cover && fs.existsSync(o.cover) && fmt !== 'wav';
    if (art) args.push('-i', o.cover);
    args.push('-map', '0:a:0');
    if (art) args.push('-map', '1:v:0', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic');
    else if (fmt !== 'wav' && !o._noArt && /^(mp3|m4a|flac|ogg|opus|wma|aac)$/.test(srcExt)) args.push('-map', '0:v?', '-c:v', 'copy', '-disposition:v', 'attached_pic');   // keep the cover of an audio file
    args.push('-map_metadata', '0');
    if (o.title && fmt !== 'wav') args.push('-metadata', 'title=' + o.title);
    if (o.artist && fmt !== 'wav') args.push('-metadata', 'artist=' + o.artist);
    if (same) args.push('-c:a', 'copy');
    else { args.push('-ar', '44100'); if (o.loud) args.push('-af', LOUD); args.push(...CODEC[fmt](o.quality)); }
    args.push('-progress', 'pipe:1', out);
    const p = spawn(ffmpegPath(), args, { windowsHide: true }); if (id != null) convProcs.set(id, p);
    let dur = 0, err = '';
    p.stderr.on('data', (b) => { const t = b.toString(); if (err.length < 100000) err += t; const m = t.match(/Duration: (\d+):(\d+):([\d.]+)/); if (m && !dur) dur = (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]); });
    p.stdout.on('data', (b) => { const m = b.toString().match(/out_time_(?:us|ms)=(\d+)/g); if (m && dur && onPct) { const us = +m[m.length - 1].split('=')[1]; onPct(Math.min(99.5, us / 1e6 / dur * 100)); } });
    p.on('close', (code) => {
      if (id != null) convProcs.delete(id);
      if (code === 0 && fs.existsSync(out) && fs.statSync(out).size > 1000) return resolve({ ok: true });
      try { if (fs.existsSync(out)) fs.unlinkSync(out); } catch (er) {}
      if (!o._noArt && fmt !== 'wav') return encode(id, src, out, { ...o, cover: null, _noArt: true }, onPct).then(resolve);   // cover trouble: try without it
      resolve(p.killed ? { ok: false, cancelled: true } : { ok: false, error: /does not contain any stream|matches no streams/i.test(err) ? 'This file has no sound track.' : (err.trim().split('\n').pop() || 'Conversion failed').slice(0, 200) });
    });
    p.on('error', (er) => resolve({ ok: false, error: String(er.message || er) }));
  });
}

/** List what's in a playlist/set, with any genre details the site gives. */
async function listEntries(url) {
  const r = await run(['-J', '--flat-playlist', '--no-warnings', url]).done;
  try { const j = JSON.parse(r.out); return (j.entries || []).map((x, i) => ({ i: i + 1, title: x.title || '', artist: x.uploader || x.channel || x.artist || '', genre: x.genre || '', tags: x.tags || [] })); } catch (e) { return []; }
}

/** Remove picture files a job left behind (cover art is kept inside the songs themselves). */
const IMG = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
function sweepArt(dirs, since) {
  let n = 0;
  for (const d of new Set(dirs.filter(Boolean))) {
    let list = []; try { list = fs.readdirSync(d); } catch (e) { continue; }
    for (const f of list) {
      if (!IMG.test(f)) continue;
      const full = path.join(d, f);
      try { if (fs.statSync(full).mtimeMs >= since - 2000) { fs.unlinkSync(full); n++; } } catch (e) {}
    }
  }
  return n;
}

ipcMain.handle('download', async (e, job) => {
  const jobStart = Date.now();
  const r0 = await downloadJob(e, job, jobStart);
  const s = job.opts || {};
  const dirs = [s.folder, ...(r0._dirs || [])];
  sweepArt(dirs, jobStart);
  delete r0._dirs;
  return r0;
});
async function downloadJob(e, job, jobStart) {
  await ensureEngine(send);
  const s = job.opts; fs.mkdirSync(s.folder, { recursive: true });
  const ff = ffmpegPath();
  const wanted = genre.terms(s.genre);
  const prog = (d) => send('progress', { id: job.id, ...d });
  const convert = s.format !== 'original';
  const fmt = s.format === 'm4a' ? 'm4a' : s.format === 'wav' ? 'wav' : 'mp3';

  // genre filter, before anything is downloaded
  let items = null, skippedBefore = 0;
  if (wanted.length) {
    prog({ phase: 'filter', text: 'Checking genres…' });
    if (s.playlist) {
      const list = await listEntries(job.url);
      if (list.length) {
        const keep = [];
        for (let k = 0; k < list.length; k++) {
          if (cancelled.has(job.id)) return { ok: false, cancelled: true };
          const x = list[k];
          prog({ phase: 'filter', text: `Checking genres: ${k + 1} of ${list.length}`, pct: (k + 1) / list.length * 100 });
          const c = await genre.check(x.title, { genre: x.genre, tags: x.tags, artist: x.artist }, wanted, s.unknownGenre);
          if (c.keep) keep.push(x.i);
        }
        skippedBefore = list.length - keep.length;
        if (!keep.length) return { ok: true, none: true, skipped: skippedBefore };
        items = keep;
      }
    } else if (job.info && !job.info.long) {
      const c = await genre.check(job.info.title || '', { genre: job.info.genre, tags: job.info.tags, artist: job.info.uploader }, wanted, s.unknownGenre);
      if (!c.keep) return { ok: true, none: true, skipped: 1, genre: c.genre };
    }
  }

  const args = [job.url, '--newline', '--progress', '--no-mtime', '--windows-filenames', '--no-warnings', '--no-colors', '--ffmpeg-location', ff,
    '-f', 'download/bestaudio/best', '-o', path.join(s.folder, s.playlist ? '%(playlist_title|Playlist)s/%(playlist_index)03d - %(title)s.%(ext)s' : '%(uploader|Unknown)s - %(title)s.%(ext)s'),
    '--progress-template', 'download:WGPROG %(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s',
    '--print', 'after_move:WGMETA %(.{chapters,description,uploader,title,genre,tags,artist})j', '--print', 'after_move:WGFILE %(filepath)s',
    '--embed-metadata', '-N', '8', '--retries', '10', '--fragment-retries', '10', '--socket-timeout', '20'];
  if (s.playlist) args.push('--yes-playlist'); else args.push('--no-playlist');
  if (items) args.push('--playlist-items', items.join(','));
  args.push('--no-write-playlist-metafiles');   // no playlist pictures or info files in the folder
  if (convert) args.push('--write-thumbnail', '--convert-thumbnails', 'jpg');
  else args.push('--embed-thumbnail');
  const files = [], metas = []; let pendingMeta = null, item = 0, items_n = items ? items.length : 0;
  const r = run(args, (line) => {
    let m;
    if ((m = line.match(/^WGMETA (.+)$/))) { try { pendingMeta = JSON.parse(m[1]); } catch (er) { pendingMeta = null; } return; }
    if ((m = line.match(/^WGPROG (.*)$/))) {
      const [got, tot, est, sp, eta, fi, fc] = m[1].split('|').map((x) => (x === 'NA' || x === 'None' || x === '' ? null : +x));
      const total = tot || est;
      let pct = total ? got / total * 100 : fc ? (fi || 0) / fc * 100 : null;
      if (pct != null) pct = Math.max(0, Math.min(100, pct));
      prog({ phase: 'download', pct, got, total, speed: sp, eta, item: items_n > 1 ? item || 1 : undefined, items: items_n > 1 ? items_n : undefined });
    } else if ((m = line.match(/^WGFILE (.+)$/))) { files.push(m[1].trim()); metas.push(pendingMeta); pendingMeta = null; prog({ file: m[1].trim() }); }
    else if ((m = line.match(/Downloading item (\d+) of (\d+)/))) { item = +m[1]; items_n = +m[2]; prog({ phase: 'download', pct: 0, item, items: items_n }); }
    else if (/Downloading webpage|Downloading info JSON|Downloading API JSON|Downloading m3u8|Downloading JSON/i.test(line)) prog({ phase: 'connect' });
  });
  jobs.set(job.id, r.proc);
  const res = await r.done; jobs.delete(job.id);
  const dirsSoFar = () => files.map((f) => path.dirname(f));
  if (r.proc.killed || cancelled.has(job.id)) { cancelled.delete(job.id); return { ok: false, cancelled: true, _dirs: dirsSoFar() }; }
  if (res.code !== 0 && !files.length) return { ok: false, error: cleanErr(res.err), _dirs: dirsSoFar() };

  // convert (one pass with loudness + cover), with progress
  const done = [];
  for (let k = 0; k < files.length; k++) {
    const f = files[k], meta = metas[k] || {};
    if (!convert) { if (s.loud) { prog({ phase: 'convert', text: 'Levelling loudness…', item: files.length > 1 ? k + 1 : undefined, items: files.length > 1 ? files.length : undefined }); try { await levelLoudness(f); } catch (er) {} } done.push(f); continue; }
    const base = f.slice(0, -path.extname(f).length);
    const cover = ['.jpg', '.jpeg', '.png', '.webp'].map((x) => base + x).find((x) => fs.existsSync(x));
    let out = base + '.' + fmt;
    if (path.resolve(out) === path.resolve(f)) out = base + '.wgtmp.' + fmt;
    const er = await encode(job.id, f, out, { fmt, quality: s.quality, loud: s.loud, cover, title: meta.title, artist: meta.artist || meta.uploader },
      (pct) => prog({ phase: 'convert', pct, item: files.length > 1 ? k + 1 : undefined, items: files.length > 1 ? files.length : undefined }));
    if (cancelled.has(job.id)) { cancelled.delete(job.id); return { ok: false, cancelled: true }; }
    if (cover) try { fs.unlinkSync(cover); } catch (x) {}
    if (er.ok) {
      if (out !== f) { try { fs.unlinkSync(f); } catch (x) {} }
      if (out.includes('.wgtmp.')) { const fin = out.replace('.wgtmp.', '.'); try { fs.renameSync(out, fin); out = fin; } catch (x) {} }
      done.push(out); prog({ file: out });
    } else done.push(f);
  }

  let split = null;
  if (s.split !== 'off') split = await splitAll(job.id, done, metas, s, wanted);
  else if (wanted.length && !s.playlist && job.info && job.info.long) { /* long mix kept whole */ }
  const kept = split ? split.tracks : done.length;
  try { new Notification({ title: 'SELECTA', body: (job.title || 'Download') + ' · ' + (split ? split.tracks + ' tracks' : 'saved') }).show(); } catch (er) {}
  return { ok: true, split, kept, skipped: skippedBefore + (split ? split.skipped : 0), partial: res.code !== 0, _dirs: [...files, ...done].map((f) => path.dirname(f)).concat(split && split.dir ? [split.dir] : []) };
}
const cancelled = new Set();

/** Split each saved file into its tracks when a tracklist, chapters (or silent gaps, if chosen) are found.
 *  With a genre filter, tracks of other genres are left out. */
async function splitAll(id, files, metas, s, wanted) {
  wanted = wanted || [];
  let total = 0, dir = null, firstTrack = null, skipped = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i]; if (!f || !fs.existsSync(f)) continue;
    send('progress', { id, phase: 'split', text: 'Looking for a tracklist…' });
    let found;
    try { found = await splitter.findTracks(ffmpegPath(), f, metas[i], s.split === 'gaps' ? 'gaps' : 'auto'); } catch (er) { continue; }
    if (!found.tracks) continue;
    const meta = metas[i] || {};
    let tracks = found.tracks;
    if (wanted.length) {
      const keep = [];
      for (let k = 0; k < tracks.length; k++) {
        send('progress', { id, phase: 'filter', text: `Checking genres: track ${k + 1} of ${tracks.length}`, pct: (k + 1) / tracks.length * 100 });
        const c = await genre.check(tracks[k].title, {}, wanted, s.unknownGenre);
        if (c.keep) keep.push(tracks[k]); else skipped++;
      }
      tracks = keep;
      if (!tracks.length) continue;
    }
    const r = await splitter.splitFile(ffmpegPath(), f, tracks, { album: meta.title || path.basename(f, path.extname(f)), albumArtist: meta.uploader || '' },
      (k, n) => send('progress', { id, phase: 'split', pct: k / n * 100, item: k, items: n }));
    if (!r.saved.length) continue;
    total += r.saved.length; dir = r.dir; if (!firstTrack) firstTrack = r.saved[0];
    if (s.keepFull === false && r.saved.length === tracks.length) { try { fs.unlinkSync(f); } catch (er) {} }
  }
  if (!total) return skipped ? { tracks: 0, skipped } : null;
  send('progress', { id, split: { tracks: total, dir, file: firstTrack } });
  return { tracks: total, dir, skipped };
}
function levelLoudness(file) {
  return new Promise((resolve) => {
    const ext = path.extname(file).toLowerCase();
    const codec = { '.mp3': ['-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3'], '.m4a': ['-c:a', 'aac', '-b:a', '256k'], '.wav': ['-c:a', 'pcm_s16le'], '.opus': ['-c:a', 'libopus', '-b:a', '160k'], '.ogg': ['-c:a', 'libvorbis', '-q:a', '7'], '.flac': ['-c:a', 'flac'] }[ext];
    if (!codec) return resolve(false);
    const tmp = file.slice(0, -ext.length) + '.wglevel' + ext;
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0:a', '-map', '0:v?', '-c:v', 'copy', '-map_metadata', '0', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '44100', ...codec];
    if (ext === '.mp3' || ext === '.m4a') args.push('-disposition:v', 'attached_pic');
    args.push(tmp);
    const p = spawn(ffmpegPath(), args, { windowsHide: true });
    p.on('close', (code) => { try { if (code === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 1000) { fs.renameSync(tmp, file); resolve(true); } else { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); resolve(false); } } catch (e) { resolve(false); } });
    p.on('error', () => resolve(false));
  });
}
ipcMain.handle('pick-files', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [
    { name: 'Video and audio', extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', 'm4v', '3gp', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', 'vob', 'ogv', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma', 'amr'] },
    { name: 'All files', extensions: ['*'] }] });
  return r.canceled ? [] : r.filePaths;
});
const convProcs = new Map();
function uniquePath(p) { if (!fs.existsSync(p)) return p; const ext = path.extname(p), base = p.slice(0, -ext.length); for (let i = 1; i < 1000; i++) { const c = `${base} (${i})${ext}`; if (!fs.existsSync(c)) return c; } return p; }
ipcMain.handle('convert', async (e, job) => {
  const s = job.opts; const src = job.file;
  if (!src || !fs.existsSync(src)) return { ok: false, error: 'The file could not be found.' };
  fs.mkdirSync(s.folder, { recursive: true });
  const fmt = s.format === 'm4a' ? 'm4a' : s.format === 'wav' ? 'wav' : 'mp3';
  const name = path.basename(src).replace(/\.[^.]+$/, '');
  const out = uniquePath(path.join(s.folder, name + '.' + fmt));
  const r = await encode(job.id, src, out, { fmt, quality: s.quality, loud: s.loud, title: fmt !== 'wav' ? name : '' }, (pct) => send('progress', { id: job.id, phase: 'convert', pct }));
  if (!r.ok) return r;
  send('progress', { id: job.id, file: out });
  let split = null;
  if (s.split !== 'off') {
    let meta = null;
    try { const pi = await splitter.probe(ffmpegPath(), src); meta = { chapters: pi.chapters, description: pi.description, title: name }; } catch (er) {}
    split = await splitAll(job.id, [out], [meta], s, genre.terms(s.genre));
  }
  try { new Notification({ title: 'SELECTA', body: 'Converted: ' + name + (split && split.tracks ? ' · ' + split.tracks + ' tracks' : '') }).show(); } catch (er) {}
  return { ok: true, split };
});
// ---------- song sorter ----------
let sortCancel = false;
ipcMain.handle('sort-pick', async () => { const r = await dialog.showOpenDialog(win, { title: 'Choose music folders', properties: ['openDirectory', 'multiSelections'] }); return r.canceled ? [] : r.filePaths; });
let sortWorker = null;
ipcMain.handle('sort-scan', async (e, paths) => {
  sortCancel = false;
  if (sortWorker) { try { sortWorker.terminate(); } catch (er) {} }
  const { Worker } = require('worker_threads');
  return new Promise((resolve) => {
    let last = 0;
    const w = sortWorker = new Worker(path.join(__dirname, 'sorter-worker.js'), { workerData: { ff: ffmpegPath(), paths } });
    w.on('message', (m) => {
      if (m.type === 'progress') { const now = Date.now(); if (now - last > 200 || m.done === m.total) { last = now; send('sort-progress', m); } }
      else if (m.type === 'done') { sortWorker = null; w.terminate(); const r = m.result || {};
        if (r.groups) { try { new Notification({ title: 'SELECTA: song check complete', body: r.groups.length ? `${r.groups.length} songs have copies. Open SELECTA to review and clean up.` : `All ${r.scanned} songs are different. Nothing to remove.` }).show(); } catch (er) {} }
        resolve(r); }
    });
    w.on('error', (er) => { sortWorker = null; resolve({ error: String(er.message || er) }); });
  });
});
ipcMain.handle('sort-cancel', () => { sortCancel = true; if (sortWorker) sortWorker.postMessage('cancel'); return true; });
ipcMain.handle('art-clean', async (e, folder) => {
  // move picture files in the music folder (and folders inside it) to the Recycle Bin
  let moved = 0, freed = 0;
  const walk = async (d, depth) => {
    let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (er) { return; }
    for (const x of list) {
      const full = path.join(d, x.name);
      if (x.isDirectory()) { if (depth < 8 && !x.name.startsWith('.')) await walk(full, depth + 1); }
      else if (IMG.test(x.name)) { let sz = 0; try { sz = fs.statSync(full).size; } catch (er) {} try { await shell.trashItem(full); moved++; freed += sz; } catch (er) {} }
    }
  };
  await walk(folder, 0);
  return { moved, freed };
});
ipcMain.handle('sort-remove', async (e, files) => {
  let removed = 0, freed = 0; const failed = [];
  for (const f of files) {
    let size = 0; try { size = fs.statSync(f).size; } catch (er) { continue; }
    try { await shell.trashItem(f); removed++; freed += size; } catch (er) { failed.push(path.basename(f)); }
  }
  return { removed, freed, failed };
});
ipcMain.handle('sort-arrange', async (e, { songs, base }) => ({ moved: sorter.arrange(songs.filter((x) => fs.existsSync(x.file)), base) }));
// ---------- clean edit ----------
ipcMain.handle('clean-status', () => clean.status());
ipcMain.handle('clean-defaults', () => clean.DEFAULT_WORDS);
ipcMain.handle('clean-setup', async (e, model) => { try { return { ok: true, status: await clean.ensure(model, (d) => send('clean-setup', d)) }; } catch (er) { return { ok: false, error: String(er.message || er) }; } });
ipcMain.handle('clean-pick', async () => { const r = await dialog.showOpenDialog(win, { title: 'Choose songs to clean', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Songs', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'] }] }); return r.canceled ? [] : r.filePaths; });
ipcMain.handle('clean-scan', async (e, j) => {
  try {
    const words = await clean.transcribe(ffmpegPath(), j.file, { model: j.model, words: j.words }, (pct, phase) => send('clean-progress', { id: j.id, pct, phase }), j.id);
    return { ok: true, words, marks: clean.flag(words, j.words, j.skip) };
  } catch (er) { return { ok: false, cancelled: !!er.cancelled, error: String(er.message || er) }; }
});
ipcMain.handle('clean-pair', (e, files) => clean.pairUp(files || []));
ipcMain.handle('clean-pick-one', async () => { const r = await dialog.showOpenDialog(win, { title: 'Choose the radio edit of this song', properties: ['openFile'], filters: [{ name: 'Songs', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'] }] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle('clean-compare', async (e, { id, file, edit }) => {
  try { const r = await clean.compare(ffmpegPath(), file, edit, (pct) => send('clean-progress', { id, pct, phase: 'compare' })); return { ok: true, ...r }; }
  catch (er) { return { ok: false, error: String(er.message || er) }; }
});
ipcMain.handle('clean-flag', (e, { words, list, skip }) => clean.flag(words || [], list, skip));
ipcMain.handle('clean-load', async (e, file) => { try { const d = await clean.decode(ffmpegPath(), file); return { ok: true, dur: d.dur, peaks: clean.peaks(d) }; } catch (er) { return { ok: false, error: 'This song could not be opened: ' + String(er.message || er) }; } });
ipcMain.handle('clean-preview', async (e, { file, marks }) => { try { return { ok: true, path: await clean.preview(ffmpegPath(), file, marks) }; } catch (er) { return { ok: false, error: String(er.message || er) }; } });
ipcMain.handle('clean-save', async (e, { file, marks, folder }) => {
  try { const out = await clean.save(ffmpegPath(), file, marks, { folder }); return { ok: true, out }; }
  catch (er) { return { ok: false, error: String(er.message || er) }; }
});
ipcMain.handle('clean-cancel', (e, id) => { clean.cancel(id); return true; });
ipcMain.handle('cancel', (e, id) => { cancelled.add(id); for (const p of [jobs.get(id), convProcs.get(id)]) if (p) { try { p.kill(); } catch (er) {} } return true; });

app.whenReady().then(create);

// ---------- self-update (new app files from GitHub, applied on restart) ----------
const BOOT = global.WG_BOOT || { appDir: __dirname, builtIn: __dirname, version: require('./package.json').version, updateRoot: path.join(app.getPath('userData'), 'app-update') };
const updater = require('./updater');
let upd = { state: 'idle', version: BOOT.version };
async function checkUpdate() {
  if (upd.state === 'checking' || upd.state === 'ready') return upd;
  upd = { state: 'checking', version: BOOT.version };
  try {
    const r = await updater.check(BOOT);
    upd = r.ready ? { state: 'ready', version: BOOT.version, next: r.version, notes: r.notes } : r.needInstaller ? { state: 'installer', version: BOOT.version, next: r.version } : { state: 'latest', version: BOOT.version };
  } catch (e) { upd = { state: 'error', version: BOOT.version, error: String(e.message || e) }; }
  send('update', upd);
  return upd;
}
app.whenReady().then(() => { setTimeout(checkUpdate, 8000); setInterval(checkUpdate, 6 * 3600 * 1000); });
ipcMain.handle('update-info', () => upd);
ipcMain.handle('update-check', () => { if (upd.state !== 'ready') upd.state = 'idle'; return checkUpdate(); });
ipcMain.handle('update-restart', () => { app.relaunch(); app.exit(0); });
app.on('window-all-closed', () => app.quit());
