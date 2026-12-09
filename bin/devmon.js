#!/usr/bin/env node
// devmon            start DevMon in the background (if needed) and open the dashboard
// devmon run        run the server in this terminal
// devmon install    start at login + menu-bar icon (+ optional Claude Code hooks)
// devmon uninstall  undo install
// devmon hooks      connect Claude Code (add --remove to disconnect)
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');

const APP = path.resolve(__dirname, '..');
const PORT = +process.env.PORT || 7777;
const URL = `http://localhost:${PORT}`;
const STATE = process.env.DEVMON_HOME || (fs.existsSync(path.join(APP, 'config.json')) ? APP : path.join(os.homedir(), '.devmon'));

if (process.platform !== 'darwin') { console.error('DevMon only runs on macOS for now.'); process.exit(1); }

const listening = () => new Promise((res) => {
  const s = net.connect(PORT, '127.0.0.1', () => { s.end(); res(true); });
  s.on('error', () => res(false));
});

// npx runs from a temporary cache that npm may delete, so anything that must last (login items, Claude hooks) uses a copy in ~/.devmon/app.
function persistentApp() {
  if (!APP.includes(`${path.sep}_npx${path.sep}`)) return APP;
  const dest = path.join(STATE, 'app');
  fs.rmSync(dest, { recursive: true, force: true });
  for (const f of ['server.js', 'index.html', 'install.sh', 'uninstall.sh', 'start.sh', 'package.json', 'bin', 'claude', 'menubar'])
    if (fs.existsSync(path.join(APP, f))) fs.cpSync(path.join(APP, f), path.join(dest, f), { recursive: true });
  console.log(`Copied DevMon to ${dest}`);
  return dest;
}

async function main() {
  const [cmd = 'start', ...args] = process.argv.slice(2);
  switch (cmd) {
    case 'start': {
      if (!(await listening())) {
        fs.mkdirSync(path.join(STATE, 'logs'), { recursive: true });
        const out = fs.openSync(path.join(STATE, 'logs', 'server.log'), 'a');
        spawn(process.execPath, [path.join(APP, 'server.js')], { detached: true, stdio: ['ignore', out, out] }).unref();
        for (let i = 0; i < 30 && !(await listening()); i++) await new Promise((r) => setTimeout(r, 200));
      }
      console.log(`DevMon → ${URL}`);
      spawn('open', [URL], { stdio: 'ignore' });
      break;
    }
    case 'run': require(path.join(APP, 'server.js')); break;
    case 'install': execFileSync('/bin/sh', [path.join(persistentApp(), 'install.sh')], { stdio: 'inherit' }); break;
    case 'uninstall': execFileSync('/bin/sh', [path.join(APP, 'uninstall.sh')], { stdio: 'inherit' }); break;
    case 'hooks': { const r = require(path.join(args.includes('--remove') ? APP : persistentApp(), 'claude', 'install-hooks.js'))(args.includes('--remove')); console.log(r.msg); process.exit(r.ok ? 0 : 1); }
    default:
      console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 6).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
