// A YARA-compatible rule engine for the subset DevMon needs, in plain JavaScript (no native code, no dependency).
// Real YARA rule files run unchanged as long as they stay inside the subset; anything outside it (modules, for-loops,
// xor/base64 strings, entrypoint, global rules, regexes that could hang) is refused when the rules load, so a rule is
// never half-evaluated. Supported:
//   strings:   "text" (nocase wide ascii fullword private), { hex ?? A? ?A [n] [n-m] [n-] [-] ( a | b ) }, /regex/is
//   condition: and or not, == != < <= > >=, + - * \ %, true false, numbers (0x.., KB, MB), filesize,
//              $a, $a at N, $a in (A..B), #a, @a[i], any/all/none/N of them|($a, $b*), uint8/16/32[be], int8/16/32[be],
//              names of rules defined earlier (private rule too)
// Matching runs over the bytes as a latin1 string; overlapping matches count, up to MAX_MATCHES per string.
'use strict';

const MAX_MATCHES = 1000;
const MAX_JUMP = 65536; // an unbounded hex jump [-] matches at most this far
class RuleError extends Error {}

// ---------- reading the source ----------
function reader(src) {
  let i = 0;
  const lineAt = (p) => src.slice(0, p).split('\n').length;
  const fail = (msg, p = i) => { throw new RuleError(`line ${lineAt(p)}: ${msg}`); };
  const skip = () => {
    for (;;) {
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); if (e < 0) fail('comment never closed'); i = e + 2; continue; }
      return;
    }
  };
  const peekWord = () => { skip(); const m = /^[A-Za-z_][\w]*/.exec(src.slice(i, i + 200)); return m ? m[0] : null; };
  const word = () => { const w = peekWord(); if (!w) fail('expected a name'); i += w.length; return w; };
  const expect = (s) => { skip(); if (!src.startsWith(s, i)) fail(`expected "${s}"`); i += s.length; };
  const at = (s) => { skip(); return src.startsWith(s, i); };
  return { src, get pos() { return i; }, set pos(v) { i = v; }, skip, peekWord, word, expect, at, fail, lineAt };
}

// "text" with YARA escapes -> latin1 string of bytes
function readText(r) {
  r.expect('"');
  let out = '', i = r.pos; const s = r.src;
  for (;;) {
    if (i >= s.length || s[i] === '\n') r.fail('text string never closed', i);
    const c = s[i];
    if (c === '"') { r.pos = i + 1; return out; }
    if (c === '\\') {
      const n = s[i + 1];
      if (n === 'x' && /^[0-9a-fA-F]{2}$/.test(s.slice(i + 2, i + 4))) { out += String.fromCharCode(parseInt(s.slice(i + 2, i + 4), 16)); i += 4; continue; }
      const map = { '"': '"', '\\': '\\', n: '\n', t: '\t', r: '\r' };
      if (!(n in map)) r.fail(`unknown escape \\${n}`, i);
      out += map[n]; i += 2; continue;
    }
    const code = c.charCodeAt(0);
    out += code < 256 ? c : Buffer.from(c, 'utf8').toString('latin1'); i++;
  }
}

const reEsc = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&').replace(/[\x00-\x1f\x7f-\xff]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const hx = (n) => '\\x' + n.toString(16).padStart(2, '0');

function hexToRe(r, body, p) {
  const t = body.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
  let out = '', depth = 0, i = 0, bytes = 0;
  while (i < t.length) {
    const c = t[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '(') { out += '(?:'; depth++; i++; continue; }
    if (c === ')') { if (!depth) r.fail('unbalanced ) in hex string', p); out += ')'; depth--; i++; continue; }
    if (c === '|') { if (!depth) r.fail('| outside ( ) in hex string', p); out += '|'; i++; continue; }
    if (c === '[') {
      const e = t.indexOf(']', i); if (e < 0) r.fail('jump never closed', p);
      const j = t.slice(i + 1, e).trim(); let m;
      if (/^\d+$/.test(j)) out += `[\\s\\S]{${+j}}`;
      else if ((m = /^(\d*)\s*-\s*(\d*)$/.exec(j))) {
        const lo = m[1] === '' ? 0 : +m[1], hi = m[2] === '' ? MAX_JUMP : +m[2];
        if (hi < lo) r.fail(`bad jump [${j}]`, p);
        out += `[\\s\\S]{${lo},${hi}}?`;
      } else r.fail(`bad jump [${j}]`, p);
      i = e + 1; continue;
    }
    const pair = t.slice(i, i + 2);
    if (!/^[0-9A-Fa-f?]{2}$/.test(pair)) r.fail(`bad hex "${pair}"`, p);
    if (pair === '??') out += '[\\s\\S]';
    else if (pair[1] === '?') { const h = parseInt(pair[0], 16) << 4; out += `[${hx(h)}-${hx(h + 15)}]`; }
    else if (pair[0] === '?') { const l = parseInt(pair[1], 16); out += '[' + Array.from({ length: 16 }, (_, k) => hx((k << 4) | l)).join('') + ']'; }
    else out += hx(parseInt(pair, 16));
    bytes++; i += 2;
  }
  if (depth) r.fail('unbalanced ( in hex string', p);
  if (!bytes) r.fail('empty hex string', p);
  return out;
}

