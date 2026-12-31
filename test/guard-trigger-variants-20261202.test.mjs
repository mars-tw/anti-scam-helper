// 12/2 維護者 22:41「生圖 生影 可以用變體 /生圖 /生影 或是 製圖 製影 產圖 產影片」
// 單元測試：每個變體（含帶斜線、全形斜線）在開頭與開頭 @ 守衛時能觸發正確類別、提示詞正確；
// 「生影片」等長詞不會被「生影」吃掉「片」；句中出現不觸發；生圖／生影片互不誤判；原有前綴仍可用。
// 不連外網、不呼叫 Agnes。
import assert from 'node:assert/strict';
import test from 'node:test';
import { IMAGE_GEN_DEFAULTS, imageGenConfig, parseImageCommand, prefixesLongestFirst, stripLeadingSelfMention } from '../guard/image-gen.mjs';
import { VIDEO_GEN_DEFAULTS, videoGenConfig } from '../guard/video-gen.mjs';

const IMG = IMAGE_GEN_DEFAULTS.prefixes;
const VID = VIDEO_GEN_DEFAULTS.prefixes;
const SELF = 'uGuard';
const isSelf = (m) => m?.userId === SELF;
const at = (label, rest, userId = SELF) => {
  const text = `${label} ${rest}`;
  return { text, mentions: [{ start: 0, end: label.length, userId }] };
};

const IMAGE_VARIANTS = ['/畫', '/生圖', '生圖', '/製圖', '製圖', '/產圖', '產圖'];
const VIDEO_VARIANTS = ['/生影片', '生影片', '/製影片', '製影片', '/產影片', '產影片', '/生影', '生影', '/製影', '製影', '/產影', '產影', '/影片'];

test('預設前綴含全部變體（含帶斜線），並保留原本 /畫、生圖、/影片、生影片', () => {
  for (const p of IMAGE_VARIANTS) assert.ok(IMG.includes(p), p);
  for (const p of VIDEO_VARIANTS) assert.ok(VID.includes(p), p);
  assert.deepEqual(imageGenConfig().prefixes, IMG);
  const v = videoGenConfig({}, imageGenConfig({ enabled: true, chats: ['cA'] }));
  assert.deepEqual(v.prefixes, VID);
  // 生圖前綴與生影片前綴沒有交集，設定過濾不會誤刪
  assert.equal(IMG.filter((p) => VID.includes(p)).length, 0);
});

test('前綴由長到短：陣列即使短的在前，「生影片／製影片／產影片」也不會把「片」吃進提示詞', () => {
  const shortFirst = ['生影', '製影', '產影', '/生影', '/製影', '/產影', '生影片', '製影片', '產影片', '/生影片', '/製影片', '/產影片'];
  const ordered = prefixesLongestFirst(shortFirst);
  const idx = (p) => ordered.indexOf(p);
  assert.ok(idx('生影片') < idx('生影'));
  assert.ok(idx('製影片') < idx('製影'));
  assert.ok(idx('產影片') < idx('產影'));
  assert.ok(idx('/生影片') < idx('/生影'));
  for (const [text, prefix, prompt] of [
    ['生影片 海浪', '生影片', '海浪'],
    ['製影片：夕陽', '製影片', '夕陽'],
    ['產影片　一隻柴犬在跑', '產影片', '一隻柴犬在跑'],
    ['/生影片 星空', '/生影片', '星空'],
    ['/製影片 海', '/製影片', '海'],
    ['/產影片 林道', '/產影片', '林道'],
    ['生影 海浪', '生影', '海浪'],
    ['製影 夕陽', '製影', '夕陽'],
    ['產影 柴犬', '產影', '柴犬'],
  ]) {
    assert.deepEqual(parseImageCommand(text, shortFirst), { prefix, prompt }, text);
  }
});

test('每個生圖變體（含帶斜線、全形斜線）在開頭能觸發，提示詞正確；只打前綴則提示詞為空', () => {
  for (const prefix of IMAGE_VARIANTS) {
    assert.deepEqual(parseImageCommand(`${prefix} 一隻貓`, IMG), { prefix, prompt: '一隻貓' }, prefix);
    assert.deepEqual(parseImageCommand(`${prefix}`, IMG), { prefix, prompt: '' }, `${prefix} 空`);
    assert.deepEqual(parseImageCommand(`  ${prefix}：太空人`, IMG), { prefix, prompt: '太空人' }, `${prefix} 冒號`);
    const fw = prefix.startsWith('/') ? `／${prefix.slice(1)}` : prefix;
    assert.deepEqual(parseImageCommand(`${fw}　海邊`, IMG), { prefix, prompt: '海邊' }, fw);
  }
});

