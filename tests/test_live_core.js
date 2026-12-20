'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../web/live-core.js');

const add = (lines, text, id, from = 'zh', to = 'en') => L.addPhrase(lines, text, id, from, to, L.MAX_LINES);

test('語音結果：分出確定的字和臨時字；結束時只有臨時字也照用', () => {
  const got = L.readResults([{ final: true, text: '你好 ' }, { final: false, text: '我要' }, { final: false, text: ' 一杯' }]);
  assert.equal(got.final, '你好');
  assert.equal(got.interim, '我要 一杯');
  assert.equal(L.phraseOnEnd('', '  外送到了 '), '外送到了');
  assert.equal(L.phraseOnEnd('確定的', '臨時的'), '確定的');
  assert.equal(L.phraseOnEnd('', ''), '');
  assert.deepEqual(L.readResults(null), { final: '', interim: '' });
});

test('加句子：空白的不加；每句記下語言方向', () => {
  let lines = add([], '   ', 'a');
  assert.equal(lines.length, 0);
  lines = add(lines, '你好', 'a');
  assert.deepEqual(lines[0], { id: 'a', src: '你好', dst: '', state: 'queued', err: '', from: 'zh', to: 'en' });
});

test('併句：連續排隊、同方向的幾句併成一次送，中文用逗號、英文用空白', () => {
  let lines = add([], '你好', 'a');
  lines = add(lines, '我是外送員', 'b');
  lines = add(lines, 'hello', 'c', 'en', 'zh');          // 換方向後講的
  const b = L.pickBatch(lines, 1000);
  assert.deepEqual(b.ids, ['a', 'b']);
  assert.equal(b.text, '你好，我是外送員');
  assert.equal(b.from, 'zh'); assert.equal(b.to, 'en');
  assert.equal(L.joinPhrases(['hi', 'there'], 'en'), 'hi there');
  assert.equal(L.joinPhrases(['こんにちは', 'ありがとう'], 'ja'), 'こんにちは、ありがとう');
});

test('併句：送出後併成一段；翻好、失敗、放回排隊', () => {
  let lines = add(add(add([], '一', 'a'), '二', 'b'), '三', 'c');
  const b = L.pickBatch(lines, 1000);
  lines = L.markSending(lines, b.ids, b.text);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].state, 'sending');
  assert.equal(lines[0].src, '一，二，三');
  assert.equal(lines[0].from, 'zh');
  assert.ok(L.isBusy(lines));
  assert.equal(L.pickBatch(lines, 1000), null, '沒有排隊的就不送');
  assert.equal(L.markDone(lines, 'a', ' one ')[0].dst, 'one');
  assert.equal(L.markFailed(lines, 'a', '')[0].err, '翻譯失敗');
  assert.equal(L.requeue(lines, 'a')[0].state, 'queued');
});

test('併句：超過字數上限就分兩次送；單獨一句太長只送前面', () => {
  let lines = add(add([], 'a'.repeat(600), 'a', 'en', 'zh'), 'b'.repeat(600), 'b', 'en', 'zh');
  let b = L.pickBatch(lines, 1000);
  assert.deepEqual(b.ids, ['a']);
  lines = add([], 'c'.repeat(1500), 'c', 'en', 'zh');
  b = L.pickBatch(lines, 1000);
  assert.equal(b.text.length, 1000);
});

test('句子太多：只丟最舊的、已經結束的；排隊和翻譯中的不丟', () => {
  let lines = [];
  for (let i = 0; i < 5; i++) lines = L.addPhrase(lines, 's' + i, 'x' + i, 'zh', 'en', 3);
  assert.equal(lines.length, 5, '都還在排隊，一句都不能丟');
  lines = L.markDone(lines, 'x0', 'd'); lines = L.markDone(lines, 'x1', 'd');
  lines = L.addPhrase(lines, 's5', 'x5', 'zh', 'en', 3);
  assert.deepEqual(lines.map((l) => l.id), ['x2', 'x3', 'x4', 'x5']);
});

test('停止：排隊和翻譯中的標成沒翻到，翻好的留著', () => {
  let lines = L.markDone(add([], '一', 'a'), 'a', 'one');
  lines = add(lines, '二', 'b');
  const out = L.dropQueued(lines);
  assert.equal(out[0].state, 'done');
  assert.equal(out[1].state, 'failed');
  assert.match(out[1].err, /沒翻到/);
});

test('送出頻率：Gemini 至少隔 4 秒，暫停時等到暫停結束', () => {
  assert.equal(L.waitMs(10000, 0, 0, 'gemini'), 0);
  assert.equal(L.waitMs(10000, 8000, 0, 'gemini'), 2000);
  assert.equal(L.waitMs(10000, 8000, 0, 'azure'), 0);
  assert.equal(L.waitMs(10000, 9000, 0, 'mymemory'), 500);
  assert.equal(L.waitMs(10000, 0, 25000, 'gemini'), 15000);
  assert.equal(L.waitMs(10000, 9000, 0, '不知道'), 500);
  assert.ok(60000 / L.MIN_GAP_MS.gemini <= 15, 'Gemini 一分鐘最多 15 次');
});