// A group that repeats (+, *, {n,}, {n,m} with m > 1) and holds a repeat or an alternative anywhere inside it, like
// (a+)+, ((a))+ or (a|aa)+: some inputs make it take exponential time. Walks the pattern, so wrapping can't hide one.
function nestedRepeat(src) {
  const stack = [{ rep: false, alt: false }];
  const repeatAt = (i) => { const c = src[i]; if (c === '+' || c === '*') return 1; if (c !== '{') return 0; const m = /^\{(\d*)(,?)(\d*)\}/.exec(src.slice(i)); if (!m) return 0; const hi = m[2] ? (m[3] === '' ? Infinity : +m[3]) : +m[1]; return hi > 1 ? m[0].length : 0; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { i++; continue; }
    if (c === '[') { i++; if (src[i] === '^') i++; if (src[i] === ']') i++; while (i < src.length && src[i] !== ']') { if (src[i] === '\\') i++; i++; } if (repeatAt(i + 1)) stack.at(-1).rep = true; continue; }
    if (c === '(') { stack.push({ rep: false, alt: false }); continue; }
    if (c === '|') { stack.at(-1).alt = true; continue; }
    if (c === ')') {
      const g = stack.length > 1 ? stack.pop() : { rep: false, alt: false };
      if (repeatAt(i + 1)) { if (g.rep || g.alt) return true; stack.at(-1).rep = true; } else if (g.rep) stack.at(-1).rep = true;
      continue;
    }
    if (repeatAt(i + 1) && c !== '?' ) stack.at(-1).rep = true;
  }
  return false;
}

function readString(r, id) {
  r.skip(); const p = r.pos, s = r.src; let source, kind, flags = 'g';
  if (r.at('"')) { kind = 'text'; source = readText(r); }
  else if (r.at('{')) {
    const e = s.indexOf('}', p); if (e < 0) r.fail('hex string never closed', p);
    kind = 'hex'; source = hexToRe(r, s.slice(p + 1, e), p); r.pos = e + 1;
  } else if (r.at('/')) {
    let i = p + 1, cls = false;
    for (; i < s.length; i++) { const c = s[i]; if (c === '\n') r.fail('regex never closed', p); if (c === '\\') { i++; continue; } if (c === '[') cls = true; else if (c === ']') cls = false; else if (c === '/' && !cls) break; }
    source = s.slice(p + 1, i); kind = 'regex'; r.pos = i + 1;
    while (/[is]/.test(s[r.pos] || '')) { flags += s[r.pos]; r.pos++; }
    if (source.length > 1000) r.fail('regex too long', p);
    if (nestedRepeat(source)) r.fail(`${id}: nested repetition like (a+)+ can hang the scan; rewrite it`, p);
  } else r.fail(`${id}: expected "text", { hex } or /regex/`);
  const mods = new Set();
  for (;;) {
    const w = r.peekWord();
    if (!w || !/^(nocase|wide|ascii|fullword|private|xor|base64|base64wide)$/.test(w)) break;
    if (/^(xor|base64|base64wide)$/.test(w)) r.fail(`${id}: the "${w}" modifier is not supported by DevMon's engine`);
    if (kind === 'hex' && w !== 'private') r.fail(`${id}: "${w}" can't be used on a hex string`);
    r.word(); mods.add(w);
  }
  let pattern = source;
  if (kind === 'text') {
    const forms = [];
    if (mods.has('ascii') || !mods.has('wide')) forms.push(reEsc(source));
    if (mods.has('wide')) forms.push([...source].map((c) => reEsc(c) + '\\x00').join(''));
    pattern = forms.length > 1 ? `(?:${forms.join('|')})` : forms[0];
    if (mods.has('fullword')) pattern = `(?<![A-Za-z0-9_])${pattern}(?![A-Za-z0-9_])`;
    if (mods.has('nocase')) flags += 'i';
  }
  if (kind === 'regex' && mods.has('nocase') && !flags.includes('i')) flags += 'i';
  let re; try { re = new RegExp(pattern, flags); } catch (e) { r.fail(`${id}: ${e.message}`, p); }
  if (re.test('')) r.fail(`${id}: matches empty text`, p);
  return { id, re, private: mods.has('private') };
}

