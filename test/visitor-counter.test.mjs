import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visitorId } from '../worker.mjs';

test('the same visitor in the same period gets the same id', async () => {
  const t = Date.UTC(2026, 0, 5);
  assert.equal(await visitorId('k', t, '203.0.113.1', 'UA'), await visitorId('k', t + 3600000, '203.0.113.1', 'UA'));
});
test('another key gives another id, so ids cannot be matched without it', async () => {
  const t = Date.UTC(2026, 0, 5);
  assert.notEqual(await visitorId('k1', t, '203.0.113.1', 'UA'), await visitorId('k2', t, '203.0.113.1', 'UA'));
});
