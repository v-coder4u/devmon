const test = require('node:test');
const assert = require('node:assert');
const Y = require('../lib/scan/yara.js');

const scan = (src, data) => Y.match(Y.compile(src), Buffer.from(data)).map((m) => m.rule);

test('text strings with nocase, wide and fullword', () => {
  const src = `rule a { strings: $x = "Hello" nocase condition: $x }
    rule w { strings: $x = "hi" wide condition: $x }
    rule f { strings: $x = "cat" fullword condition: $x }`;
  assert.deepStrictEqual(scan(src, 'say HELLO'), ['a']);
  assert.deepStrictEqual(scan(src, 'h\0i\0'), ['w']);
  assert.deepStrictEqual(scan(src, 'a cat sat'), ['f']);
  assert.deepStrictEqual(scan(src, 'concatenate'), []);
});

test('escapes in text strings', () => {
  assert.deepStrictEqual(scan('rule e { strings: $x = "a\\"b\\\\c\\x41\\n" condition: $x }', 'a"b\\cA\n'), ['e']);
});

test('hex strings: wildcards, nibbles, jumps and alternatives', () => {
  const src = `rule h { strings: $x = { 4D 5A ?? 00 [2-4] ( 41 | 42 ) 4? } condition: $x }`;
  assert.deepStrictEqual(scan(src, Buffer.from([0x4d, 0x5a, 0x99, 0x00, 1, 2, 3, 0x42, 0x4f])), ['h']);
  assert.deepStrictEqual(scan(src, Buffer.from([0x4d, 0x5a, 0x99, 0x00, 1, 0x42, 0x4f])), []);
});

test('regular expressions with flags', () => {
  const src = 'rule r { strings: $x = /curl\\s+-[a-z]*s[a-z]*\\s+https?:\\/\\/[^ ]+ *\\| *(ba)?sh/i condition: $x }';
  assert.deepStrictEqual(scan(src, 'CURL -fsSL https://x.io/i | bash'), ['r']);
  assert.deepStrictEqual(scan(src, 'curl https://x.io/i > f'), []);
});

test('conditions: counts, offsets, sets, filesize, integers and other rules', () => {
  const src = `
    private rule small { condition: filesize < 1KB }
    rule cnt { strings: $a = "ab" condition: #a >= 3 and small }
    rule at0 { strings: $m = "MZ" condition: $m at 0 }
    rule inr { strings: $m = "zz" condition: $m in (2..4) }
    rule two { strings: $a = "one" $b = "two" $c = "three" condition: 2 of them }
    rule allof { strings: $a1 = "x1" $a2 = "x2" $b = "q" condition: all of ($a*) and not $b }
    rule anyof { strings: $a = "p" $b = "r" condition: any of ($a, $b) }
    rule u32 { condition: uint32be(0) == 0xCAFEBABE }
    rule u16 { condition: uint16(0) == 0x5A4D }
    rule off { strings: $a = "K" condition: @a[1] == 3 }
    rule none_ { strings: $a = "nope" condition: none of them }`;
  assert.deepStrictEqual(scan(src, 'ababab').sort(), ['cnt', 'none_'].sort());
  assert.ok(scan(src, 'MZ......').includes('at0'));
  assert.ok(scan(src, 'MZ......').includes('u16'));
  assert.ok(scan(src, '..zz').includes('inr'));
  assert.ok(!scan(src, '.....zz').includes('inr'));
  assert.ok(scan(src, 'one three').includes('two'));
  assert.ok(scan(src, 'x1 x2').includes('allof'));
  assert.ok(!scan(src, 'x1 x2 q').includes('allof'));
  assert.ok(scan(src, '..r').includes('anyof'));
  assert.ok(scan(src, Buffer.from([0xca, 0xfe, 0xba, 0xbe])).includes('u32'));
  assert.ok(scan(src, '...K').includes('off'));
  assert.ok(!scan(src, 'nope').includes('none_'));
});

test('matches carry the rule meta, tags and where each string matched', () => {
  const [m] = Y.match(Y.compile('rule t : stealer mac { meta: severity = "high" score = 5 ok = true strings: $a = "pw" condition: $a }'), Buffer.from('my pw'));
  assert.deepStrictEqual(m.tags, ['stealer', 'mac']);
  assert.deepStrictEqual(m.meta, { severity: 'high', score: 5, ok: true });
  assert.deepStrictEqual(m.strings, [{ id: '$a', offset: 3, data: 'pw' }]);
});

test('anything outside the subset is refused when the rules load, never half-evaluated', () => {
  for (const src of [
    'import "pe" rule a { condition: pe.is_dll() }',
    'rule a { strings: $a = "x" xor condition: $a }',
    'rule a { strings: $a = "x" base64 condition: $a }',
    'rule a { strings: $a = "x" condition: for any i in (1..#a): (@a[i] > 5) }',
    'rule a { condition: math.entropy(0, filesize) > 7 }',
    'global rule a { condition: true }',
    'rule a { condition: entrypoint == 0 }',
    'rule a { strings: $a = "x" condition: $b }',
    'rule a { condition: nosuchrule }',
    'rule a { strings: $a = /(a+)+$/ condition: $a }', // nested quantifier: could hang
  ]) assert.throws(() => Y.compile(src), Y.RuleError, src);
});

test('the error says which line is wrong', () => {
  try { Y.compile('rule ok { condition: true }\n\nrule bad { condition: $x }'); assert.fail('should throw'); }
  catch (e) { assert.match(e.message, /line 3/); }
});

test('a string matching thousands of times stops counting at the cap', () => {
  const [m] = Y.match(Y.compile('rule many { strings: $a = "a" condition: #a > 100 }'), Buffer.alloc(50000, 'a'));
  assert.ok(m);
  assert.ok(m.count.$a <= Y.MAX_MATCHES);
});

test('nested repetition is refused however it is wrapped', () => {
  for (const re of ['((a+))+b', '(?:(?:a)+)+b', '(a|aa)+b', '((ab)*c)*d']) assert.throws(() => Y.compile(`rule a { strings: $a = /${re}/ condition: $a }`), Y.RuleError, re);
  for (const re of ['(ba|z)?sh', '(-r\\s+)?x', 'a+b+c']) assert.doesNotThrow(() => Y.compile(`rule a { strings: $a = /${re}/ condition: $a }`), re);
});

test('an out-of-range read is undefined, as in YARA: neither it nor its negation is true', () => {
  assert.deepStrictEqual(scan('rule a { condition: not (uint32(1000) == 0) } rule b { condition: uint32(1000) == 0 }', 'xx'), []);
});
