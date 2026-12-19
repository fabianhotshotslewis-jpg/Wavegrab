// Runs the song sorter in the background so the WAVEGRAB window never freezes.
const { parentPort, workerData } = require('worker_threads');
const sorter = require('./sorter');
let stop = false;
parentPort.on('message', (m) => { if (m === 'cancel') stop = true; });
sorter.scan(workerData.ff, workerData.paths,
  (done, total, stage) => parentPort.postMessage({ type: 'progress', done, total, stage }),
  () => stop)
  .then((r) => parentPort.postMessage({ type: 'done', result: r }))
  .catch((e) => parentPort.postMessage({ type: 'done', result: { error: String(e && e.message || e) } }));
