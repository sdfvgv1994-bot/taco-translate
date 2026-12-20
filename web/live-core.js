/* 對譯 即時模式的規則（大腦）：純函式，不碰畫面、不碰網路。瀏覽器掛在 window.LiveCore，node 測試用 require。
 *
 * 即時模式怎麼省 Gemini 額度：
 * - 講話途中的「臨時字」只顯示，不送翻譯；講完一句、停一下，才算一句。
 * - 同一時間只送一個請求；上一個還沒回來、或離上次送出還不夠久，講完的句子先排隊，下次併成一次送。
 * - Gemini 至少隔 4 秒送一次（一分鐘最多 15 次），撞到每分鐘上限就照 Google 說的秒數暫停，字先記著。
 */
(function (root) {
  'use strict';

  var MAX_LINES = 100;              // 畫面上最多留幾句，太多手機會卡
  var MAX_SEND = 1000;              // 一次送出最多幾個字（跟打字翻譯一樣）
  var MIN_GAP_MS = { gemini: 4000, azure: 1000, mymemory: 1500 };
  var IDLE_STOP_MS = 120000;        // 兩分鐘都沒聽到人講話就自動關，省電
  var LOOP_WINDOW_MS = 6000, LOOP_MAX = 5;   // 收音一直秒開秒關（手機出問題）就停，免得一直空轉
  var DEFAULT_PAUSE_SEC = 30;

  function clean(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  /* 幾句併成一次送時，中間放什麼：中文用逗號、日文用頓號，其他語言用空白 */
  function joiner(langId) {
    if (langId === 'zh' || langId === 'zhs' || langId === 'yue') return '，';
    if (langId === 'ja') return '、';
    return ' ';
  }
  function joinPhrases(parts, langId) {
    return parts.map(clean).filter(Boolean).join(joiner(langId));
  }

  /* 語音辨識的結果 → 已經確定的字、還在變的臨時字。list 是 [{ final: true/false, text: '...' }] */
  function readResults(list) {
    var fin = '', tmp = '';
    (list || []).forEach(function (r) {
      if (!r) return;
      if (r.final) fin += r.text || ''; else tmp += r.text || '';
    });
    return { final: clean(fin), interim: clean(tmp) };
  }
  /* 這一輪收音結束：有確定的字就用確定的；手機有時只給臨時字就結束，那就照用臨時字 */
  function phraseOnEnd(finalText, interimText) {
    return clean(finalText) || clean(interimText);
  }

  /* ---------- 句子清單：一句一筆 { id, src, dst, state, err } ----------
   * state：queued 排隊中、sending 翻譯中、done 翻好、failed 失敗 */
  function cleanLines(lines) {
    if (!Array.isArray(lines)) return [];
    return lines.filter(function (l) { return l && typeof l.id === 'string' && typeof l.src === 'string'; });
  }
  /* 每句記下當時的語言方向：講完馬上按「換方向」，排隊中的那句還是照原本的方向翻 */
  function addPhrase(lines, text, id, from, to, max) {
    var t = clean(text);
    var out = cleanLines(lines).slice();
    if (!t) return out;
    out.push({ id: id, src: t, dst: '', state: 'queued', err: '', from: from, to: to });
    return trimLines(out, max || MAX_LINES);
  }
  /* 太多句時從最舊的、已經結束的開始丟；排隊中和翻譯中的不能丟 */
  function trimLines(lines, max) {
    var out = lines.slice();
    var i = 0;
    while (out.length > max && i < out.length) {
      if (out[i].state === 'done' || out[i].state === 'failed') out.splice(i, 1); else i++;
    }
    return out;
  }
  function isBusy(lines) {
    return cleanLines(lines).some(function (l) { return l.state === 'sending'; });
  }
  /* 挑下一批要送的：最前面連續排隊、語言方向一樣的幾句，併起來不超過 maxLen */
  function pickBatch(lines, maxLen) {
    var list = cleanLines(lines), lim = maxLen || MAX_SEND;
    var start = -1;
    for (var i = 0; i < list.length; i++) { if (list[i].state === 'queued') { start = i; break; } }
    if (start < 0) return null;
    var from = list[start].from, to = list[start].to, langId = from;
    var ids = [], parts = [];
    for (var j = start; j < list.length && list[j].state === 'queued' && list[j].from === from && list[j].to === to; j++) {
      var next = parts.concat([list[j].src]);
      if (parts.length && joinPhrases(next, langId).length > lim) break;
      ids.push(list[j].id); parts = next;
    }
    var text = joinPhrases(parts, langId);
    if (text.length > lim) text = text.slice(0, lim);   // 單獨一句就太長：只送得了前面
    return { ids: ids, text: text, from: from, to: to };
  }
  /* 送出：這一批併成第一句，其他幾句拿掉（畫面上變成一段） */
  function markSending(lines, ids, text) {
    if (!ids || !ids.length) return cleanLines(lines);
    var first = ids[0], rest = ids.slice(1);
    return cleanLines(lines).filter(function (l) { return rest.indexOf(l.id) === -1; }).map(function (l) {
      return l.id === first ? Object.assign({}, l, { src: text, dst: '', state: 'sending', err: '' }) : l;
    });
  }
  function setLine(lines, id, patch) {
    return cleanLines(lines).map(function (l) { return l.id === id ? Object.assign({}, l, patch) : l; });
  }
  function markDone(lines, id, dst) { return setLine(lines, id, { dst: clean(dst), state: 'done', err: '' }); }
  function markFailed(lines, id, msg) { return setLine(lines, id, { state: 'failed', err: clean(msg) || '翻譯失敗' }); }
  function requeue(lines, id) { return setLine(lines, id, { state: 'queued', err: '' }); }
  /* 停掉時還在排隊的句子：標成「沒翻到」，畫面看得到原文 */
  function dropQueued(lines) {
    return cleanLines(lines).map(function (l) {
      return l.state === 'queued' || l.state === 'sending' ? Object.assign({}, l, { state: 'failed', err: '已停止，這句沒翻到' }) : l;
    });
  }

  /* 還要等多久才能送下一個（毫秒，0 = 現在就能送） */
  function waitMs(now, lastSentAt, pausedUntil, provider) {
    var gap = MIN_GAP_MS[provider] != null ? MIN_GAP_MS[provider] : 1500;
    var ready = Math.max((lastSentAt || 0) + gap, pausedUntil || 0);
    return Math.max(0, ready - now);
  }

  /* 翻譯失敗怎麼辦：
   * pause = 每分鐘上限，暫停幾秒，這句放回排隊，繼續收音
   * stop  = 今天的額度用完、要付款、或分不出來的額度問題，整個停下來（不然每句都失敗）
   * line  = 只有這句失敗（網路斷一下之類），標紅字，繼續收音 */
  function translateErrorAction(e) {
    if (e && e.quota === 'minute') return { action: 'pause', sec: e.retrySec > 0 && e.retrySec <= 120 ? e.retrySec : DEFAULT_PAUSE_SEC };
    if (e && e.quota) return { action: 'stop' };
    return { action: 'line' };
  }

  /* 語音辨識的錯誤：restart = 沒事，接著收音；stop = 停下來並告訴使用者原因；ignore = 我們自己按停的 */
  var SPEECH_STOP = {
    'not-allowed': '麥克風沒有開放權限，到瀏覽器設定允許後再試',
    'service-not-allowed': '麥克風沒有開放權限，到瀏覽器設定允許後再試',
    'audio-capture': '找不到麥克風',
    'network': '語音辨識需要網路，連上網路後再開',
    'language-not-supported': '這支手機的語音輸入不支援這個語言，換一個語言試試'
  };
  function speechErrorAction(code) {
    if (code === 'aborted') return { action: 'ignore' };
    if (code === 'no-speech') return { action: 'restart' };
    if (SPEECH_STOP[code]) return { action: 'stop', msg: SPEECH_STOP[code] };
    return { action: 'restart' };
  }

  /* 要不要自動關掉收音：太久沒聽到人講話，或一直秒開秒關 */
  function autoStop(now, lastHeardAt, recentEnds) {
    if (lastHeardAt && now - lastHeardAt > IDLE_STOP_MS) return { stop: true, msg: '兩分鐘沒聽到聲音，先幫你關掉收音，要用再按一次' };
    var quick = (recentEnds || []).filter(function (t) { return now - t <= LOOP_WINDOW_MS; });
    if (quick.length >= LOOP_MAX) return { stop: true, msg: '收音一直被手機中斷，先停下來，等一下再按一次試試' };
    return { stop: false, msg: '' };
  }

  /* 上下分割畫面：一句話在某一半要顯示什麼。
   * 每一半只看自己的語言：自己講的顯示原文（小字），對方講的顯示翻好的譯文（大字）。
   * owner = 這一半是 App 主人（下半部，看得懂中文的說明）；上半部給對方，只用符號，不放中文說明。 */
  function halfView(l, lang, owner) {
    var failed = l.state === 'failed', done = l.state === 'done';
    if (l.from === lang || l.to !== lang) {
      return { kind: 'self', text: l.src, note: failed ? (owner ? l.err : '✕') : '', state: failed ? 'err' : 'ok' };
    }
    if (done) return { kind: 'other', text: l.dst, note: '', state: 'ok' };
    if (failed) return { kind: 'other', text: owner ? l.err : '✕', note: '', state: 'err' };
    return { kind: 'other', text: '…', note: '', state: 'wait' };
  }

  /* 「複製全部」的文字：一句原文、一句譯文 */
  function transcriptText(lines) {
    return cleanLines(lines).filter(function (l) { return l.state === 'done'; })
      .map(function (l) { return l.src + '\n' + l.dst; }).join('\n\n');
  }

  /* 即時模式自己的小設定（存在手機） */
  function cleanPrefs(p) {
    return { speak: !!(p && p.speak === true) };
  }

  var LiveCore = {
    MAX_LINES: MAX_LINES, MAX_SEND: MAX_SEND, MIN_GAP_MS: MIN_GAP_MS, IDLE_STOP_MS: IDLE_STOP_MS,
    LOOP_WINDOW_MS: LOOP_WINDOW_MS, LOOP_MAX: LOOP_MAX, DEFAULT_PAUSE_SEC: DEFAULT_PAUSE_SEC,
    clean: clean, joiner: joiner, joinPhrases: joinPhrases, readResults: readResults, phraseOnEnd: phraseOnEnd,
    cleanLines: cleanLines, addPhrase: addPhrase, trimLines: trimLines, isBusy: isBusy, pickBatch: pickBatch,
    markSending: markSending, markDone: markDone, markFailed: markFailed, requeue: requeue, dropQueued: dropQueued,
    waitMs: waitMs, translateErrorAction: translateErrorAction, speechErrorAction: speechErrorAction,
    autoStop: autoStop, transcriptText: transcriptText, cleanPrefs: cleanPrefs, halfView: halfView
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = LiveCore;
  else root.LiveCore = LiveCore;
})(typeof window !== 'undefined' ? window : this);
