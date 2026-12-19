// WAVEGRAB self-update: checks GitHub for a newer version of the app files,
// downloads and checks them, and has them ready for the next start.
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const REPO = 'fabianhotshotslewis-jpg/Wavegrab';
const BASE = process.env.WG_UPDATE_BASE || `https://raw.githubusercontent.com/${REPO}/main/app/`;

const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };

async function get(url, asJson) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), 30000);
  try {
    const r = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now(), { signal: c.signal, headers: { 'User-Agent': 'WAVEGRAB', 'Cache-Control': 'no-cache' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return asJson ? await r.json() : Buffer.from(await r.arrayBuffer());
  } finally { clearTimeout(t); }
}

/** Returns { ready, version } when a newer version has been downloaded, { latest: true } when up to date. */
async function check(boot) {
  const m = await get(BASE + 'manifest.json', true);
  if (!m || !m.version || !m.files) throw new Error('No update information');
  if (!newer(m.version, boot.version)) return { latest: true, version: boot.version };
  if (m.minShell && newer(m.minShell, require(path.join(boot.builtIn, 'package.json')).version)) return { needInstaller: true, version: m.version };
  const dir = path.join(boot.updateRoot, m.version);
  if (fs.existsSync(path.join(dir, '.complete'))) return { ready: true, version: m.version };
  const tmp = dir + '.part';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const [name, sha] of Object.entries(m.files)) {
    if (!/^[\w.-]+$/.test(name)) throw new Error('Bad file name');
    const data = await get(BASE + name);
    if (crypto.createHash('sha256').update(data).digest('hex') !== sha) throw new Error('Download check failed for ' + name);
    fs.writeFileSync(path.join(tmp, name), data);
  }
  fs.writeFileSync(path.join(tmp, '.complete'), m.version);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  // keep just this version and the one running
  try { for (const d of fs.readdirSync(boot.updateRoot)) { const full = path.join(boot.updateRoot, d); if (full !== dir && full !== boot.appDir && d !== 'bad.json') fs.rmSync(full, { recursive: true, force: true }); } } catch (e) {}
  return { ready: true, version: m.version, notes: m.notes || '' };
}

module.exports = { check, REPO };
