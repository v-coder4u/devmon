const test = require('node:test');
const assert = require('node:assert');
const { typeOf } = require('../lib/scan/filetype.js');
const { zip, tar, machO, elf } = require('./scan-fixtures.js');
const zlib = require('zlib');

test('executables are known by their first bytes, not their name', () => {
  assert.strictEqual(typeOf(machO(), { name: 'photo.jpg' }).type, 'macho');
  assert.strictEqual(typeOf(Buffer.from([0xfe, 0xed, 0xfa, 0xce, 0, 0, 0, 7]), {}).type, 'macho');
  assert.strictEqual(typeOf(elf(), { name: 'readme.txt' }).type, 'elf');
  assert.ok(typeOf(machO(), {}).executable);
});

test('universal binaries and Java class files share a magic number and are told apart', () => {
  const fat = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2, 0, 0, 0, 0]);
  const cls = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 52]); // minor 0, major 52 (Java 8)
  assert.strictEqual(typeOf(fat, {}).type, 'macho-fat');
  assert.strictEqual(typeOf(cls, {}).type, 'java-class');
});

test('archives, installers and scripts', () => {
  assert.strictEqual(typeOf(zip([{ name: 'a', data: 'x' }]), {}).type, 'zip');
  assert.strictEqual(typeOf(zip([{ name: 'META-INF/MANIFEST.MF', data: 'x' }]), { name: 'app.jar' }).type, 'zip');
  assert.strictEqual(typeOf(zlib.gzipSync('hi'), {}).type, 'gzip');
  assert.strictEqual(typeOf(tar([{ name: 'a', data: 'x' }]), {}).type, 'tar');
  assert.strictEqual(typeOf(Buffer.from('xar!\0\x1c'), {}).type, 'xar');
  assert.strictEqual(typeOf(Buffer.from('#!/bin/bash\necho hi\n'), { name: 'x' }).type, 'script');
  assert.strictEqual(typeOf(Buffer.from('#!/bin/bash\n'), {}).interpreter, 'bash');
  assert.strictEqual(typeOf(Buffer.from('#!/usr/bin/env python3\n'), {}).interpreter, 'python3');
  assert.strictEqual(typeOf(Buffer.from('echo hi\n'), { name: 'Install.command' }).type, 'script');
  assert.strictEqual(typeOf(Buffer.from('FasdUAS 1.101.10'), {}).type, 'applescript');
  assert.strictEqual(typeOf(Buffer.from('bplist00'), {}).type, 'plist');
});

test('a disk image is found by the koly trailer at its end', () => {
  const tail = Buffer.alloc(512); tail.write('koly', 0);
  assert.strictEqual(typeOf(Buffer.alloc(64), { name: 'x.bin', tail }).type, 'dmg');
  assert.notStrictEqual(typeOf(Buffer.alloc(64), { name: 'x.dmg', tail: Buffer.alloc(512) }).type, 'dmg');
});

test('plain text and unknown data', () => {
  assert.strictEqual(typeOf(Buffer.from('hello world\n'), { name: 'notes.txt' }).type, 'text');
  assert.strictEqual(typeOf(Buffer.from([0, 1, 2, 3, 250, 251]), {}).type, 'data');
  assert.strictEqual(typeOf(Buffer.alloc(0), {}).type, 'empty');
});
