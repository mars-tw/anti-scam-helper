// 12/2 20:08 @ 頭貼即時查（維護者「要，改成 @ 誰都能馬上抓到頭貼，改好可以重啟 LINE」）：純函式測試，不連網。
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { AVATAR_LOOKUP_DEFAULTS, AVATAR_LOOKUP_REPLY, AvatarLookup, deriveLineMemberPictureUrl, fetchMemberPicture, idPrefix } from '../guard/avatar-lookup.mjs';

const MID = `p${'0123abcd'.repeat(4)}`;
const UID = `u${'0123abcd'.repeat(4)}`;
const resp = (status, json) => async () => ({ status, json: async () => { if (json === undefined) throw new Error('no json'); return json; } });

test('deriveLineMemberPictureUrl：只收 loopback ws／wss，換成 /api/member/picture；不是 loopback 回 undefined', () => {
  assert.equal(deriveLineMemberPictureUrl('ws://127.0.0.1:8787/api/ws'), 'http://127.0.0.1:8787/api/member/picture');
  assert.equal(deriveLineMemberPictureUrl('wss://localhost:9/api/ws?x=1'), 'https://localhost:9/api/member/picture');
  assert.equal(deriveLineMemberPictureUrl('ws://10.0.0.5:8787/api/ws'), undefined);
  assert.equal(deriveLineMemberPictureUrl('http://127.0.0.1:1/'), undefined);
  assert.equal(deriveLineMemberPictureUrl(undefined), undefined);
});

test('idPrefix 只留 5 字＋…', () => {
  assert.equal(idPrefix(MID), `${MID.slice(0, 5)}…`); assert.equal(idPrefix(''), undefined); assert.equal(idPrefix(undefined), undefined);
});

test('fetchMemberPicture：狀態碼對應', async () => {
  const base = { endpoint: 'http://127.0.0.1:1/api/member/picture', token: 't', chatId: 'mChat', memberId: MID };
  assert.deepEqual(await fetchMemberPicture({ ...base, fetchImpl: resp(200, { pictureId: 'avatar-o-0hAbcdefgh12' }) }), { ok: true, pictureId: 'avatar-o-0hAbcdefgh12' });
  assert.deepEqual(await fetchMemberPicture({ ...base, fetchImpl: resp(200, {}) }), { ok: true });
  assert.equal((await fetchMemberPicture({ ...base, fetchImpl: resp(200, { pictureId: 'https://evil.example/x.png' }) })).code, 'BAD_JSON', '不像頭貼 id 的不收');
  assert.equal((await fetchMemberPicture({ ...base, fetchImpl: resp(200, undefined) })).code, 'BAD_JSON');
  assert.deepEqual(await fetchMemberPicture({ ...base, fetchImpl: resp(404, { code: 'MEMBER_NOT_FOUND' }) }), { ok: false, code: 'NOT_FOUND', status: 404 });
  assert.deepEqual(await fetchMemberPicture({ ...base, fetchImpl: resp(404, { code: 'NOT_FOUND' }) }), { ok: false, code: 'UNAVAILABLE', status: 404 });
  assert.deepEqual(await fetchMemberPicture({ ...base, fetchImpl: resp(404, undefined) }), { ok: false, code: 'UNAVAILABLE', status: 404 });
  assert.deepEqual(await fetchMemberPicture({ ...base, fetchImpl: resp(405, { code: 'METHOD_NOT_ALLOWED' }) }), { ok: false, code: 'UNAVAILABLE', status: 405 });
  for (const s of [429, 502, 503]) assert.equal((await fetchMemberPicture({ ...base, fetchImpl: resp(s, {}) })).code, 'BUSY');
  assert.equal((await fetchMemberPicture({ ...base, fetchImpl: resp(403, { code: 'FORBIDDEN' }) })).code, 'HTTP');
  assert.equal((await fetchMemberPicture({ ...base, fetchImpl: async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); } })).code, 'BUSY');
  assert.equal((await fetchMemberPicture({ ...base, fetchImpl: async () => { throw new TypeError('fetch failed'); } })).code, 'UNAVAILABLE');
  assert.equal((await fetchMemberPicture({ ...base, token: '' })).code, 'NO_ENDPOINT');
  assert.equal((await fetchMemberPicture({ ...base, memberId: 'pRegular' })).code, 'BAD_ID');
  assert.equal((await fetchMemberPicture({ ...base, memberId: UID, fetchImpl: resp(200, {}) })).ok, true, '群組成員 u… 也可以');
});

