import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saleSeasons, seasonAlert, priceVerdict } from '../public/js/deals.mjs';

test('sale seasons: fixed dates, White Friday is the last Friday of November, Hijri seasons found', () => {
  const s = Object.fromEntries(saleSeasons(2026).map(x => [x.key, x]));
  assert.equal(s.national.start, '2026-09-15');
  assert.equal(s.white.end, '2026-11-30'); // last Friday 27 Nov 2026, through Cyber Monday
  assert.equal(s.founding.start, '2026-02-18');
  assert.ok(s.ramadan && s.fitr && s.adha, 'Ramadan and both Eids found');
  assert.ok(s.ramadan.start < s.fitr.start && s.fitr.start < s.adha.start);
});

test('alert: during a season, and a season coming within three weeks', () => {
  const a = seasonAlert('2026-11-28');
  assert.equal(a.now.key, 'white'); assert.equal(a.now.daysLeft, 2);
  const b = seasonAlert('2026-09-01');
  assert.equal(b.now.key, 'school'); assert.equal(b.next.key, 'national'); assert.equal(b.next.soon, true);
  const c = seasonAlert('2026-06-30');
  assert.ok(c.next && c.upcoming.length >= 3);
});

test('price verdict: real discount, fake one, raised before the sale, inflated "was" price', () => {
  const hist = [{ date: '2026-09-01', price: 1000 }, { date: '2026-10-01', price: 1000 }, { date: '2026-11-01', price: 990 }];
  assert.equal(priceVerdict([...hist, { date: '2026-11-27', price: 800 }]).level, 'real');
  const fake = priceVerdict([...hist, { date: '2026-11-27', price: 1000 }], 1500);
  assert.equal(fake.level, 'fake'); assert.match(fake.notes.join(' '), /1500/);
  const raised = priceVerdict([...hist, { date: '2026-11-22', price: 1250 }, { date: '2026-11-27', price: 950 }]);
  assert.equal(raised.level, 'fake'); assert.match(raised.notes.join(' '), /ارتفع/);
  assert.equal(priceVerdict([{ date: '2026-11-27', price: 800 }]).level, 'unknown');
});
