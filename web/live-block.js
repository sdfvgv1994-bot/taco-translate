/* 對譯 即時模式積木：對著手機講話，每講完一句停一下，譯文自動跑出來。
 * 只畫自己的 slot（#slot-live）；翻譯、語言、提示框都透過 app.js 給的 bridge，不直接碰別的畫面。
 * 規則（什麼時候送、幾句併一次、出錯怎麼辦）都在 live-core.js。 */
(function (root) {
  'use strict';
  var L = root.LiveCore;
  var K_PREFS = 'taco-translate:v1:live';

  var TEMPLATE =
    '<header class="top"><h1>即時</h1><span class="tag" data-r="tag"></span></header>' +
    '<div class="live-pair">' +
      '<select class="pill" data-r="from" aria-label="我講的語言"></select>' +
      '<button type="button" class="round swap" data-r="swap" aria-label="兩邊語言對調">' +
        '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h16"/><path d="M16 4l4 4-4 4"/><path d="M20 16H4"/><path d="M8 12l-4 4 4 4"/></svg>' +
      '</button>' +
      '<select class="pill" data-r="to" aria-label="翻成的語言"></select>' +
    '</div>' +
    '<div class="live-list" data-r="list"></div>' +
    '<p class="live-heard" data-r="heard" hidden></p>' +
    '<p class="status" data-r="status" role="status"></p>' +
    '<div class="live-mics">' +
      '<button type="button" class="live-mic" data-r="micA" aria-pressed="false">' +
        '<span class="mic"><svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg></span><span class="live-mic-name" data-r="nameA"></span>' +
      '</button>' +
      '<button type="button" class="live-mic other" data-r="micB" aria-pressed="false">' +
        '<span class="mic"><svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg></span><span class="live-mic-name" data-r="nameB"></span>' +
      '</button>' +
    '</div>' +
    '<div class="live-tools">' +
      '<label class="live-opt"><input type="checkbox" data-r="speak"> 自動念譯文</label>' +
      '<button type="button" class="act" data-r="copy" disabled>複製全部</button>' +
      '<button type="button" class="act" data-r="clear" disabled>清除</button>' +
    '</div>';

  var liveBlock = {
    id: 'live', name: '即時模式', icon: '🎙️', version: '1.1.0',
    description: '雙向麥克風：左邊我講、右邊對方講，講完一句停一下，譯文自動跑出來', slotId: 'slot-live', required: false,

    mount: function (ctx) {
      var slot = ctx.slot, bus = ctx.bus, bridge = ctx.bridge;
      var SR = root.SpeechRecognition || root.webkitSpeechRecognition;
      slot.innerHTML = TEMPLATE;                       // 固定的版型，沒有外來文字
      var r = {};
      Array.prototype.forEach.call(slot.querySelectorAll('[data-r]'), function (n) { r[n.getAttribute('data-r')] = n; });

      var prefs = L.cleanPrefs(bridge.load(K_PREFS));
      var lines = [], nextId = 0;
      var side = null, rec = null, sessionStart = 0, heardFinal = '', heardTmp = '';
      var lastHeardAt = 0, recentEnds = [], restartTimer = null;
      var lastSentAt = 0, pausedUntil = 0, sendTimer = null, aborter = null, sendingId = null;
      var speakingCount = 0, wakeLock = null, armedClear = false, statusMsg = '', statusErr = false;
      var offs = [];

      /* ---------- 畫面 ---------- */
      function setStatus(msg, isErr) {
        statusMsg = msg || ''; statusErr = !!isErr;
        r.status.textContent = statusMsg;
        r.status.className = 'status' + (statusErr ? ' err' : '');
      }
      /* 現在這一邊：聽哪個語言、翻成哪個語言 */
      function direction(sd) {
        var p = bridge.getPair();
        return sd === 'b' ? { from: p.to, to: p.from } : { from: p.from, to: p.to };
      }
      function idleStatus() {
        if (side) setStatus('正在聽' + bridge.langName(direction(side).from) + '…講完一句停一下，就會翻成' + bridge.langName(direction(side).to));
        else if (!statusErr) setStatus('');
      }
      function renderPair() {
        var p = bridge.getPair();
        r.from.value = p.from; r.to.value = p.to;
        r.nameA.textContent = bridge.langName(p.from);
        r.nameB.textContent = bridge.langName(p.to);
        r.micA.setAttribute('aria-label', '我講' + bridge.langName(p.from));
        r.micB.setAttribute('aria-label', '對方講' + bridge.langName(p.to));
        r.tag.textContent = bridge.providerName(bridge.provider());
      }
      function stateText(l) {
        if (l.state === 'queued') return '排隊中…';
        if (l.state === 'sending') return '翻譯中…';
        if (l.state === 'failed') return l.err;
        return l.dst;
      }
      function renderList() {
        var box = r.list;
        var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
        box.textContent = '';
        if (!lines.length) {
          var hint = document.createElement('p');
          hint.className = 'live-hint';
          hint.textContent = SR
            ? '按左邊的麥克風講' + bridge.langName(bridge.getPair().from) + '，按右邊的麥克風給對方講' + bridge.langName(bridge.getPair().to) + '。每講完一句停一下，譯文就會自己跑出來。'
            : '這個瀏覽器不支援語音輸入，請改用 Chrome 開對譯。';
          box.appendChild(hint);
        }
        var mine = bridge.getPair().from;
        lines.forEach(function (l) {
          var row = document.createElement('div');
          row.className = 'live-line' + (l.from && l.from !== mine ? ' them' : '');   // 對方講的靠右
          var src = document.createElement('p'); src.className = 'live-src'; src.dir = 'auto'; src.textContent = l.src;
          var dst = document.createElement('p'); dst.dir = 'auto';
          dst.className = 'live-dst' + (l.state === 'done' ? '' : l.state === 'failed' ? ' err' : ' wait');
          dst.textContent = stateText(l);
          row.appendChild(src); row.appendChild(dst); box.appendChild(row);
        });
        if (nearBottom) box.scrollTop = box.scrollHeight;
        var hasDone = lines.some(function (l) { return l.state === 'done'; });
        r.copy.disabled = !hasDone;
        r.clear.disabled = !lines.length;
        r.clear.textContent = armedClear ? '再按一次清除' : '清除';
        r.clear.classList.toggle('armed', armedClear);
      }
      function renderToggle() {
        r.micA.setAttribute('aria-pressed', side === 'a' ? 'true' : 'false');
        r.micB.setAttribute('aria-pressed', side === 'b' ? 'true' : 'false');
      }
      function showHeard(text) {
        r.heard.textContent = text ? '聽到：' + text : '';
        r.heard.hidden = !text;
      }

      /* ---------- 翻譯（排隊、併句、控制頻率） ---------- */
      function pump() {
        clearTimeout(sendTimer); sendTimer = null;
        if (L.isBusy(lines)) return;
        var batch = L.pickBatch(lines, bridge.maxLen);
        if (!batch) return;
        var wait = L.waitMs(Date.now(), lastSentAt, pausedUntil, bridge.provider());
        if (wait > 0) { sendTimer = setTimeout(pump, wait); return; }
        send(batch);
      }
      function send(batch) {
        var id = batch.ids[0];
        lines = L.markSending(lines, batch.ids, batch.text);
        lastSentAt = Date.now(); sendingId = id;
        renderList();
        aborter = typeof AbortController !== 'undefined' ? new AbortController() : null;
        bridge.translate(batch.text, batch.from, batch.to, aborter && aborter.signal).then(function (dst) {
          if (sendingId !== id) return;                 // 中途按了清除
          sendingId = null; aborter = null;
          lines = L.markDone(lines, id, dst);
          renderList();
          if (prefs.speak) say(dst, batch.to);
          pump();
        }, function (e) {
          if (sendingId !== id) return;
          sendingId = null; aborter = null;
          if (e && e.name === 'AbortError') return;
          var act = L.translateErrorAction(e);
          if (act.action === 'pause') {
            lines = L.requeue(lines, id);
            pausedUntil = Date.now() + act.sec * 1000;
            setStatus('Gemini 每分鐘的次數到了，講的話先記著，大約 ' + act.sec + ' 秒後接著翻。');
            setTimeout(function () { if (Date.now() >= pausedUntil) idleStatus(); }, act.sec * 1000 + 50);
            renderList(); pump();
            return;
          }
          var msg = e && e.name === 'TypeError' ? '連不上翻譯服務，檢查一下網路。' : (e && e.message) || '翻譯失敗。';
          lines = L.markFailed(lines, id, msg);
          if (act.action === 'stop') {
            lines = L.dropQueued(lines);
            stopListening(msg, true);
            bridge.showQuota(e);
          }
          renderList(); pump();
        });
      }

      /* ---------- 朗讀：念的時候先暫停收音，免得把念出來的聲音又翻一次 ---------- */
      function say(text, langId) {
        if (!text || !('speechSynthesis' in root) || typeof root.SpeechSynthesisUtterance === 'undefined') return;
        try {
          var u = new root.SpeechSynthesisUtterance(text);
          u.lang = bridge.speechLang(langId);
          speakingCount++;
          if (rec) { try { rec.stop(); } catch (e) {} }
          u.onend = u.onerror = function () {
            speakingCount = Math.max(0, speakingCount - 1);
            if (!speakingCount && side && !rec) listenSoon(150);
          };
          root.speechSynthesis.speak(u);
        } catch (e) { speakingCount = 0; }
      }

      /* ---------- 收音：一句一輪，講完停一下這輪就結束，接著自動開下一輪 ---------- */
      function listenSoon(ms) {
        clearTimeout(restartTimer);
        restartTimer = setTimeout(listen, ms);
      }
      function listen() {
        clearTimeout(restartTimer); restartTimer = null;
        if (!side || rec || speakingCount) return;
        var pair = direction(side);                     // 這一輪的方向先記下來，中途換邊也不會翻錯方向
        heardFinal = ''; heardTmp = '';
        var me;
        try {
          me = rec = new SR();
          rec.lang = bridge.speechLang(pair.from);
          rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
          rec.onresult = function (ev) {
            if (me !== rec) return;
            var list = [];
            for (var i = 0; i < ev.results.length; i++) list.push({ final: ev.results[i].isFinal, text: ev.results[i][0].transcript });
            var got = L.readResults(list);
            heardFinal = got.final; heardTmp = got.interim;
            lastHeardAt = Date.now();
            showHeard(L.clean(heardFinal + ' ' + heardTmp));
          };
          rec.onerror = function (ev) {
            if (me !== rec) return;
            var act = L.speechErrorAction(ev.error);
            if (act.action === 'stop') stopListening(act.msg, true);
          };
          rec.onend = function () {
            if (me !== rec) return;
            rec = null;
            var now = Date.now();
            var phrase = L.phraseOnEnd(heardFinal, heardTmp);
            heardFinal = ''; heardTmp = ''; showHeard('');
            if (phrase) {
              lines = L.addPhrase(lines, phrase, 'l' + (++nextId), pair.from, pair.to, L.MAX_LINES);
              armedClear = false; renderList(); pump();
            } else if (now - sessionStart < 1500) {
              recentEnds.push(now); recentEnds = recentEnds.slice(-L.LOOP_MAX);
            }
            if (!side || speakingCount) return;
            var stop = L.autoStop(now, lastHeardAt, recentEnds);
            if (stop.stop) { stopListening(stop.msg, true); return; }
            listenSoon(250);                              // 小米等 Android 手機收音剛結束馬上再開，有時會開不起來
          };
          sessionStart = Date.now();
          rec.start();
        } catch (e) {
          rec = null;
          stopListening('收音開不起來，再按一次試試', true);
        }
      }
      function keepAwake() {
        try {
          if (navigator.wakeLock && navigator.wakeLock.request) {
            navigator.wakeLock.request('screen').then(function (l) {
              if (side && !wakeLock) wakeLock = l; else l.release().catch(function () {});
            }).catch(function () {});
          }
        } catch (e) {}
      }
      function startListening(sd) {
        if (!SR) { setStatus('這個瀏覽器不支援語音輸入，請改用 Chrome 開', true); return; }
        bridge.stopMic();                                // 翻譯頁的麥克風別同時開
        var wasOn = !!side;
        side = sd; lastHeardAt = Date.now(); recentEnds = [];
        setStatus(''); renderToggle(); idleStatus();
        if (!wasOn) keepAwake();                         // 收音時螢幕不要自己暗掉
        if (rec) { try { rec.stop(); } catch (e) {} }    // 換邊：講到一半的那句照原本的方向翻完，結束後自動改聽另一邊
        else listen();
      }
      function stopListening(msg, isErr) {
        var was = !!side;
        side = null;
        clearTimeout(restartTimer); restartTimer = null;
        if (rec) { try { rec.stop(); } catch (e) {} }    // 用 stop 不用 abort：講到一半的那句還會收進來翻
        if (wakeLock) { try { wakeLock.release().catch(function () {}); } catch (e) {} wakeLock = null; }
        renderToggle();
        if (msg) setStatus(msg, isErr);
        else if (was) setStatus('已停止。排隊中的句子會翻完。');
      }

      /* ---------- 按鈕 ---------- */
      function fillPair() {
        bridge.fillLangs(r.from); bridge.fillLangs(r.to);
        renderPair();
      }
      function restartForNewPair() {
        renderPair();
        if (side && rec) { try { rec.abort(); } catch (e) {} rec = null; heardFinal = ''; heardTmp = ''; showHeard(''); listenSoon(250); }
        idleStatus();
      }
      /* 按正在聽的那一邊 = 停止；按另一邊 = 換成聽另一邊 */
      function onMic(sd) { if (side === sd) stopListening(); else startListening(sd); }
      function onCopy() {
        var t = L.transcriptText(lines);
        if (t) bridge.copyText(t);
      }
      function onClear() {
        if (!armedClear) { armedClear = true; renderList(); return; }
        armedClear = false;
        if (aborter) { try { aborter.abort(); } catch (e) {} aborter = null; }
        sendingId = null; clearTimeout(sendTimer); sendTimer = null;
        lines = []; renderList();
        if (!side) setStatus('');
      }
      function onSpeakPref() {
        prefs.speak = !!r.speak.checked;
        bridge.save(K_PREFS, prefs);
        if (!prefs.speak && 'speechSynthesis' in root) { try { root.speechSynthesis.cancel(); } catch (e) {} }
      }
      function onVisibility() {
        if (document.hidden && side) stopListening('畫面關掉或切到別的 app，收音先停下來了，回來再按一次', false);
      }
      function bind(node, ev, fn) { node.addEventListener(ev, fn); offs.push(function () { node.removeEventListener(ev, fn); }); }

      bind(r.micA, 'click', function () { onMic('a'); });
      bind(r.micB, 'click', function () { onMic('b'); });
      bind(r.swap, 'click', function () { bridge.swapPair(); restartForNewPair(); });
      bind(r.from, 'change', function () { bridge.setPair(r.from.value, r.to.value, 'from'); restartForNewPair(); });
      bind(r.to, 'change', function () { bridge.setPair(r.from.value, r.to.value, 'to'); restartForNewPair(); });
      bind(r.copy, 'click', onCopy);
      bind(r.clear, 'click', onClear);
      bind(r.speak, 'change', onSpeakPref);
      bind(document, 'visibilitychange', onVisibility);
      offs.push(bus.on('view:change', function (d) {
        armedClear = false;
        if (d.id === 'viewLive') { renderPair(); renderList(); idleStatus(); }
        else if (side) stopListening('');               // 離開即時分頁就停止收音
      }));
      offs.push(bus.on('settings:change', renderPair));

      r.speak.checked = prefs.speak;
      fillPair(); renderToggle(); renderList();

      return function cleanup() {
        stopListening('');
        clearTimeout(sendTimer); clearTimeout(restartTimer);
        if (aborter) { try { aborter.abort(); } catch (e) {} }
        offs.forEach(function (f) { try { f(); } catch (e) {} });
        slot.textContent = '';
      };
    }
  };

  root.TacoBlocks = (root.TacoBlocks || []).concat([liveBlock]);
})(window);
