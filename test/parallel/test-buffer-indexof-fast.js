// Flags: --expose-internals --no-warnings --allow-natives-syntax --expose_externalize_string
'use strict';

const common = require('../common');
const assert = require('assert');
const { internalBinding } = require('internal/test/binding');

const {
  createExternalizableString,
  createExternalizableTwoByteString,
  externalizeString,
  isOneByteString,
} = globalThis;

common.allowGlobals(
  createExternalizableString,
  createExternalizableTwoByteString,
  externalizeString,
  isOneByteString,
  globalThis.x,
);

// Helper that warms up and optimizes `fn`, including a second optimization
// pass so first-call fast-path branch feedback (res !== -2) is settled.
function optimize(fn, ...args) {
  eval('%PrepareFunctionForOptimization(fn)');
  for (let i = 0; i < 16; i++) {
    fn(...args);
  }
  eval('%OptimizeFunctionOnNextCall(fn)');
  fn(...args);
  eval('%OptimizeFunctionOnNextCall(fn)');
}

// 1. Verify fast API paths are invoked for utf8/latin1/ascii strings and
//    Buffer needles, and bypassed for ucs2/utf16le.
{
  const asciiHaystack = Buffer.from('0123456789abcdef_needle_0123456789abcdef');
  const ucs2Haystack = Buffer.from('0123456789_needle_0123456789', 'ucs2');
  const needleBuf = Buffer.from('needle');

  function indexOfUtf8(buf, needle) {
    return buf.indexOf(needle, 0, 'utf8');
  }

  function indexOfLatin1(buf, needle) {
    return buf.indexOf(needle, 0, 'latin1');
  }

  function indexOfAscii(buf, needle) {
    return buf.indexOf(needle, 0, 'ascii');
  }

  function indexOfUcs2(buf, needle) {
    return buf.indexOf(needle, 0, 'ucs2');
  }

  function indexOfBuf(buf, needle) {
    return buf.indexOf(needle, 0);
  }

  function lastIndexOfUtf8(buf, needle) {
    return buf.lastIndexOf(needle, buf.length, 'utf8');
  }

  function includesBuf(buf, needle) {
    return buf.includes(needle, 0);
  }

  optimize(indexOfUtf8, asciiHaystack, 'needle');
  optimize(indexOfLatin1, asciiHaystack, 'needle');
  optimize(indexOfAscii, asciiHaystack, 'needle');
  optimize(indexOfUcs2, ucs2Haystack, 'needle');
  optimize(indexOfBuf, asciiHaystack, needleBuf);
  optimize(lastIndexOfUtf8, asciiHaystack, 'needle');
  optimize(includesBuf, asciiHaystack, needleBuf);

  const count = common.isDebug ?
    internalBinding('debug').getV8FastApiCallCount : () => 0;

  let strBefore = count('buffer.indexOfString');
  let bufBefore = count('buffer.indexOfBuffer');
  assert.strictEqual(indexOfUtf8(asciiHaystack, 'needle'), 17);
  if (common.isDebug) {
    assert.strictEqual(count('buffer.indexOfString') - strBefore, 1);
  }

  strBefore = count('buffer.indexOfString');
  assert.strictEqual(indexOfLatin1(asciiHaystack, 'needle'), 17);
  if (common.isDebug) {
    assert.strictEqual(count('buffer.indexOfString') - strBefore, 1);
  }

  strBefore = count('buffer.indexOfString');
  bufBefore = count('buffer.indexOfBuffer');
  assert.strictEqual(indexOfAscii(asciiHaystack, 'needle'), 17);
  if (common.isDebug) {
    assert.strictEqual(count('buffer.indexOfString') - strBefore, 1);
    assert.strictEqual(count('buffer.indexOfBuffer') - bufBefore, 0);
  }

  strBefore = count('buffer.indexOfString');
  assert.strictEqual(indexOfUcs2(ucs2Haystack, 'needle'), 22);
  if (common.isDebug) {
    assert.strictEqual(count('buffer.indexOfString') - strBefore, 0);
  }

  bufBefore = count('buffer.indexOfBuffer');
  assert.strictEqual(indexOfBuf(asciiHaystack, needleBuf), 17);
  if (common.isDebug) {
    assert.strictEqual(count('buffer.indexOfBuffer') - bufBefore, 1);
  }

  strBefore = count('buffer.indexOfString');
  assert.strictEqual(lastIndexOfUtf8(asciiHaystack, 'needle'), 17);
  if (common.isDebug) {
    assert.strictEqual(count('buffer.indexOfString') - strBefore, 1);
  }

  bufBefore = count('buffer.indexOfBuffer');
  assert.strictEqual(includesBuf(asciiHaystack, needleBuf), true);
  if (common.isDebug) {
    assert.strictEqual(count('buffer.indexOfBuffer') - bufBefore, 1);
  }
}

