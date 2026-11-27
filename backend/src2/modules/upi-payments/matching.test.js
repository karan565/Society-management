import assert from 'node:assert/strict';
import test from 'node:test';

import { claimSlot, computeNightlyWindow, matchBankCredit, nextVerificationAttempt } from './matching.js';

test('database slot claims cannot hand a slot to two concurrent sessions', async () => {
  const free = Array.from({ length: 100 }, (_, slot) => slot);
  const claimAtomically = async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return free.shift();
  };
  const claims = await Promise.all(Array.from({ length: 100 }, () => claimSlot(claimAtomically)));
  assert.equal(new Set(claims).size, 100);
  await assert.rejects(() => claimSlot(claimAtomically), { code: 'UPI_SLOTS_BUSY' });
});

test('only one exact amount and UTR inside the session window matches', () => {
  const credits = [
    { utr: 'utr-a', amountPaise: 150003, receivedAt: 1100 },
    { utr: 'utr-b', amountPaise: 150004, receivedAt: 1200 },
    { utr: 'utr-c', amountPaise: 150003, receivedAt: 5000 }
  ];
  assert.deepEqual(
    matchBankCredit({ credits, totalPaise: 150003, from: 1000, to: 2000, transactionId: 'UTR-A' }),
    { status: 'matched', credit: credits[0] }
  );
  assert.equal(matchBankCredit({ credits, totalPaise: 150003, from: 1000, to: 2000 }).status, 'matched');
  assert.equal(matchBankCredit({ credits: [credits[0], { ...credits[0], utr: 'utr-x' }], totalPaise: 150003, from: 1000, to: 2000 }).status, 'ambiguous');
  assert.equal(matchBankCredit({ credits, totalPaise: 150003, from: 1000, to: 2000, transactionId: 'utr-b' }).status, 'amount_mismatch');
  assert.equal(matchBankCredit({ credits, totalPaise: 150003, from: 2000, to: 3000, transactionId: 'utr-a' }).status, 'no_match');
});

test('nightly window subtracts ten minutes and caps old sessions', () => {
  const now = 30 * 24 * 60 * 60 * 1000;
  const old = now - 20 * 24 * 60 * 60 * 1000;
  assert.deepEqual(computeNightlyWindow(old, now, 14), {
    from: now - 14 * 24 * 60 * 60 * 1000,
    to: now,
    capped: true
  });
  assert.equal(computeNightlyWindow(null, now, 14), null);
});

test('verification retries use configured 3-minute and 10-minute delays then stop', () => {
  const now = 1_000_000;
  const schedule = [180, 600];
  assert.deepEqual(nextVerificationAttempt(0, schedule, now), { attempts: 1, verifyAt: new Date(now + 180_000) });
  assert.deepEqual(nextVerificationAttempt(1, schedule, now), { attempts: 2, verifyAt: new Date(now + 600_000) });
  assert.equal(nextVerificationAttempt(2, schedule, now), null);
});
