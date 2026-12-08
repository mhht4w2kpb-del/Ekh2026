import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSubscriptions, monthlySubscriptionCost } from '../public/js/subscriptions.mjs';

const out = (merchant, amount, date, extra = {}) => ({ kind: 'out', merchant, amount, date, ...extra });

test('monthly charges are found, one-off and same-day purchases are not', () => {
  const subs = detectSubscriptions([
    out('Google GOOGLE*ONE 14M', 6.99, '2026-10-30'), out('Google GOOGLE*ONE 05M', 6.99, '2026-11-30'),
    out('STEAMGAMES.COM', 360, '2026-11-26'), out('STEAMGAMES.COM', 360, '2026-11-26'),
    out('جرير', 200, '2026-10-02'), out('جرير', 90, '2026-11-15'),
    out('نادي الحديد', 300, '2026-09-05'), out('نادي الحديد', 300, '2026-10-05'), out('نادي الحديد', 300, '2026-11-04'),
    out('ANTHROPIC* CLAUDE SUB', 86.25, '2026-11-09', { merchantRaw: 'ANTHROPIC* CLAUDE SUB' }),
  ], '2026-12-04');
  const names = subs.map(s => s.name);
  assert.ok(names.includes('Google GOOGLE*ONE 05M'));
  assert.ok(names.includes('نادي الحديد'));
  assert.ok(names.includes('ANTHROPIC* CLAUDE SUB'), 'a known subscription counts from its first charge');
  assert.ok(!names.includes('STEAMGAMES.COM'));
  assert.ok(!names.includes('جرير'));
  const gym = subs.find(s => s.name === 'نادي الحديد');
  assert.equal(gym.next, '2026-12-04');
  assert.equal(gym.count, 3);
  assert.equal(monthlySubscriptionCost(subs), Math.round((6.99 + 300 + 86.25) * 100) / 100);
});

test('a subscription that stopped is dropped; yearly ones count a twelfth', () => {
  const subs = detectSubscriptions([
    out('Netflix', 45, '2026-06-01'), out('Netflix', 45, '2026-07-01'),
    out('Adobe', 1200, '2025-12-10'), out('Adobe', 1200, '2026-12-01'),
  ], '2026-12-04');
  assert.deepEqual(subs.map(s => [s.name, s.every]), [['Adobe', 'year']]);
  assert.equal(monthlySubscriptionCost(subs), 100);
});
