// "Recent Claude sessions": what is read from transcript files, and that unchanged files are not read again.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir, loadServer } = require('./helpers');

const projects = tempDir('projects');
process.env.CLAUDE_PROJECTS = projects;
const server = loadServer('sessions');

const dir = path.join(projects, '-Users-me-code-shop');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'abc-123.jsonl');
const prompt = (text) => JSON.stringify({ type: 'user', cwd: '/Users/me/code/shop', message: { role: 'user', content: text } }) + '\n';
const toolOutput = (bytes) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x'.repeat(bytes) }] } }) + '\n';
const reply = (text) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }) + '\n';
const one = () => server.sessions(true).find((s) => s.id === 'abc-123');

test('reads the folder, first and last typed prompt, and builds a resume command', () => {
  fs.writeFileSync(file, prompt('add a checkout page') + reply('ok') + prompt('now write tests for it') + reply('done'));
  const s = one();
  assert.equal(s.cwd, '/Users/me/code/shop');
  assert.equal(s.first, 'add a checkout page');
  assert.equal(s.last, 'now write tests for it');
  assert.equal(s.cmd, "cd '/Users/me/code/shop' && claude --resume abc-123"); // single quotes: nothing in a folder name runs
});

test('a file that grew is searched only in its new part, skipping huge tool output', () => {
  fs.appendFileSync(file, prompt('fix the failing test') + toolOutput(2 * 2 ** 20) + reply('fixed'));
  assert.equal(one().last, 'fix the failing test');
  // growth with no new typed prompt keeps the last one we had
  fs.appendFileSync(file, toolOutput(100 * 1024) + reply('more'));
  assert.equal(one().last, 'fix the failing test');
});

test('an unchanged file is not read again', () => {
  one();
  const readSync = fs.readSync; let reads = 0;
  fs.readSync = (...a) => { reads++; return readSync(...a); };
  try { one(); } finally { fs.readSync = readSync; }
  assert.equal(reads, 0);
});