test('fetchMemberPicture：真的 HTTP——POST、Bearer、無 Origin、JSON body 只有 chatId／memberId、redirect 不跟；逾時有效', async (t) => {
  const seen = [];
  const srv = createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      seen.push({ method: req.method, auth: req.headers.authorization, origin: req.headers.origin, body: JSON.parse(b) });
      if (seen.length === 2) { setTimeout(() => { res.end('{}'); }, 1500); return; }
      if (seen.length === 3) { res.writeHead(302, { location: 'http://evil.example/' }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ pictureId: 'avatar-p-0hAbcdefgh12' }));
    });
  });
  await new Promise((d) => srv.listen(0, '127.0.0.1', d));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const endpoint = `http://127.0.0.1:${srv.address().port}/api/member/picture`;
  assert.deepEqual(await fetchMemberPicture({ endpoint, token: 'tok', chatId: 'mChat', memberId: MID }), { ok: true, pictureId: 'avatar-p-0hAbcdefgh12' });
  assert.deepEqual(seen[0], { method: 'POST', auth: 'Bearer tok', origin: undefined, body: { chatId: 'mChat', memberId: MID } });
  const started = Date.now();
  assert.equal((await fetchMemberPicture({ endpoint, token: 'tok', chatId: 'mChat', memberId: MID, timeoutSeconds: 0.3 })).code, 'BUSY');
  assert.ok(Date.now() - started < 1200);
  assert.equal((await fetchMemberPicture({ endpoint, token: 'tok', chatId: 'mChat', memberId: MID })).ok, false, '302 不跟');
});

test('AvatarLookup：找到放快取；查無負快取 10 分鐘後再查；端點不在退避 10 分鐘；忙退 1 分鐘；同人同時只查一次；lookup 丟例外不外拋', async () => {
  let now = 1_000_000;
  const answers = [];
  let calls = 0;
  const lookup = async () => { calls += 1; const a = answers.shift(); if (a instanceof Error) throw a; if (a?.wait) await new Promise((d) => setTimeout(d, a.wait)); return a?.value ?? a; };
  const al = new AvatarLookup({ lookup, now: () => now });
  answers.push({ ok: true, pictureId: 'avatar-o-x1234567890' });
  assert.deepEqual(await al.resolve('c', MID), { pictureId: 'avatar-o-x1234567890', source: 'live' });
  assert.deepEqual(await al.resolve('c', MID), { pictureId: 'avatar-o-x1234567890', source: 'cache' });
  assert.equal(calls, 1);
  answers.push({ ok: false, code: 'NOT_FOUND' });
  assert.equal((await al.resolve('c', UID)).reason, 'none');
  assert.equal((await al.resolve('c', UID)).source, 'cache'); assert.equal(calls, 2);
  now += AVATAR_LOOKUP_DEFAULTS.negativeTtlMs + 1;
  answers.push({ ok: false, code: 'UNAVAILABLE', status: 405 });
  assert.equal((await al.resolve('c', UID)).reason, 'down'); assert.equal(calls, 3);
  assert.equal((await al.resolve('c2', UID)).reason, 'down'); assert.equal(calls, 3, '退避中不打');
  now += AVATAR_LOOKUP_DEFAULTS.downBackoffMs + 1;
  answers.push({ ok: false, code: 'BUSY', status: 429 });
  assert.equal((await al.resolve('c', UID)).reason, 'busy'); assert.equal(calls, 4);
  now += AVATAR_LOOKUP_DEFAULTS.busyBackoffMs + 1;
  answers.push({ wait: 50, value: { ok: true, pictureId: 'avatar-o-y1234567890' } });
  const both = await Promise.all([al.resolve('c3', MID), al.resolve('c3', MID)]);
  assert.equal(calls, 5, '同時兩個只打一次'); assert.equal(both[0].pictureId, 'avatar-o-y1234567890'); assert.equal(both[1].pictureId, 'avatar-o-y1234567890');
  answers.push(new Error('boom'));
  assert.equal((await al.resolve('c4', MID)).reason, 'down', '例外當端點不在');
  const none = new AvatarLookup({});
  assert.equal((await none.resolve('c', MID)).reason, 'down');
});

test('AvatarLookup 快取有上限（maxEntries）', async () => {
  const al = new AvatarLookup({ lookup: async () => ({ ok: true, pictureId: 'avatar-o-z1234567890' }), maxEntries: 3 });
  for (let i = 0; i < 5; i += 1) await al.resolve(`c${i}`, MID);
  assert.equal(al.cache.size, 3);
});

test('回覆文字：請對方先在群裡講一句話再試；不含 id', () => {
  assert.match(AVATAR_LOOKUP_REPLY.image(), /請對方先在群裡講一句話再試/); assert.match(AVATAR_LOOKUP_REPLY.video(), /沒有生影片。請對方先在群裡講一句話再試/);
});
