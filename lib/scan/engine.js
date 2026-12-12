// The file scanner's pure core: given a file's bytes and name, say what it is and what is wrong with it.
// No I/O except loading the bundled rules once; nothing scanned is ever run, required or written anywhere.
// Providers, in order: hash (known-bad SHA-256), rules (YARA subset, lib/scan/yara.js), name tricks, archives
// (zip/gzip/tar, read in memory with limits, members scanned the same way). OS checks (code signature, the
// download mark, pkg contents) live in server.js behind test hooks.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Y = require('./yara.js');
const { typeOf } = require('./filetype.js');
const A = require('./archive.js');

const LIMITS = {
  // sized for an 8 GB Mac: one file in memory at a time, never more than about 200 MB for the worst archive
  maxRead: 32 << 20,     // bigger files are hashed in pieces; only their start goes to the rules
  maxRules: 8 << 20,     // rules look at the first 8 MB (script and stealer strings sit near the start)
  maxDepth: 3,           // archives inside archives
  maxMember: 32 << 20, maxTotal: 128 << 20, maxRatio: 100, maxMembers: 10000,
};

const SEV = ['info', 'low', 'medium', 'high', 'critical'];
const MAX_PER_RULE = 20;
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// the kind a rule's applies_to talks about
const LANG = { sh: 'shell', bash: 'shell', zsh: 'shell', dash: 'shell', ksh: 'shell', csh: 'shell', tcsh: 'shell', fish: 'shell',
  python: 'python', python2: 'python', python3: 'python', node: 'node', deno: 'node', bun: 'node', ruby: 'ruby', perl: 'perl', osascript: 'applescript', php: 'php' };
const EXT_LANG = [[/\.(command|sh|bash|zsh|ksh|csh|tool)$/i, 'shell'], [/\.py$/i, 'python'], [/\.(m?js|cjs)$/i, 'node'], [/\.rb$/i, 'ruby'], [/\.pl$/i, 'perl'], [/\.(scpt|applescript)$/i, 'applescript'], [/\.php$/i, 'php']];
function kindOf(t, name) {
  if (t.type === 'macho' || t.type === 'macho-fat') return 'macho';
  if (t.type === 'elf' || t.type === 'applescript') return t.type;
  if (t.type === 'script') {
    const i = String(t.interpreter || '');
    return LANG[i] || LANG[i.replace(/[\d.]+$/, '')] || (EXT_LANG.find(([re]) => re.test(name)) || [])[1] || 'shell';
  }
  return t.type === 'text' ? 'text' : 'data';
}
const applies = (meta, kind) => { const a = String(meta.applies_to || 'any').split(/[\s,]+/); return a.includes('any') || a.includes(kind); };

// ---------- bundled rules ----------
let BUNDLED = null;
function bundled(dir = path.join(__dirname, 'rules'), hashFile = path.join(__dirname, 'hashes.json')) {
  if (BUNDLED && dir === BUNDLED.dir) return BUNDLED;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.yar')).sort();
  const src = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const rules = Y.compile(src);
  const db = JSON.parse(fs.readFileSync(hashFile, 'utf8'));
  const hashes = new Map(db.entries.filter((e) => /^[0-9a-f]{64}$/.test(e.sha256)).map((e) => [e.sha256, e]));
  const declared = (/version:\s*(\d{4}\.\d{2}\.\d{2})/.exec(src) || [])[1] || '0000.00.00';
  const version = `${declared}+${sha256(src + JSON.stringify(db.entries)).slice(0, 8)}`;
  BUNDLED = { dir, rules, hashes, version, hashVersion: db.version };
  return BUNDLED;
}

// ---------- names that hide what a file is ----------
const DOC = /\.(pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|heic|mp4|mov|mp3|txt|rtf|csv|zip)$/i;
const RUNS = /\.(app|command|tool|pkg|mpkg|dmg|scpt|sh|terminal|workflow|jar|exe)$/i;
function nameTricks(name) {
  const out = [];
  if (/[‪-‮⁦-⁩‎‏]/.test(name)) out.push('the name has hidden right-to-left characters, so it reads as a different file type than it is');
  const base = name.replace(/\s+$/, '');
  if (RUNS.test(base) && DOC.test(base.replace(RUNS, ''))) out.push(`"${name}" looks like a document but is ${base.match(RUNS)[0]} (something that runs)`);
  if (/\s{6,}\.\w{1,5}$/.test(name)) out.push('the name has many spaces before the extension, to hide it');
  return out;
}

const SENSITIVE_LINK = /(^|\/)\.ssh(\/|$)|Library\/Keychains|LaunchAgents|LaunchDaemons|\.aws\/|\.gnupg|\/etc\/(passwd|shadow|sudoers)|\.zshrc|\.bash_profile|\.bashrc/;