test('翻譯出錯：每分鐘上限先暫停，今天用完或要付款就停，其他只標那一句', () => {
  const minute = Object.assign(new Error('x'), { quota: 'minute', retrySec: 34 });
  assert.deepEqual(L.translateErrorAction(minute), { action: 'pause', sec: 34 });
  assert.deepEqual(L.translateErrorAction(Object.assign(new Error('x'), { quota: 'minute' })), { action: 'pause', sec: L.DEFAULT_PAUSE_SEC });
  assert.deepEqual(L.translateErrorAction(Object.assign(new Error('x'), { quota: 'minute', retrySec: 999 })), { action: 'pause', sec: L.DEFAULT_PAUSE_SEC });
  for (const q of ['day', 'billing', 'unknown']) assert.equal(L.translateErrorAction(Object.assign(new Error('x'), { quota: q })).action, 'stop');
  assert.equal(L.translateErrorAction(new TypeError('Failed to fetch')).action, 'line');
  assert.equal(L.translateErrorAction(null).action, 'line');
});

test('語音辨識出錯：沒聽到就再聽；權限、沒網路、不支援就停並說原因', () => {
  assert.equal(L.speechErrorAction('no-speech').action, 'restart');
  assert.equal(L.speechErrorAction('aborted').action, 'ignore');
  assert.equal(L.speechErrorAction('怪怪的').action, 'restart');
  for (const c of ['not-allowed', 'service-not-allowed', 'audio-capture', 'network', 'language-not-supported']) {
    const a = L.speechErrorAction(c);
    assert.equal(a.action, 'stop', c);
    assert.ok(a.msg, c);
  }
});

test('自動關收音：兩分鐘沒聲音，或一直秒開秒關', () => {
  assert.equal(L.autoStop(100000, 50000, []).stop, false);
  assert.equal(L.autoStop(200000, 50000, []).stop, true);
  const now = 100000;
  assert.equal(L.autoStop(now, now, [now - 1000, now - 2000, now - 3000, now - 4000]).stop, false);
  assert.equal(L.autoStop(now, now, [now - 1000, now - 2000, now - 3000, now - 4000, now - 5000]).stop, true);
  assert.equal(L.autoStop(now, now, [now - 10000, now - 20000, now - 30000, now - 40000, now - 50000]).stop, false, '很久以前的不算');
});

test('複製全部：只複製翻好的，一句原文一句譯文', () => {
  let lines = L.markDone(add([], '你好', 'a'), 'a', 'Hello');
  lines = add(lines, '還在排隊', 'b');
  assert.equal(L.transcriptText(lines), '你好\nHello');
  assert.equal(L.transcriptText(null), '');
});

test('即時設定：壞資料打得開，預設不自動念', () => {
  assert.deepEqual(L.cleanPrefs(null), { speak: false });
  assert.deepEqual(L.cleanPrefs('壞掉'), { speak: false });
  assert.deepEqual(L.cleanPrefs({ speak: 'yes' }), { speak: false });
  assert.deepEqual(L.cleanPrefs({ speak: true }), { speak: true });
  assert.deepEqual(L.cleanLines('壞掉'), []);
  assert.deepEqual(L.cleanLines([null, { id: 1 }, { id: 'a', src: 'x' }]), [{ id: 'a', src: 'x' }]);
});

test('檔案檢查：即時積木有 slot、離線清單跟實際檔案一致、沒有 / 開頭的路徑', () => {
  const web = path.join(__dirname, '..', 'web');
  const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
  const block = fs.readFileSync(path.join(web, 'live-block.js'), 'utf8');
  const slot = block.match(/slotId: '([^']+)'/)[1];
  assert.ok(html.includes('id="' + slot + '"'), '積木的 slot 要在 index.html');
  const at = (f) => html.indexOf('<script src="' + f + '">');
  assert.ok(at('core.js') >= 0 && at('core.js') < at('live-core.js') && at('live-core.js') < at('live-block.js') && at('live-block.js') < at('app.js'), '載入順序：規則 → 積木 → app');
  const sw = fs.readFileSync(path.join(web, 'sw.js'), 'utf8');
  const files = JSON.parse(sw.match(/var FILES = (\[[^\]]+\])/)[1].replace(/'/g, '"'));
  for (const f of files) if (f !== './') assert.ok(fs.existsSync(path.join(web, f)), 'sw.js 清單裡的 ' + f + ' 要存在');
  for (const f of fs.readdirSync(web).filter((n) => /\.(js|css|html)$/.test(n) && n !== 'sw.js')) assert.ok(files.includes(f), f + ' 要在離線清單');
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.ok(!m[1].startsWith('/'), m[1]);
  assert.ok(html.includes('data-view="viewLive"'), '下面要有「即時」分頁');
});

test('上下分割：每一半只看自己的語言；上半部不放中文說明', () => {
  const mine = L.markDone(add([], '你好', 'a', 'zh', 'en'), 'a', 'Hello')[0];
  assert.deepEqual(L.halfView(mine, 'zh', true), { kind: 'self', text: '你好', note: '', state: 'ok' });
  assert.deepEqual(L.halfView(mine, 'en', false), { kind: 'other', text: 'Hello', note: '', state: 'ok' });
  const theirs = add([], 'where', 'b', 'en', 'zh')[0];
  assert.deepEqual(L.halfView(theirs, 'zh', true), { kind: 'other', text: '…', note: '', state: 'wait' });
  assert.equal(L.halfView(theirs, 'en', false).kind, 'self');
  const bad = L.markFailed(add([], '你好', 'c', 'zh', 'en'), 'c', '連不上')[0];
  assert.equal(L.halfView(bad, 'zh', true).note, '連不上');
  assert.deepEqual(L.halfView(bad, 'en', false), { kind: 'other', text: '✕', note: '', state: 'err' });
  const old = L.markDone(add([], 'bonjour', 'd', 'fr', 'ja'), 'd', 'こんにちは')[0];   // 之前換過語言的句子
  assert.equal(L.halfView(old, 'zh', true).text, 'bonjour');
});