// ---------- condition ----------
function tokens(r, text, base) {
  const out = []; let i = 0;
  const re = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(0x[0-9a-fA-F]+|\d+(?:KB|MB)?)|(\.\.|==|!=|<=|>=|[<>()[\],+\-*\\%])|([$#@!][A-Za-z_0-9]*\*?)|([A-Za-z_][\w.]*)/y;
  while (i < text.length) {
    re.lastIndex = i; const m = re.exec(text);
    if (!m) r.fail(`unexpected "${text[i]}" in condition`, base + i);
    const pos = base + i; i = re.lastIndex;
    if (m[1]) { let v = m[1]; const mul = v.endsWith('KB') ? 1024 : v.endsWith('MB') ? 1048576 : 1; v = v.replace(/KB|MB/, ''); out.push({ t: 'num', v: Number(v) * mul, pos }); }
    else if (m[2]) out.push({ t: 'op', v: m[2], pos });
    else if (m[3]) out.push({ t: 'ref', v: m[3], pos });
    else if (m[4]) out.push({ t: 'word', v: m[4], pos });
  }
  return out;
}

const INT_FN = /^(u?int)(8|16|32)(be)?$/;
const UNSUPPORTED = /^(for|entrypoint|matches|contains|icontains|startswith|endswith|iequals|defined)$/;

function parseCondition(r, toks, strings, known) {
  let k = 0;
  const peek = () => toks[k], next = () => toks[k++];
  const failAt = (msg, t = peek()) => r.fail(msg, t ? t.pos : undefined);
  const isOp = (v) => peek()?.t === 'op' && peek().v === v;
  const isWord = (v) => peek()?.t === 'word' && peek().v === v;
  const need = (v) => { const t = next(); if (!t || t.v !== v) failAt(`expected "${v}"`, t); };
  const strId = (t) => { const id = '$' + t.v.slice(1); if (!strings.has(id)) failAt(`${id} is not defined in this rule`, t); return id; };
  const setOf = () => {
    if (isWord('them')) { next(); return [...strings.keys()]; }
    need('('); const ids = [];
    for (;;) {
      const t = next(); if (!t || t.t !== 'ref' || t.v[0] !== '$') failAt('expected a $string in the set', t);
      if (t.v.endsWith('*')) { const pre = t.v.slice(0, -1); const hit = [...strings.keys()].filter((s) => s.startsWith(pre)); if (!hit.length) failAt(`no strings start with ${pre}`, t); ids.push(...hit); }
      else ids.push(strId(t));
      if (isOp(',')) { next(); continue; } need(')'); return ids;
    }
  };
  const ofExpr = (quant) => { if (!isWord('of')) failAt('expected "of"'); next(); const ids = setOf(); if (isWord('at') || isWord('in')) failAt('"of … at/in" is not supported'); return { k: 'of', quant, ids }; };
  function primary() {
    const t = next(); if (!t) r.fail('condition ends too early');
    if (t.t === 'op' && t.v === '(') { const e = or(); need(')'); return e; }
    if (t.t === 'num') { if (isWord('of')) return ofExpr(t.v); return { k: 'num', v: t.v }; }
    if (t.t === 'ref') {
      if (t.v.endsWith('*')) failAt('a $prefix* only works inside a set', t);
      const sig = t.v[0], id = strId(t);
      if (sig === '!') failAt('!string lengths are not supported', t);
      if (sig === '#') return { k: 'count', id };
      if (sig === '@') { let idx = { k: 'num', v: 1 }; if (isOp('[')) { next(); idx = add(); need(']'); } return { k: 'offset', id, idx }; }
      if (isWord('at')) { next(); return { k: 'at', id, where: add() }; }
      if (isWord('in')) { next(); need('('); const lo = add(); need('..'); const hi = add(); need(')'); return { k: 'in', id, lo, hi }; }
      return { k: 'str', id };
    }
    if (t.t === 'word') {
      const w = t.v;
      if (w === 'true' || w === 'false') return { k: 'bool', v: w === 'true' };
      if (w === 'filesize') return { k: 'filesize' };
      if (w === 'them') failAt('"them" only works after "of"', t);
      if (w === 'any' || w === 'all' || w === 'none') return ofExpr(w);
      const fm = INT_FN.exec(w);
      if (fm) { need('('); const a = add(); need(')'); return { k: 'int', signed: fm[1] === 'int', bits: +fm[2], be: !!fm[3], at: a }; }
      if (UNSUPPORTED.test(w)) failAt(`"${w}" is not supported by DevMon's engine`, t);
      if (w.includes('.')) failAt(`modules (${w}) are not supported by DevMon's engine`, t);
      if (known.has(w)) return { k: 'rule', name: w };
      failAt(`unknown name "${w}" (rules can only use rules defined above them)`, t);
    }
    failAt(`unexpected "${t.v}"`, t);
  }
  function unary() { if (isOp('-')) { next(); return { k: 'neg', a: unary() }; } return primary(); }
  function mul() { let a = unary(); while (isOp('*') || isOp('\\') || isOp('%')) { const op = next().v; a = { k: 'bin', op, a, b: unary() }; } return a; }
  function add() { let a = mul(); while (isOp('+') || isOp('-')) { const op = next().v; a = { k: 'bin', op, a, b: mul() }; } return a; }
  function cmp() { const a = add(); for (const op of ['==', '!=', '<=', '>=', '<', '>']) if (isOp(op)) { next(); return { k: 'bin', op, a, b: add() }; } return a; }
  function not() { if (isWord('not')) { next(); return { k: 'not', a: not() }; } return cmp(); }
  function and() { let a = not(); while (isWord('and')) { next(); a = { k: 'and', a, b: not() }; } return a; }
  function or() { let a = and(); while (isWord('or')) { next(); a = { k: 'or', a, b: and() }; } return a; }
  const e = or();
  if (k < toks.length) failAt(`unexpected "${peek().v}"`);
  return e;
}

// ---------- compile ----------
function compile(src) {
  const r = reader(String(src)), rules = [], known = new Set();
  for (;;) {
    r.skip(); if (r.pos >= r.src.length) break;
    const start = r.pos; let w = r.word(), isPrivate = false;
    if (w === 'import' || w === 'include') r.fail(`"${w}" is not supported: DevMon's engine has no modules`, start);
    if (w === 'global') r.fail('global rules are not supported', start);
    if (w === 'private') { isPrivate = true; w = r.word(); if (w === 'global') r.fail('global rules are not supported', start); }
    if (w !== 'rule') r.fail(`expected "rule", got "${w}"`, start);
    const name = r.word();
    if (known.has(name)) r.fail(`rule ${name} is defined twice`);
    const tags = [];
    if (r.at(':')) { r.expect(':'); while (r.peekWord()) tags.push(r.word()); }
    r.expect('{');
    const meta = {}, strings = new Map(); let condition = null; let anon = 0;
    for (;;) {
      const sec = r.word(); r.expect(':');
      if (sec === 'meta') {
        while (r.peekWord() && !/^(strings|condition)$/.test(r.peekWord())) {
          const k = r.word(); r.expect('=');
          r.skip();
          if (r.at('"')) meta[k] = Buffer.from(readText(r), 'latin1').toString('utf8');
          else if (r.peekWord() === 'true' || r.peekWord() === 'false') meta[k] = r.word() === 'true';
          else { const m = /^-?\d+/.exec(r.src.slice(r.pos)); if (!m) r.fail(`meta ${k}: expected text, a number or true/false`); meta[k] = +m[0]; r.pos += m[0].length; }
        }
      } else if (sec === 'strings') {
        while (r.at('$')) {
          r.skip(); const m = /^\$[A-Za-z0-9_]*/.exec(r.src.slice(r.pos));
          let id = m[0]; r.pos += id.length; if (id === '$') id = `$_${anon++}`;
          if (strings.has(id)) r.fail(`${id} is defined twice`);
          r.expect('='); strings.set(id, readString(r, id));
        }
      } else if (sec === 'condition') {
        r.skip(); const p = r.pos, e = r.src.indexOf('}', p); if (e < 0) r.fail('rule never closed', p);
        condition = parseCondition(r, tokens(r, r.src.slice(p, e), p), strings, known);
        r.pos = e + 1; break;
      } else r.fail(`unknown section "${sec}"`);
    }
    if (!condition) r.fail(`rule ${name} has no condition`);
    rules.push({ name, tags, meta, strings, condition, private: isPrivate });
    known.add(name);
  }
  return { rules, count: rules.length };
}

// ---------- match ----------
const preview = (s) => s.slice(0, 32).replace(/[^\x20-\x7e]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));

function match(compiled, buf, opts = {}) {
  const text = buf.toString('latin1'), filesize = opts.filesize ?? buf.length;
  const cache = new Map(), ruleOut = new Map(), results = [];
  const hits = (s) => {
    if (cache.has(s.id)) return cache.get(s.id);
    const out = [], re = s.re; re.lastIndex = 0; let m;
    while (out.length < MAX_MATCHES && (m = re.exec(text))) { out.push({ offset: m.index, len: m[0].length }); re.lastIndex = m.index + 1; }
    cache.set(s.id, out); return out;
  };
  const readInt = (n, at) => {
    const bytes = n.bits / 8; if (!Number.isInteger(at) || at < 0 || at + bytes > buf.length) return NaN;
    const f = { 8: n.signed ? 'readInt8' : 'readUInt8', 16: (n.signed ? 'readInt16' : 'readUInt16') + (n.be ? 'BE' : 'LE'), 32: (n.signed ? 'readInt32' : 'readUInt32') + (n.be ? 'BE' : 'LE') }[n.bits];
    return buf[f](at);
  };
  for (const rule of compiled.rules) {
    cache.clear();
    const S = (id) => hits(rule.strings.get(id));
    const ev = (n) => {
      switch (n.k) {
        case 'bool': case 'num': return n.v;
        case 'filesize': return filesize;
        case 'str': return S(n.id).length > 0;
        case 'count': return S(n.id).length;
        case 'offset': { const i = ev(n.idx); const h = S(n.id)[i - 1]; return h ? h.offset : NaN; }
        case 'at': { const w = ev(n.where); return S(n.id).some((h) => h.offset === w); }
        case 'in': { const lo = ev(n.lo), hi = ev(n.hi); return S(n.id).some((h) => h.offset >= lo && h.offset <= hi); }
        case 'of': { const got = n.ids.filter((id) => S(id).length).length; return n.quant === 'any' ? got > 0 : n.quant === 'all' ? got === n.ids.length : n.quant === 'none' ? got === 0 : got >= n.quant; }
        case 'int': return readInt(n, ev(n.at));
        case 'rule': return !!ruleOut.get(n.name);
        case 'not': { const v = ev(n.a); return Number.isNaN(v) ? NaN : !v; } // undefined stays undefined, as in YARA
        case 'and': return !!ev(n.a) && !!ev(n.b);
        case 'or': return !!ev(n.a) || !!ev(n.b);
        case 'neg': return -ev(n.a);
        case 'bin': {
          const a = ev(n.a), b = ev(n.b);
          if (Number.isNaN(a) || Number.isNaN(b)) return NaN; // an out-of-range read or a missing @a[i] is undefined
          switch (n.op) {
            case '+': return a + b; case '-': return a - b; case '*': return a * b;
            case '\\': return b ? Math.trunc(a / b) : NaN; case '%': return b ? a % b : NaN;
            case '==': return a === b; case '!=': return a !== b;
            case '<': return a < b; case '<=': return a <= b; case '>': return a > b; case '>=': return a >= b;
          }
        }
      }
      throw new Error(`bad node ${n.k}`);
    };
    const ok = !!ev(rule.condition);
    ruleOut.set(rule.name, ok);
    if (!ok || rule.private) continue;
    const strings = [], count = {};
    for (const [id, s] of rule.strings) {
      const h = S(id); count[id] = h.length;
      if (h.length && !s.private) strings.push({ id, offset: h[0].offset, data: preview(text.substr(h[0].offset, Math.min(h[0].len, 32))) });
    }
    results.push({ rule: rule.name, tags: rule.tags, meta: rule.meta, strings, count });
  }
  return results;
}

module.exports = { compile, match, RuleError, MAX_MATCHES };
