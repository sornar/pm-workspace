// Diagnostic counterexample for the installed serializer; a pass observes the hazard, not a production safety guarantee.
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { serialize } from 'pg-protocol/dist/serializer';

test('bind cleanup and synchronous reentrancy diagnostic', () => {
  const baseline = serialize.bind({ values: ['inner'] });
  assert.equal(baseline.length, 26);

  const controlError = new Error('nonreentrant');
  assert.throws(() => serialize.bind({
    values: ['first', 'second'],
    valueMapper: (value: unknown, index: number) => {
      if (index === 1) throw controlError;
      return value;
    },
  }), (err: unknown) => err === controlError);
  assert.deepEqual(serialize.bind({ values: ['inner'] }), baseline);

  const captured: { nested?: Buffer } = {};
  const synthetic = new Error('synthetic');
  assert.throws(() => serialize.bind({
    values: ['outer'],
    valueMapper: () => {
      captured.nested = serialize.bind({ values: ['inner'] });
      throw synthetic;
    },
  }), (err: unknown) => err === synthetic);

  const nested = captured.nested;
  assert.ok(nested);
  assert.equal(nested.length, 30);
  assert.notDeepEqual(nested, baseline);
  assert.equal(nested[0], 0x42);
  assert.equal(nested.readInt32BE(1), nested.length - 1);
  // Parse the body as a Bind: empty names, one text format,
  // one one-byte value, then zero result formats and trailing bytes.
  assert.equal(nested[5], 0);
  assert.equal(nested[6], 0);
  assert.equal(nested.readUInt16BE(7), 1);
  assert.equal(nested.readUInt16BE(9), 0);
  assert.equal(nested.readUInt16BE(11), 1);
  assert.equal(nested.readInt32BE(13), 1);
  assert.equal(nested[17], 0);
  assert.equal(nested.readUInt16BE(18), 0);
  assert.equal(nested.length - 20, 10);
  assert.deepEqual(serialize.bind({ values: ['inner'] }), baseline);
});