test('每個生影片變體（含帶斜線、全形斜線）在開頭能觸發正確類別，提示詞不含被吃掉的「片」', () => {
  for (const prefix of VIDEO_VARIANTS) {
    assert.deepEqual(parseImageCommand(`${prefix} 一隻柴犬在海邊奔跑`, VID), { prefix, prompt: '一隻柴犬在海邊奔跑' }, prefix);
    assert.deepEqual(parseImageCommand(`${prefix}`, VID), { prefix, prompt: '' }, `${prefix} 空`);
    const fw = prefix.startsWith('/') ? `／${prefix.slice(1)}` : prefix;
    assert.deepEqual(parseImageCommand(`${fw} 煙火`, VID), { prefix, prompt: '煙火' }, fw);
  }
});

test('每個變體在開頭 @ 守衛之後也能觸發；提示詞正確；strippedMentions 會記這個 mention', () => {
  const cases = [
    ...IMAGE_VARIANTS.map((p) => [p, IMG]),
    ...VIDEO_VARIANTS.map((p) => [p, VID]),
  ];
  for (const [prefix, list] of cases) {
    const { text, mentions } = at('@假機器人', `${prefix} 一隻貓`);
    const got = parseImageCommand(text, list, { mentions, isSelf });
    assert.ok(got, `${prefix} @守衛`);
    assert.equal(got.prefix, prefix);
    assert.equal(got.prompt, '一隻貓');
    assert.equal(got.strippedMentions.length, 1);
    assert.equal(got.strippedMentions[0].userId, SELF);
    // 全形斜線＋前面空白
    const fw = prefix.startsWith('/') ? `／${prefix.slice(1)}` : prefix;
    const padded = `  @假機器人  ${fw}：夕陽`;
    const mentions2 = [{ start: 2, end: 2 + '@假機器人'.length, userId: SELF }];
    const got2 = parseImageCommand(padded, list, { mentions: mentions2, isSelf });
    assert.deepEqual({ prefix: got2.prefix, prompt: got2.prompt }, { prefix, prompt: '夕陽' }, `${prefix} @守衛 全形`);
  }
});

test('句中出現變體不觸發；開頭 @別人 再接下指令也不算；@ 守衛在句子中間不算', () => {
  const mid = [
    '我想產圖 一隻貓',
    '請幫我製圖：海邊',
    '今天生圖功能好用嗎',
    '有人會用製影片 做海浪嗎',
    '討論一下產影片 和 生影 哪個好',
    '這部片是產影片 做的',
    '先吃飯再 /生圖 貓',
    '看完再 /影片 夕陽',
    '其實生影片 很好用',
  ];
  for (const text of mid) {
    assert.equal(parseImageCommand(text, IMG), null, `圖 ${text}`);
    assert.equal(parseImageCommand(text, VID), null, `影 ${text}`);
  }
  // 前綴後沒有空白／冒號
  assert.equal(parseImageCommand('產圖貓', IMG), null);
  assert.equal(parseImageCommand('生影片夕陽', VID), null);
  assert.equal(parseImageCommand('生影夕陽', VID), null);
  assert.equal(parseImageCommand('/畫畫課', IMG), null);

  const other = at('@小明', '產圖 一隻貓', 'uOther');
  assert.equal(parseImageCommand(other.text, IMG, { mentions: other.mentions, isSelf }), null, '@別人 產圖');
  const midAt = '今天天氣好 @假機器人 產圖 一隻貓';
  const midMention = [{ start: '今天天氣好 '.length, end: '今天天氣好 '.length + '@假機器人'.length, userId: SELF }];
  assert.equal(parseImageCommand(midAt, IMG, { mentions: midMention, isSelf }), null, '@守衛在句中');
});

test('生圖類與生影類互不誤判', () => {
  for (const prefix of IMAGE_VARIANTS) {
    const text = `${prefix} 一隻貓`;
    assert.ok(parseImageCommand(text, IMG), `${prefix} 應為圖`);
    assert.equal(parseImageCommand(text, VID), null, `${prefix} 不該是影`);
  }
  for (const prefix of VIDEO_VARIANTS) {
    const text = `${prefix} 海浪`;
    assert.ok(parseImageCommand(text, VID), `${prefix} 應為影`);
    assert.equal(parseImageCommand(text, IMG), null, `${prefix} 不該是圖`);
  }
});

test('stripLeadingSelfMention 只去掉開頭的本帳號 mention', () => {
  const { text, mentions } = at('@假機器人', '產圖 貓');
  const got = stripLeadingSelfMention(text, mentions, isSelf);
  assert.equal(got.text.trim(), '產圖 貓');
  assert.equal(got.strippedMentions[0].userId, SELF);
  const none = stripLeadingSelfMention(text, mentions, () => false);
  assert.equal(none.text, text);
  assert.deepEqual(none.strippedMentions, []);
});
