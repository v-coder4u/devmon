// The scan worker: a separate thread with its own memory limit, so a file that makes the scanner hang or blow up
// takes down only this thread (server.js restarts it and notes the file), never DevMon itself.
'use strict';
const { parentPort, workerData } = require('worker_threads');
const E = require('./engine.js');
const { readAndScan } = require('./reader.js');

const B = E.bundled();
const skip = new Set((workerData?.exclusions || []).map((x) => `${x.sha256}|${x.rule}`));
const ctx = { rules: B.rules, hashes: B.hashes, excluded: (sha, rule) => skip.has(`${sha}|${rule}`) };

parentPort.on('message', (m) => {
  let result;
  try { result = readAndScan(m.file, { ctx, smart: m.smart, limits: workerData?.limits }); } catch (e) { result = { path: m.file, error: e.message }; }
  parentPort.postMessage({ id: m.id, result });
});