// 2. Verify optimized string searches across lengths (0, <= 16, > 16),
//    high-byte positions, string representations, and encodings.
{
  const shortAscii = 'abc123';
  const longAscii = '0123456789abcdef0123456789';  // > 16 bytes (simdutf path)
  const shortLatin1Start = '\u00e9abc';
  const shortLatin1Mid = 'ab\u00e9cd';
  const shortLatin1End = 'abc\u00e9';
  const longLatin1Start = '\u00e9' + 'a'.repeat(24);
  const longLatin1Mid = 'a'.repeat(12) + '\u00e9' + 'b'.repeat(12);
  const longLatin1End = 'a'.repeat(24) + '\u00e9';
  const consPrefix = 'cons_prefix_'.repeat(2);
  const consAscii = consPrefix + 'cons_suffix_123456';
  const consLatin1 = consPrefix + '\u00e9_suffix_123456';
  const baseForSlice = 'xxxx_sliced_needle_1234567890_yyyy';
  const slicedAscii = baseForSlice.slice(5, 29);
  const externalOneByte = createExternalizableString('external_onebyte_needle!');
  externalizeString(externalOneByte);
  assert.strictEqual(isOneByteString(externalOneByte), true);
  const twoByte = 'hello € 你好';
  const loneSurrogate = 'pre\ud800post';

  const needles = [
    '',
    shortAscii,
    longAscii,
    shortLatin1Start,
    shortLatin1Mid,
    shortLatin1End,
    longLatin1Start,
    longLatin1Mid,
    longLatin1End,
    consAscii,
    consLatin1,
    slicedAscii,
    externalOneByte,
    twoByte,
    loneSurrogate,
  ];

  function searchAll(buf, needle, offset, end, enc) {
    return [
      buf.indexOf(needle, offset, end, enc),
      buf.lastIndexOf(needle, end, end, enc),
      buf.includes(needle, offset, end, enc),
    ];
  }

  for (const enc of ['utf8', 'latin1', 'ascii']) {
    const warmupBuf = Buffer.from('xx' + shortAscii + 'yy', enc);
    optimize(searchAll, warmupBuf, shortAscii, 0, warmupBuf.length, enc);

    for (const needle of needles) {
      const encoded = Buffer.from(needle, enc);
      const haystack = Buffer.concat([
        Buffer.from('__'),
        encoded,
        Buffer.from('__'),
        encoded,
        Buffer.from('__'),
      ]);
      const firstExpected = needle.length === 0 ? 0 : 2;
      const lastExpected = needle.length === 0 ?
        haystack.length : 2 + encoded.length + 2;

      assert.deepStrictEqual(
        searchAll(haystack, needle, 0, haystack.length, enc),
        [firstExpected, lastExpected, true],
        `${enc} full search failed for ${JSON.stringify(needle)}`,
      );

      // Search with restricted `end` that excludes the second match.
      const cutEnd = 2 + encoded.length;
      assert.deepStrictEqual(
        searchAll(haystack, needle, 0, cutEnd, enc),
        [firstExpected, needle.length === 0 ? cutEnd : firstExpected, true],
        `${enc} bounded search failed for ${JSON.stringify(needle)}`,
      );

      // Needle longer than haystack (including non-ASCII needles).
      if (needle.length > 0) {
        const tiny = Buffer.from('z');
        assert.deepStrictEqual(
          searchAll(tiny, needle, 0, tiny.length, enc),
          [-1, -1, false],
          `${enc} tiny haystack failed for ${JSON.stringify(needle)}`,
        );
      }
    }
  }
}

