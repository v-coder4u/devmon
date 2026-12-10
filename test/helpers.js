// Shared setup: every test file loads server.js against its own throwaway settings folder,
// so tests never read or change a real DevMon install or an agent's settings (~/.claude, ~/.codex, ~/.gemini).
const fs = require('fs');
const os = require('os');
const path = require('path');

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `devmon-${name}-`));
}

function loadServer(name, config) {
  const dir = tempDir(name);
  if (config) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  process.env.DEVMON_HOME = dir;
  process.env.PORT = process.env.PORT || '7777'; // fixed, so saving a new port never restarts the test process
  process.env.CLAUDE_SETTINGS = path.join(dir, 'claude-settings.json');
  process.env.CODEX_HOOKS = path.join(dir, 'codex', 'hooks.json');
  process.env.GEMINI_SETTINGS = path.join(dir, 'gemini', 'settings.json');
  process.env.CLAUDE_PROJECTS = process.env.CLAUDE_PROJECTS || path.join(dir, 'claude-projects');
  // the disk map scans and trashes inside these, never the real home folder
  if (!process.env.DEVMON_DISK_HOME) { process.env.DEVMON_DISK_HOME = path.join(dir, 'disk-home'); fs.mkdirSync(process.env.DEVMON_DISK_HOME, { recursive: true }); }
  process.env.DEVMON_TRASH = process.env.DEVMON_TRASH || path.join(process.env.DEVMON_DISK_HOME, '.Trash');
  if (!process.env.DEVMON_SEC_HOME) { process.env.DEVMON_SEC_HOME = path.join(path.dirname(dir), path.basename(dir) + '-sechome'); fs.mkdirSync(process.env.DEVMON_SEC_HOME, { recursive: true }); } // the security scan never reads the real home
  return require('../server.js');
}

// a made-up snapshot with just the fields the guard and status line read
function fakeSnapshot({ freePct = 50, minutesLeft = null, total = 16 * 2 ** 30 } = {}) {
  return {
    t: Date.now(),
    mem: { total, used: total * (1 - freePct / 100), freePct },
    forecast: { minutesLeft, availSlopeMbMin: minutesLeft ? -100 : 0 },
    claude: [], services: [], detected: [], groups: [], orphans: [],
  };
}

module.exports = { tempDir, loadServer, fakeSnapshot, ROOT: path.resolve(__dirname, '..') };
