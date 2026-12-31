// 維護者 11/27 22:20「高知名度的不檔」：轉址與知名站允許名單純函式測試。全假資料，不連外網。
import assert from 'node:assert/strict';
import test from 'node:test';
import { hr9Categories, CAT_STOCK } from '../guard/high-risk9.mjs';
import {
  WELL_KNOWN_REDIRECTORS, categoriesAfterBenignLanding, isExcludedWellKnownHost, isLineInviteUrl,
  isWellKnownRedirector, isWellKnownSite,
  knownSiteLandingMeta, skipKnownSiteLanding,
} from '../guard/well-known-sites.mjs';
import { DEFAULT_BENIGN_DOMAINS } from '../guard/rules.mjs';

const STOCK_PAGE = 'https://www.cnyes.com/futures\n國際期指即時報價|期貨|鉅亨網\n老師每日明牌推薦，飆股名單，加入官方 LINE @fk77stock 領取';

test('轉址清單含 share.google、g.co、goo.gl、maps.app.goo.gl', () => {
  for (const d of ['share.google', 'g.co', 'goo.gl', 'maps.app.goo.gl']) {
    assert.ok(WELL_KNOWN_REDIRECTORS.includes(d), d);
    assert.equal(isWellKnownRedirector(d), true, d);
  }
  assert.equal(isWellKnownRedirector('www.share.google'), true);
  assert.equal(isWellKnownRedirector('maps.app.goo.gl'), true);
  assert.equal(isWellKnownRedirector('google.com'), false);
  assert.equal(isWellKnownRedirector('cnyes.com'), false);
});

test('轉址本身不是最終放行站', () => {
  for (const d of ['share.google', 'g.co', 'goo.gl', 'maps.app.goo.gl', 'www.share.google']) {
    assert.equal(isWellKnownSite(d), false, d);
  }
});

test('知名站：cnyes 與子網域放行；仿冒後綴與前綴不放行', () => {
  for (const h of ['cnyes.com', 'www.cnyes.com', 'fund.cnyes.com', 'CNYES.COM']) {
    assert.equal(isWellKnownSite(h), true, h);
  }
  for (const h of ['cnyes.com.evil.xyz', 'www.cnyes.com.evil.xyz', 'fakecnyes.com', 'notcnyes.com', 'cnyes.com.evil.com']) {
    assert.equal(isWellKnownSite(h), false, h);
  }
});

test('知名站：維護者點名的新聞／財經／平台（含子網域）', () => {
  for (const h of [
    'yahoo.com', 'tw.news.yahoo.com', 'google.com', 'www.google.com', 'news.google.com',
    'youtube.com', 'm.youtube.com', 'zh.wikipedia.org',
    'udn.com', 'www.ltn.com.tw', 'www.chinatimes.com', 'www.ettoday.net', 'www.setn.com', 'www.cna.com.tw', 'www.storm.mg',
    'www.businessweekly.com.tw', 'www.cw.com.tw', 'www.moneydj.com', 'www.wantgoo.com',
    'www.investing.com', 'www.tradingview.com', 'www.bloomberg.com', 'www.reuters.com', 'www.cnbc.com',
    'www.wsj.com', 'www.ft.com', 'www.nytimes.com', 'www.bbc.com',
    'www.apple.com', 'www.microsoft.com', 'github.com', 'openai.com', 'www.anthropic.com',
    'x.com', 'www.facebook.com',
  ]) {
    assert.equal(isWellKnownSite(h), true, h);
  }
});

test('排除：使用者內容主機、短網址落地、LINE 邀請主機不放行', () => {
  for (const h of [
    'sites.google.com', 'docs.google.com', 'forms.gle', 'drive.google.com',
    'linktr.ee', 'www.linktr.ee', 'foo.notion.site', 'tally.so', 'www.tally.so',
    'bit.ly', 'reurl.cc', 'line.me', 'openchat.line.me', 'lin.ee',
  ]) {
    assert.equal(isWellKnownSite(h), false, h);
  }
});

