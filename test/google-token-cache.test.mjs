import test from 'node:test';
import assert from 'node:assert/strict';
import { googleTokenCache } from '../src/lib/google/token-cache.ts';

test('isolates independent Google connection cache entries by their owning account', () => {
  const cache = googleTokenCache(()=>0);
  cache.set('account-a','connection-1','fixture-a',180);
  cache.set('account-b','connection-1','fixture-b',180);
  assert.equal(cache.get('account-a','connection-1'),'fixture-a');
  assert.equal(cache.get('account-b','connection-1'),'fixture-b');
  cache.delete('account-a','connection-1');
  assert.equal(cache.get('account-a','connection-1'),undefined);
  assert.equal(cache.get('account-b','connection-1'),'fixture-b');
});
test('drops a cached token one minute before expiry', () => {
  let now = 0;
  const cache = googleTokenCache(()=>now);
  cache.set('owner','google-connection','synthetic',180);
  now = 119_999;
  assert.equal(cache.get('owner','google-connection'),'synthetic');
  now = 120_000;
  assert.equal(cache.get('owner','google-connection'),undefined);
});
