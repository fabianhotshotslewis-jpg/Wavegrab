// WAVEGRAB starter: runs the newest downloaded version of the app if there is one,
// otherwise the copy that came with the installer. Updates arrive as plain files from GitHub,
// so the app updates itself without a new installer.
const { app } = require('electron');
const path = require('path'), fs = require('fs');
const Module = require('module');

// downloaded code still uses the libraries that came with the installer (ffmpeg etc.)
process.env.NODE_PATH = [path.join(__dirname, 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
Module._initPaths();

const builtIn = __dirname;
const ver = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || '0'; } catch (e) { return '0'; } };
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };

function pick() {
  const root = path.join(app.getPath('userData'), 'app-update');
  const bad = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'bad.json'), 'utf8')); } catch (e) { return []; } })();
  let best = builtIn, bestV = ver(builtIn);
  try {
    for (const d of fs.readdirSync(root)) {
      const dir = path.join(root, d);
      if (!fs.existsSync(path.join(dir, 'main.js')) || !fs.existsSync(path.join(dir, '.complete'))) continue;
      const v = ver(dir);
      if (!bad.includes(v) && newer(v, bestV)) { best = dir; bestV = v; }
    }
  } catch (e) {}
  return { dir: best, version: bestV, root, bad };
}

const p = pick();
global.WG_BOOT = { appDir: p.dir, builtIn, version: p.version, updateRoot: p.root };
try {
  require(path.join(p.dir, 'main.js'));
} catch (e) {
  // a downloaded version failed to start: remember it and use the installed copy
  if (p.dir !== builtIn) {
    try { fs.mkdirSync(p.root, { recursive: true }); fs.writeFileSync(path.join(p.root, 'bad.json'), JSON.stringify([...p.bad, p.version])); } catch (x) {}
    global.WG_BOOT = { appDir: builtIn, builtIn, version: ver(builtIn), updateRoot: p.root };
    require(path.join(builtIn, 'main.js'));
  } else throw e;
}