test('落地頁 meta：知名站非邀請才 skip；邀請／官方帳號不 skip', () => {
  const ok = knownSiteLandingMeta('https://www.cnyes.com/futures/foo');
  assert.equal(ok.knownSite, true);
  assert.equal(ok.finalHost, 'www.cnyes.com');
  assert.equal(skipKnownSiteLanding({ ...ok, invite: false, lineOa: false }), true);
  assert.equal(skipKnownSiteLanding({ ...ok, invite: true, lineOa: false }), true, '頁內嵌邀請仍 skip 內文');
  assert.equal(skipKnownSiteLanding({ knownSite: false, invite: true, invitePage: true }), false);
  assert.equal(knownSiteLandingMeta('https://www.cnyes.com/x', { invite: true }).knownSite, false);
  assert.equal(knownSiteLandingMeta('https://sites.google.com/view/x').knownSite, false);
  assert.equal(knownSiteLandingMeta('https://cnyes.com.evil.xyz/x').knownSite, false);
  assert.equal(knownSiteLandingMeta('https://share.google/abc').knownSite, false);
  assert.equal(knownSiteLandingMeta('https://line.me/ti/g2/abc', { invite: true }).knownSite, false);
});

test('對照：鉅亨網期貨頁內文若不當知名站，會被判成股票推薦群（證明允許名單才是放行原因）', () => {
  assert.ok(hr9Categories(STOCK_PAGE, { nonBenignLink: true }).includes(CAT_STOCK));
});

test('排除主機輔助：sites.google.com／docs／drive／tally／linktr／notion.site', () => {
  for (const h of ['sites.google.com', 'docs.google.com', 'drive.google.com', 'tally.so', 'linktr.ee', 'foo.notion.site']) {
    assert.equal(isExcludedWellKnownHost(h), true, h);
  }
  assert.equal(isExcludedWellKnownHost('www.google.com'), false);
  assert.equal(isExcludedWellKnownHost('cnyes.com'), false);
});

test('isLineInviteUrl：只認最終網址是邀請，不認一般頁', () => {
  assert.equal(isLineInviteUrl('https://line.me/ti/g2/abc'), true);
  assert.equal(isLineInviteUrl('https://line.me/R/ti/g2/abc'), true);
  assert.equal(isLineInviteUrl('https://www.cnyes.com/with-invite'), false);
  assert.equal(isLineInviteUrl('https://share.google/vpCnyes1127'), false);
});


test('techorange.com 在 benignDomains、不在知名站名單（用來測落地主機用 benign 判斷）', () => {
  assert.ok(DEFAULT_BENIGN_DOMAINS.includes('techorange.com'));
  assert.equal(isWellKnownSite('techorange.com'), false);
  assert.equal(isWellKnownSite('www.techorange.com'), false);
});

test('skip：benignLanding 與 knownSite 一樣略過內文；邀請頁不略過', () => {
  assert.equal(skipKnownSiteLanding({ benignLanding: true, knownSite: false }), true);
  assert.equal(skipKnownSiteLanding({ benignLanding: true, invitePage: true }), false);
});

test('清類別：良性落地＋股票字眼標上的類別要清掉；文字本身成立的保留', () => {
  const landings = [{ knownSite: true, benignLanding: true, finalInvite: false }];
  const cleared = categoriesAfterBenignLanding({ cats: [CAT_STOCK], confirmed: [CAT_STOCK], textOnly: [], landings });
  assert.equal(cleared.cleared, true);
  assert.deepEqual(cleared.cats, []);
  assert.deepEqual(cleared.confirmed, []);
  const kept = categoriesAfterBenignLanding({ cats: [CAT_STOCK], confirmed: [CAT_STOCK], textOnly: [CAT_STOCK], landings });
  assert.deepEqual(kept.cats, [CAT_STOCK]);
});

test('對抗：落地是 LINE 群邀請 → 不清類別，照舊判斷', () => {
  const r = categoriesAfterBenignLanding({
    cats: [CAT_STOCK], confirmed: [CAT_STOCK], textOnly: [],
    landings: [{ finalInvite: true, knownSite: false, page: 'https://line.me/ti/g2/abc' }],
  });
  assert.equal(r.cleared, false);
  assert.deepEqual(r.cats, [CAT_STOCK]);
  const page = categoriesAfterBenignLanding({
    cats: [CAT_STOCK], confirmed: [CAT_STOCK], textOnly: [],
    landings: [{ invitePage: true, invite: true, page: '飆股報牌群' }],
  });
  assert.equal(page.cleared, false);
  assert.deepEqual(page.cats, [CAT_STOCK]);
});

test('對抗：已知詐騙網域或展開失敗 → 不清', () => {
  const landings = [{ knownSite: true, benignLanding: true }];
  assert.equal(categoriesAfterBenignLanding({ cats: [CAT_STOCK], confirmed: [CAT_STOCK], textOnly: [], landings, scamDomain: true }).cleared, false);
  assert.equal(categoriesAfterBenignLanding({ cats: [CAT_STOCK], confirmed: [CAT_STOCK], textOnly: [], landings, unrecognized: 1 }).cleared, false);
});