// 3. Verify optimized searches on diverse ArrayBufferView types (on-heap
//    Uint8Array, pooled/unpooled Buffer, DataView, SharedArrayBuffer, detached
//    ArrayBuffer) and non-integer/special offset & end arguments.
{
  function findStr(view, needle, offset, end) {
    return Buffer.prototype.indexOf.call(view, needle, offset, end, 'utf8');
  }

  function findBuf(view, needle, offset, end) {
    return Buffer.prototype.indexOf.call(view, needle, offset, end);
  }

  const pooled = Buffer.from('hello world');
  const needleBuf = Buffer.from('world');
  optimize(findStr, pooled, 'world', 0, pooled.length);
  optimize(findBuf, pooled, needleBuf, 0, pooled.length);

  // Small on-heap Uint8Array (!HasBuffer(), ByteLength <= 64)
  const onHeapHaystack = new Uint8Array(Buffer.from('hello world'));
  const onHeapNeedle = new Uint8Array(Buffer.from('world'));
  assert.strictEqual(findStr(onHeapHaystack, 'world', 0, onHeapHaystack.length), 6);
  assert.strictEqual(findBuf(onHeapHaystack, onHeapNeedle, 0, onHeapHaystack.length), 6);
  assert.strictEqual(findBuf(pooled, onHeapNeedle, 0, pooled.length), 6);

  // Small on-heap UCS-2 Buffer needle (exercises stack alignment in FastIndexOfBuffer)
  const ucs2OnHeap = new Uint8Array(Buffer.from('ab\u03a3cd', 'ucs2'));
  const ucs2Needle = new Uint8Array(Buffer.from('\u03a3c', 'ucs2'));
  function findUcs2Buf(view, needle) {
    return Buffer.prototype.indexOf.call(view, needle, 0, view.byteLength, 'ucs2');
  }
  optimize(findUcs2Buf, ucs2OnHeap, ucs2Needle);
  assert.strictEqual(findUcs2Buf(ucs2OnHeap, ucs2Needle), 4);

  // Unpooled Buffer
  const unpooled = Buffer.allocUnsafeSlow(128);
  unpooled.fill(0x61);
  unpooled.write('world', 100);
  assert.strictEqual(findStr(unpooled, 'world', 0, unpooled.length), 100);
  assert.strictEqual(findBuf(unpooled, needleBuf, 0, unpooled.length), 100);

  // DataView
  const dv = new DataView(pooled.buffer, pooled.byteOffset, pooled.byteLength);
  assert.strictEqual(findStr(dv, 'world', 0, dv.byteLength), 6);
  assert.strictEqual(findBuf(dv, needleBuf, 0, dv.byteLength), 6);

  // SharedArrayBuffer-backed view
  const sab = new SharedArrayBuffer(16);
  const sabView = new Uint8Array(sab);
  sabView.set(Buffer.from('hello world'));
  assert.strictEqual(findStr(sabView, 'world', 0, sabView.length), 6);
  assert.strictEqual(findBuf(sabView, needleBuf, 0, sabView.length), 6);

  // Detached ArrayBuffer
  const ab = new ArrayBuffer(16);
  const detached = new Uint8Array(ab);
  detached.set(Buffer.from('hello world'));
  ab.transfer();
  assert.strictEqual(findStr(detached, 'world', 0, 16), -1);
  assert.strictEqual(findStr(detached, '', 0, 16), 0);
  assert.strictEqual(findBuf(detached, needleBuf, 0, 16), -1);
  assert.strictEqual(findBuf(pooled, detached, 0, pooled.length), 0);

  // Non-integer and special offset/end values after optimization
  const abc = Buffer.from('abcdef');
  const cBuf = Buffer.from('c');
  assert.strictEqual(findStr(abc, 'c', 0, Infinity), 2);
  assert.strictEqual(findStr(abc, 'c', 0, -Infinity), -1);
  assert.strictEqual(findStr(abc, 'c', 0, NaN), -1);
  assert.strictEqual(findStr(abc, 'c', 0, 2.9), -1);
  assert.strictEqual(findStr(abc, 'c', 1.5, 6), 2);
  assert.strictEqual(findStr(abc, 'c', 0, -1), -1);
  assert.strictEqual(findBuf(abc, cBuf, 0, Infinity), 2);
  assert.strictEqual(findBuf(abc, cBuf, 0, -Infinity), -1);
  assert.strictEqual(findBuf(abc, cBuf, 0, NaN), -1);
  assert.strictEqual(findBuf(abc, cBuf, 0, 2.9), -1);
  assert.strictEqual(findBuf(abc, cBuf, 1.5, 6), 2);
  assert.strictEqual(findBuf(abc, cBuf, 0, -1), -1);
}