// buf: the file's bytes (at most LIMITS.maxRead); meta: { name, size? (the real size when buf is only the start) }
// ctx: { rules, hashes, limits?, excluded?(sha, rule) }
function scanBuffer(buf, meta, ctx, depth = 0, budget = { total: 0 }) {
  const lim = { ...LIMITS, ...(ctx.limits || {}) }, name = String(meta.name || '');
  const sha = meta.sha256 || sha256(buf);
  const t = typeOf(buf.subarray(0, 4096), { name, tail: buf.length >= 512 ? buf.subarray(buf.length - 512) : null });
  const kind = kindOf(t, name);
  const out = { name, size: meta.size ?? buf.length, sha256: sha, type: t.type, kind, findings: [] };
  const add = (f) => { if (ctx.excluded && ctx.excluded(sha, f.rule)) return; out.findings.push(f); };

  const known = ctx.hashes && ctx.hashes.get(sha);
  if (known) add({ provider: 'hash', rule: `Known_Bad_Hash`, title: `Known bad file: ${known.name}`, severity: SEV.includes(known.severity) ? known.severity : 'high', confidence: 'high',
    evidence: [`SHA-256 ${sha} is listed as ${known.name} (source: ${known.source || 'DevMon'})`] });

  if (ctx.rules) {
    const part = buf.length > lim.maxRules ? buf.subarray(0, lim.maxRules) : buf;
    if (part !== buf || (meta.size && meta.size > buf.length)) out.rulesPartial = true;
    let hits = [];
    try { hits = Y.match(ctx.rules, part, { filesize: meta.size ?? buf.length }); } catch (e) { out.error = `rules failed: ${e.message}`; }
    for (const m of hits) {
      if (!applies(m.meta, kind)) continue;
      add({ provider: 'rules', rule: m.rule, title: m.meta.description, severity: SEV.includes(m.meta.severity) ? m.meta.severity : 'medium',
        confidence: m.meta.confidence || 'medium', falsePositives: m.meta.false_positives,
        evidence: m.strings.slice(0, 6).map((s) => `matched "${s.data}" at byte ${s.offset}${m.count[s.id] > 1 ? ` (${m.count[s.id]} times)` : ''}`).concat(m.strings.length ? [] : ['the rule matched on the file\'s structure']) });
    }
  }

  const tricks = depth === 0 || t.executable ? nameTricks(name) : [];
  if (tricks.length) add({ provider: 'name', rule: 'Misleading_Name', title: 'The file name hides what it really is', severity: 'medium', confidence: 'high', evidence: tricks });

  if (['zip', 'gzip', 'tar', 'cpio', 'xar'].includes(t.type)) {
    if (depth >= lim.maxDepth) add({ provider: 'archive', rule: 'Archive_Too_Deep', title: `Archives nested more than ${lim.maxDepth} deep were not opened`, severity: 'low', confidence: 'medium', evidence: [`${name} is ${depth + 1} archives deep`] });
    else {
      const left = Math.max(0, lim.maxTotal - budget.total);
      const r = A.unpack(t.type, buf, { ...lim, maxTotal: left });
      out.members = r.members.length;
      if (r.escapes.length) add({ provider: 'archive', rule: 'Archive_Path_Escape', title: 'Unpacking it would write files outside its folder', severity: 'medium', confidence: 'high', evidence: r.escapes.slice(0, 6).map((n) => `member "${n}"`) });
      const bad = r.links.filter((l) => SENSITIVE_LINK.test(l.target));
      if (bad.length) add({ provider: 'archive', rule: 'Archive_Link_To_Sensitive', title: 'Contains links to keys or startup files', severity: 'high', confidence: 'high', evidence: bad.slice(0, 6).map((l) => `"${l.name}" links to ${l.target}`) });
      const bombs = r.problems.filter((p) => /bomb/.test(p));
      // low: disk images and logs compress this well too; it matters because nothing inside could be checked
      if (bombs.length) add({ provider: 'archive', rule: 'Archive_Bomb', title: 'Unpacks to far more than its size (a decompression bomb, or a very empty disk image), so it was not unpacked', severity: 'low', confidence: 'low', evidence: bombs.slice(0, 4),
        falsePositives: 'disk images and other mostly-empty files compress like this; what matters is that DevMon could not look inside' });
      const encExe = r.encrypted.filter((n) => RUNS.test(n) || /\.(exe|bin|elf)$/i.test(n));
      if (encExe.length) add({ provider: 'archive', rule: 'Encrypted_Program_In_Archive', title: 'A password-protected archive holding a program (a way to get past scanners)', severity: 'low', confidence: 'low', evidence: encExe.slice(0, 6).map((n) => `"${n}" is encrypted`) });
      if (r.problems.length) out.archiveProblems = r.problems.slice(0, 10);
      // at most MAX_PER_RULE findings per rule from one archive, then one that says how many more: a crafted archive with
      // thousands of matching members must not flood the incident list or DevMon's memory
      const perRule = new Map();
      for (const m of r.members) {
        budget.total += m.data.length;
        const child = scanBuffer(m.data, { name: m.name }, ctx, depth + 1, budget);
        const prefix = t.type === 'gzip' ? '' : m.name;
        for (const f of child.findings) {
          const n = (perRule.get(f.rule) || 0) + 1; perRule.set(f.rule, n);
          if (n <= MAX_PER_RULE) out.findings.push({ ...f, member: [prefix, f.member].filter(Boolean).join(' ▸ ') || undefined, memberSha256: f.memberSha256 || child.sha256 });
        }
      }
      for (const [rule, n] of perRule) if (n > MAX_PER_RULE) { const last = out.findings.filter((f) => f.rule === rule).at(-1); last.evidence = [...last.evidence, `and ${n - MAX_PER_RULE} more members like this in the same archive`]; }
    }
  }
  out.severity = out.findings.reduce((s, f) => (SEV.indexOf(f.severity) > SEV.indexOf(s) ? f.severity : s), null);
  return out;
}

module.exports = { scanBuffer, bundled, LIMITS, kindOf, nameTricks, SEV };
