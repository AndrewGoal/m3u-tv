/**
 * 海纳百川-简洁播放器（原生播放版）
 *
 * 画面和声音都交给壳里的 ExoPlayer（SurfaceView 硬解），网页只画界面：
 *   左右键   快退 / 快进 10 秒（进度条短暂出现）
 *   上下键   当前分类里循环换台
 *   确认键   播放 / 暂停；信息层（暂停 / 错误 / 换台中）里再按一次打开换台层
 *   菜单键   换源层（居中、半透明）
 *   返回键   关面板；暂停层里按一次恢复播放；没面板时连按两次退出
 *
 * 换台是漏斗：播放 → 确认暂停（提示层）→ 确认打开换台层 → 确认换台；
 * 暂停层按后退直接恢复播放，换台层里对着当前台确认也恢复播放。
 * 换台 / 缓冲等待中按确认只是把提示层呼出来（不动播放器），再按确认进换台层；
 * 这层里按后退只收起提示层。
 *
 * 换源层：上下选源，确认拉取该源（同一个源不重复拉取）并打开换台层；
 *         右键管理（改名 / 删除），最后一行添加新源（系统输入法输入地址）。
 * 换台层：左边分类、右边频道，左右切栏、上下选择、确认换台；
 *         右键把焦点频道设为启动台（★），再按一次取消。
 */
(function () {
  'use strict';

  var Parser = window.PlaylistParser;
  var Config = window.TVConfig;
  var SDK = window.M3UPlayer;
  var SHELL = !!(window.TVShell && typeof window.TVShell.playerOpen === 'function');

  var params = new URLSearchParams(location.search);

  var REFRESH_MS = 30 * 60 * 1000;

  var progressEl = document.getElementById('progress');
  var progressFill = document.getElementById('progressFill');
  var progressTime = document.getElementById('progressTime');
  var osdEl = document.getElementById('osd');
  var switchingEl = document.getElementById('switching');
  var switchingText = document.getElementById('switchingText');
  var switchingSpeed = document.getElementById('switchingSpeed');
  var infoEl = document.getElementById('infoPanel');
  var infoTitle = document.getElementById('infoTitle');
  var infoSub = document.getElementById('infoSub');
  var sourcePanel = document.getElementById('sourcePanel');
  var sourceList = document.getElementById('sourceList');
  var sourceHint = document.getElementById('sourceHint');
  var sourceLoading = document.getElementById('sourceLoading');
  var sourceLoadingText = document.getElementById('sourceLoadingText');
  var speedPanel = document.getElementById('speedPanel');
  var speedList = document.getElementById('speedList');
  var speedBadge = document.getElementById('speedBadge');
  var channelPanel = document.getElementById('channelPanel');
  var channelTitle = document.getElementById('channelTitle');
  var channelStartup = document.getElementById('channelStartup');
  var groupList = document.getElementById('groupList');
  var itemList = document.getElementById('itemList');
  var actionPanel = document.getElementById('actionPanel');
  var actionTitle = document.getElementById('actionTitle');
  var actionList = document.getElementById('actionList');
  var dialogEl = document.getElementById('dialog');
  var dialogTitle = document.getElementById('dialogTitle');
  var dialogHint = document.getElementById('dialogHint');
  var dialogInput = document.getElementById('dialogInput');

  var state = {
    sources: [],
    activeId: '',
    items: [],
    groups: [],
    current: null,
    source: null,
    loadedAt: 0,
    loading: false,
    playing: false,
    posMs: 0,
    durationMs: 0,
    pendingTitle: '',
    bandwidth: 0,
    infoKind: '',
    infoText: '',
    endedRetries: 0,
    config: null,
    audioOnly: false,   // 当前节目是纯音频（原生按轨道报告）
    profileId: 'simple',
    actionRows: [],
    actionIndex: 0,
    actionSourceId: '',
    dialogKind: '',
    dialogSourceId: '',
    mode: 'video',        // video | sources | channels | actions | dialog | speed
    column: 'items',      // groups | items
    sourceIndex: 0,
    groupIndex: 0,
    itemIndex: 0,
    speed: 1.0,           // 非直播节目（文件）的播放速度，换节目时保持
    speedIndex: 2         // 速度面板焦点（SPEEDS[2] = 1.0）
  };

  /** 非直播节目的可选速度 */
  var SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

  /** 直连媒体文件（有明确时长、可以快进退、播完该接下一个）：.mp3/.mp4/… */
  function isFileMedia(url) {
    return /\.(mp3|m4a|aac|wav|ogg|flac|mp4|m4v|mkv|webm|ts|flv|mov|avi|wmv)(\?|#|$)/i.test(url || '');
  }

  var panel = { groups: [], items: [], groupKey: null, groupsDirty: true };

  var progressTimer = 0;
  var osdTimer = 0;
  var bufferTimer = 0;
  var sourceLoadingTimer = 0;
  var watchdogTimer = 0;
  var switchingTimer = 0;
  var userPressed = false;

  /* ---------- 壳接口 ---------- */

  function shell(name) {
    if (!SHELL) return;
    try {
      var fn = window.TVShell[name];
      if (typeof fn === 'function') {
        if (arguments.length === 1) fn.call(window.TVShell);
        else fn.apply(window.TVShell, Array.prototype.slice.call(arguments, 1));
      }
    } catch (err) { /* 壳不在或调用失败都不该打断界面 */ }
  }

  /* ---------- 小工具 ---------- */

  function clock(seconds) {
    if (!isFinite(seconds) || seconds < 0) return '--:--';
    var total = Math.floor(seconds);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var mm = (m < 10 ? '0' : '') + m;
    var ss = (s < 10 ? '0' : '') + s;
    return h ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  function osd(text, ms) {
    clearTimeout(osdTimer);
    if (!text) {
      osdEl.classList.remove('is-visible');
      return;
    }
    osdEl.textContent = text;
    osdEl.classList.add('is-visible');
    osdTimer = setTimeout(function () { osdEl.classList.remove('is-visible'); }, ms || 1800);
  }

  function showSwitching(text) {
    switchingText.textContent = text || '正在换台…';
    switchingEl.hidden = false;
    paintSpeed();
    clearTimeout(switchingTimer);
    switchingTimer = setTimeout(function () {
      if (switchingEl.hidden) return;
      switchingText.textContent = '这个源一直没有画面，换一个台试试';
      osd('这个源没有响应 · 【▲ ▼】换台', 5000);
    }, 15000);
  }

  function hideSwitching() {
    clearTimeout(switchingTimer);
    switchingEl.hidden = true;
    if (switchingSpeed) switchingSpeed.textContent = '';
  }

  function formatSpeed(bytesPerSecond) {
    if (!bytesPerSecond || bytesPerSecond < 1) return '';
    var mbs = bytesPerSecond / 1048576;
    if (mbs < 0.01) return '小于0.01 MB/s';
    return mbs.toFixed(2) + ' MB/s';
  }

  function paintSpeed() {
    if (!switchingSpeed) return;
    if (switchingEl.hidden) {
      switchingSpeed.textContent = '';
      return;
    }
    switchingSpeed.textContent = formatSpeed(state.bandwidth) || '测速中……';
  }

  /** 常驻信息层：暂停、播不了都用它，直到用户操作。 */
  function renderInfo() {
    if (!state.infoKind) {
      infoEl.hidden = true;
      return;
    }
    infoTitle.textContent = state.current ? state.current.title : '';
    infoSub.textContent = state.infoText || '';
    infoSub.classList.toggle('is-error', state.infoKind === 'error');
    infoEl.classList.toggle('is-error-mode', state.infoKind === 'error');
    infoEl.classList.toggle('is-busy-mode', state.infoKind === 'busy');
    // 纯音频：这层 + 常驻进度条当作虚拟画面，确认=暂停、左右键可快进退
    infoEl.classList.toggle('is-audio-mode', state.infoKind === 'audio');
    // 直播节目隐藏「菜单 → 播放速度」一行（调速只对非直播节目开放）
    infoEl.classList.toggle('is-live', !(state.current && isFileMedia(state.current.url)));
    infoEl.hidden = false;
  }

  function showInfo(kind, text) {
    if (!state.current) return;
    state.infoKind = kind;
    state.infoText = text || '';
    renderInfo();
  }

  function hideInfo() {
    state.infoKind = '';
    state.infoText = '';
    infoEl.hidden = true;
  }

  /** 打开别的界面时先让位，但不丢状态 */
  function hideInfoVisual() {
    infoEl.hidden = true;
  }

  function restoreInfo() {
    if (state.infoKind) renderInfo();
  }

  /** 纯音频播放中：黑幕上给台名和提示（进度条 + 这层 = 虚拟画面），切到视频台自动收回 */
  function reconcileAudioInfo() {
    if (state.audioOnly && state.playing) {
      showInfo('audio', '纯音频 · 无画面');
      // 虚拟画面常驻：进度条和信息层同显同隐
      syncAudioProgress();
    } else if (state.infoKind === 'audio') {
      hideInfo();
    }
  }

  /** 进度条只跟纯音频信息层走：播放中显示，暂停（pause 层）时收起，不挡按钮说明 */
  function syncAudioProgress() {
    var show = state.audioOnly && state.infoKind === 'audio' && state.playing;
    progressEl.classList.toggle('is-visible', show);
  }

  /** 非直播节目且倍速不是 1：右上角角标持续显示当前速度 */
  function syncSpeedBadge() {
    var nonTrivial = state.current && isFileMedia(state.current.url) &&
      Math.abs(state.speed - 1) > 0.001;
    if (nonTrivial) {
      speedBadge.textContent = state.speed + ' 倍速';
      speedBadge.hidden = false;
    } else {
      speedBadge.hidden = true;
    }
  }

  function isHlsUrl(url) {
    return /\.m3u8(\?|#|$)/i.test(url || '');
  }

  /* ---------- 节目源 ---------- */

  function normalizeUrl(value) {
    try { return new URL(value, location.href).href; } catch (err) { return value; }
  }

  /** 配置里的源 + 调试用的临时源（?m3u=，只在内存里） */
  function syncSources() {
    state.sources = state.config.sources.map(function (source) {
      return Object.assign({}, source);
    });
    var custom = params.get('m3u');
    if (custom) {
      state.sources.unshift({
        id: 'custom:url',
        label: '自定义 m3u',
        url: normalizeUrl(custom),
        custom: true,
        ephemeral: true
      });
    }
  }

  function activeSource() {
    for (var i = 0; i < state.sources.length; i += 1) {
      if (state.sources[i].id === state.activeId) return state.sources[i];
    }
    return state.sources[0] || null;
  }

  function fetchText(url, timeoutMs) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 15000);
    var separator = url.indexOf('?') === -1 ? '?' : '&';

    return fetch(url + separator + '_=' + Date.now(), {
      cache: 'no-store',
      // 跨域源（如 jsDelivr、raw.githubusercontent）返回 access-control-allow-origin: *，
      // 带凭证的跨域请求会被浏览器拦掉，直接不带凭证
      credentials: 'omit',
      signal: controller.signal,
      headers: { Accept: 'application/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*' }
    }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.text().then(function (text) {
        return { text: text, finalUrl: response.url || url };
      });
    }).catch(function (error) {
      console.log('[fetch] 取节目列表失败 ' + url + ' -> ' + ((error && error.message) || error));
      throw error;
    }).finally(function () {
      clearTimeout(timer);
    });
  }

  function fetchSource(source) {
    if (!source) return Promise.reject(new Error('没有可用的节目源'));

    if (source.provider) {
      var provider = SDK && SDK.providers && SDK.providers[source.provider];
      if (typeof provider !== 'function') return Promise.reject(new Error('Provider 未注册：' + source.provider));
      return Promise.resolve()
        .then(function () { return provider(); })
        .then(function (result) {
          var data = result || {};
          if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('Provider 返回内容为空');
          return { text: data.text, baseUrl: data.baseUrl || location.href };
        });
    }

    if (!source.url) return Promise.reject(new Error('节目源缺少地址'));
    return fetchText(source.url).then(function (result) {
      return { text: result.text, baseUrl: result.finalUrl || source.url };
    });
  }

  function parseItems(result) {
    if (/^\s*</.test(result.text)) throw new Error('返回的是网页而不是 m3u');
    var items = Parser.parseM3U(result.text, { baseUrl: result.baseUrl, now: new Date() });
    if (!items.length) throw new Error('没有解析到节目');
    return items;
  }

  function fetchWithFallback(source) {
    var order = [source].concat(state.sources.filter(function (s) { return s !== source; }));
    var errors = [];

    function attempt(index) {
      if (index >= order.length) return Promise.reject(errors[errors.length - 1] || new Error('所有节目源都失败了'));
      return fetchSource(order[index])
        .then(function (result) {
          return { source: order[index], items: parseItems(result) };
        })
        .catch(function (error) {
          console.log('[source] ' + order[index].label + ' 失败：' + ((error && error.message) || error));
          errors.push(error);
          return attempt(index + 1);
        });
    }
    return attempt(0);
  }

  function buildGroups(source, items) {
    return Parser.groupItems(items);
  }

  function firstItem() {
    if (state.groups.length && state.groups[0].items.length) return state.groups[0].items[0];
    return state.items[0] || null;
  }

  function applyItems(source, items, options) {
    var opts = options || {};
    state.source = source;
    state.items = items;
    state.groups = buildGroups(source, items);
    state.loadedAt = Date.now();

    var kept = opts.keep ? (findByUrl(state.current) || state.current) : null;
    state.current = kept || null;

    panel.groupsDirty = true;
    panel.groupKey = null;

    if (!state.current && opts.autoplay !== false) {
      var target = opts.startup ? Config.startupTarget(profile()) : null;
      // 目标不在当前源里（源被删了、或者兜底到了别的源）就当作没有目标
      if (target && target.sourceId !== source.id) target = null;
      play(Config.resolveStartup(state.groups, target) || firstItem(), { force: true });
    }

    if (state.mode === 'channels') {
      syncSelection();
      renderChannels();
    }
    renderSources();
  }

  function findByUrl(item) {
    if (!item) return null;
    for (var i = 0; i < state.items.length; i += 1) {
      if (state.items[i].url === item.url) return state.items[i];
    }
    return null;
  }

  /* ---------- 播放（全部走原生 ExoPlayer） ---------- */

  function play(item, options) {
    var opts = options || {};
    if (!item) return;
    if (!SHELL) {
      osd('需要电视版才能播放', 3000);
      return;
    }

    var same = state.current && state.current.url === item.url;
    if (!same) state.endedRetries = 0;
    state.current = item;

    if (same && !opts.force) {
      if (!state.playing) shell('playerPlay');
      return;
    }

    state.posMs = 0;
    state.durationMs = 0;
    state.playing = false;
    hideInfo();
    showSwitching(item.title);
    state.pendingTitle = opts.silent ? '' : item.title;
    if (state.mode === 'channels') renderChannels();

    // 原生 ExoPlayer 允许 http（清单里 usesCleartextTraffic=true），
    // 不能再走网页时代的 https 升级，否则大量 http 源会直接播不了
    var url = item.url || item.playUrl;
    shell('playerOpen', url, isHlsUrl(url));
    // 非直播节目换台后保持上次的播放速度
    shell('playerSetSpeed', state.speed);
    syncSpeedBadge();

    // 这个源起播本来就慢：播放列表先超时再重试，20 秒会误报
    clearTimeout(watchdogTimer);
    watchdogTimer = setTimeout(function () {
      if (state.current && state.current.url === item.url && !state.playing) {
        hideSwitching();
        showInfo('error', '这个频道一直没有画面 · 【▲ ▼】换台');
      }
    }, 32000);
  }

  function togglePlay() {
    userPressed = true;
    if (!SHELL) return;
    if (state.playing) shell('playerPause');
    else shell('playerPlay');
  }

  function seekBy(delta) {
    userPressed = true;
    if (!state.durationMs) {
      osd('直播流不支持快进', 1400);
      return;
    }
    var target = Math.max(0, Math.min(state.durationMs, state.posMs + delta * 1000));
    state.posMs = target;
    shell('playerSeek', Math.round(target));
    showProgress();
  }

  function currentGroupItems() {
    if (!state.current) return null;
    for (var i = 0; i < state.groups.length; i += 1) {
      if (state.groups[i].name === state.current.group) return state.groups[i].items;
    }
    return null;
  }

  /** 换台只在本分类里循环。 */
  function step(delta) {
    userPressed = true;
    if (!state.items.length) return;
    var pool = currentGroupItems() || state.items;
    var index = -1;
    for (var i = 0; i < pool.length; i += 1) {
      if (state.current && pool[i].url === state.current.url) { index = i; break; }
    }
    if (index === -1) index = delta > 0 ? -1 : 0;
    play(pool[(index + delta + pool.length) % pool.length]);
  }

  /* ---------- 进度条 ---------- */

  function updateProgress() {
    if (!state.durationMs) return;
    var ratio = Math.min(1, Math.max(0, state.posMs / state.durationMs));
    progressFill.style.width = (ratio * 100).toFixed(2) + '%';
    progressTime.textContent = clock(state.posMs / 1000) + ' / ' + clock(state.durationMs / 1000);
  }

  function showProgress() {
    if (!state.durationMs) {
      osd('直播流不支持快进', 1400);
      return;
    }
    updateProgress();
    progressEl.classList.add('is-visible');
    // 纯音频的进度条是虚拟画面的一部分，常驻不消失
    if (!state.audioOnly) {
      clearTimeout(progressTimer);
      progressTimer = setTimeout(function () {
        progressEl.classList.remove('is-visible');
      }, 1600);
    }
  }

  /* ---------- 换源层 ---------- */

  function renderSources() {
    sourceList.replaceChildren();
    state.sources.forEach(function (source, index) {
      var row = document.createElement('li');
      var dot = document.createElement('span');
      dot.className = 'dot';
      var label = document.createElement('span');
      label.className = 'label';
      label.textContent = source.label;
      row.append(dot, label);

      if (source.id === state.activeId) {
        row.classList.add('is-current');
        var sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = '当前';
        row.appendChild(sub);
      }
      if (state.mode === 'sources' && index === state.sourceIndex) row.classList.add('is-focus');

      row.addEventListener('click', function () {
        if (state.mode !== 'sources') return;
        state.sourceIndex = index;
        renderSources();
        selectSource();
      });

      sourceList.appendChild(row);
    });

    // 最后一行：添加节目源
    var addRow = document.createElement('li');
    addRow.className = 'is-add';
    var mark = document.createElement('span');
    mark.className = 'add-mark';
    mark.textContent = '＋';
    var addLabel = document.createElement('span');
    addLabel.className = 'label';
    addLabel.textContent = '添加节目源';
    addRow.append(mark, addLabel);
    addRow.classList.toggle('is-focus', state.mode === 'sources' && state.sourceIndex === state.sources.length);
    addRow.addEventListener('click', function () {
      if (state.mode !== 'sources') return;
      state.sourceIndex = state.sources.length;
      renderSources();
      openAddDialog();
    });
    sourceList.appendChild(addRow);
  }

  /** 换源加载提示：转圈 + 台源名 + 秒数，告诉用户"在干活" */
  function beginSourceLoading(source) {
    sourceLoadingText.textContent = '正在拉取 ' + source.label + '…';
    sourceLoading.hidden = false;
    var started = Date.now();
    clearInterval(sourceLoadingTimer);
    sourceLoadingTimer = setInterval(function () {
      var seconds = Math.round((Date.now() - started) / 1000);
      sourceLoadingText.textContent = '正在拉取 ' + source.label + '… ' + seconds + ' 秒';
    }, 1000);
  }

  function endSourceLoading() {
    clearInterval(sourceLoadingTimer);
    sourceLoading.hidden = true;
  }

  /* ---------- 播放速度层（非直播节目专用） ---------- */

  function renderSpeed() {
    speedList.replaceChildren();
    SPEEDS.forEach(function (speed, index) {
      var row = document.createElement('li');
      var label = document.createElement('span');
      label.className = 'label';
      label.textContent = speed === 1 ? '正常速度' : (speed + ' 倍速');
      row.appendChild(label);
      if (Math.abs(state.speed - speed) < 0.001) {
        row.classList.add('is-current');
        var sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = '当前';
        row.appendChild(sub);
      }
      if (state.mode === 'speed' && index === state.speedIndex) row.classList.add('is-focus');
      speedList.appendChild(row);
    });
  }

  function openSpeed() {
    osd('');
    hideInfoVisual();
    hideSwitching();
    channelPanel.classList.remove('is-visible');
    sourcePanel.classList.remove('is-visible');
    state.mode = 'speed';
    var index = SPEEDS.indexOf(state.speed);
    state.speedIndex = index >= 0 ? index : 2;
    renderSpeed();
    speedPanel.classList.add('is-visible');
  }

  function closeSpeed() {
    speedPanel.classList.remove('is-visible');
    state.mode = 'video';
    renderSpeed();
    // 速度面板让位给纯音频提示层（虚拟画面）
    restoreInfo();
  }

  function speedKey(code) {
    var count = SPEEDS.length;
    if (!count) return false;
    switch (code) {
      case 38:
        state.speedIndex = (state.speedIndex - 1 + count) % count;
        renderSpeed();
        scrollRow(speedList, speedList.children[state.speedIndex]);
        return true;
      case 40:
        state.speedIndex = (state.speedIndex + 1) % count;
        renderSpeed();
        scrollRow(speedList, speedList.children[state.speedIndex]);
        return true;
      case 13:
      case 23:
        state.speed = SPEEDS[state.speedIndex];
        shell('playerSetSpeed', state.speed);
        syncSpeedBadge();
        closeSpeed();
        osd('播放速度 ' + state.speed + 'x', 1600);
        return true;
      default:
        return false;
    }
  }

  function openSources() {
    osd('');
    hideInfoVisual();
    hideSwitching();
    channelPanel.classList.remove('is-visible');
    state.mode = 'sources';
    state.sourceIndex = Math.max(0, state.sources.indexOf(activeSource()));
    renderSources();
    sourceHint.classList.remove('is-error');
    sourceHint.textContent = '【▲ ▼】选择 · 【确认】使用 · 【▶】管理 · 【后退】关闭';
    sourcePanel.classList.add('is-visible');
    scrollToIndex(sourceList, state.sourceIndex);
  }

  function closePanels() {
    state.mode = 'video';
    sourcePanel.classList.remove('is-visible');
    channelPanel.classList.remove('is-visible');
    actionPanel.classList.remove('is-visible');
    dialogEl.hidden = true;
    // 关掉面板后，如果还停着/还播不了，把信息层放回来
    restoreInfo();
  }

  function selectSource() {
    if (state.sourceIndex >= state.sources.length) {
      openAddDialog();
      return;
    }
    var source = state.sources[state.sourceIndex];
    if (!source || state.loading) return;

    // 没有切换源就不重复拉取，只把换台层打开
    if (source.id === state.activeId && state.items.length) {
      closePanels();
      openChannels();
      return;
    }

    state.loading = true;
    sourcePanel.classList.add('is-loading');
    sourceHint.classList.remove('is-error');
    sourceHint.textContent = '正在拉取 ' + source.label + '…';
    beginSourceLoading(source);

    fetchSource(source)
      .then(function (result) {
        var items = parseItems(result);
        state.activeId = source.id;
        state.loading = false;
        sourcePanel.classList.remove('is-loading');
        endSourceLoading();
        applyItems(source, items, { autoplay: true });
        closePanels();
        openChannels();
      })
      .catch(function (error) {
        state.loading = false;
        sourcePanel.classList.remove('is-loading');
        endSourceLoading();
        sourceHint.classList.add('is-error');
        sourceHint.textContent = '拉取失败：' + ((error && error.message) || '网络错误');
        osd('这个源拉不下来', 2000);
      });
  }

  /* ---------- 换台层（按键只切 class，不重建 DOM） ---------- */

  function groupItems() {
    var group = state.groups[state.groupIndex];
    return group ? group.items : [];
  }

  function syncSelection() {
    var groupIndex = 0;
    var itemIndex = 0;
    if (state.current) {
      for (var i = 0; i < state.groups.length; i += 1) {
        if (state.groups[i].name !== state.current.group) continue;
        groupIndex = i;
        for (var j = 0; j < state.groups[i].items.length; j += 1) {
          if (state.groups[i].items[j].url === state.current.url) { itemIndex = j; break; }
        }
        break;
      }
    }
    state.groupIndex = groupIndex;
    state.itemIndex = itemIndex;
  }

  function buildGroupRows() {
    groupList.replaceChildren();
    panel.groups = [];
    state.groups.forEach(function (group, index) {
      var row = document.createElement('li');
      var dot = document.createElement('span');
      dot.className = 'dot';
      var label = document.createElement('span');
      label.className = 'label';
      label.textContent = group.name;
      var sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = String(group.items.length);
      row.append(dot, label, sub);
      row.addEventListener('click', function () {
        if (state.mode !== 'channels') return;
        state.column = 'groups';
        state.groupIndex = index;
        state.itemIndex = 0;
        panel.groupKey = null;
        renderChannels();
      });
      groupList.appendChild(row);
      panel.groups.push(row);
    });
    panel.groupsDirty = false;
  }

  function buildItemRows() {
    var group = state.groups[state.groupIndex];
    var key = group ? group.name : '';
    if (panel.groupKey === key) return;
    panel.groupKey = key;
    itemList.replaceChildren();
    panel.items = [];
    (group ? group.items : []).forEach(function (item, index) {
      var row = document.createElement('li');
      var star = document.createElement('span');
      star.className = 'star';
      star.textContent = '★';
      var label = document.createElement('span');
      label.className = 'label';
      label.textContent = item.title;
      row.append(star, label);
      if (item.duration) {
        var sub = document.createElement('span');
        sub.className = 'sub';
        sub.textContent = clock(item.duration);
        row.appendChild(sub);
      }
      row.addEventListener('click', function () {
        if (state.mode !== 'channels') return;
        state.column = 'items';
        state.itemIndex = index;
        confirmChannel();
      });
      itemList.appendChild(row);
      panel.items.push(row);
    });
    itemList.scrollTop = 0;
  }

  function scrollRow(list, row) {
    if (!row) return;
    var listRect = list.getBoundingClientRect();
    var rowRect = row.getBoundingClientRect();
    var pad = 10;
    if (rowRect.top < listRect.top + pad) {
      list.scrollTop -= listRect.top + pad - rowRect.top;
    } else if (rowRect.bottom > listRect.bottom - pad) {
      list.scrollTop += rowRect.bottom - (listRect.bottom - pad);
    }
  }

  function scrollToIndex(list, index) {
    scrollRow(list, list.children[index]);
  }

  function paintChannels() {
    var group = state.groups[state.groupIndex];
    var current = state.current;
    var prof = profile();
    var target = prof.startup && prof.startup.mode === 'channel' ? prof.startup.target : null;
    var i;

    for (i = 0; i < panel.groups.length; i += 1) {
      var groupRow = panel.groups[i];
      groupRow.classList.toggle('is-selected', i === state.groupIndex);
      groupRow.classList.toggle('is-focus', i === state.groupIndex && state.column === 'groups');
      groupRow.classList.toggle('is-current', !!(current && current.group === state.groups[i].name));
    }

    for (i = 0; i < panel.items.length; i += 1) {
      var itemRow = panel.items[i];
      var item = group ? group.items[i] : null;
      itemRow.classList.toggle('is-selected', i === state.itemIndex);
      itemRow.classList.toggle('is-focus', i === state.itemIndex && state.column === 'items');
      itemRow.classList.toggle('is-playing', !!(current && item && current.url === item.url));
      itemRow.classList.toggle('is-startup', !!(
        state.source && group && item &&
        Config.isStartupItem(prof, state.source.id, group.name, item, i)
      ));
    }

    groupList.classList.toggle('is-focus', state.column === 'groups');
    itemList.classList.toggle('is-focus', state.column === 'items');
    channelTitle.textContent = '换台 · ' + (group ? group.name : '—');
    if (channelStartup) {
      if (target) {
        channelStartup.textContent = '启动：' + target.title +
          (state.source && target.sourceId !== state.source.id ? '（其他源）' : '');
      } else {
        channelStartup.textContent = '启动：最后观看';
      }
    }

    scrollToIndex(groupList, state.groupIndex);
    scrollToIndex(itemList, state.itemIndex);
  }

  function renderChannels() {
    if (panel.groupsDirty) buildGroupRows();
    buildItemRows();
    paintChannels();
  }

  function openChannels() {
    hideInfoVisual();
    hideSwitching();
    sourcePanel.classList.remove('is-visible');
    if (!state.groups.length) {
      osd('还没有节目', 1600);
      return;
    }
    osd('');
    state.mode = 'channels';
    state.column = 'items';
    syncSelection();
    panel.groupKey = null;
    renderChannels();
    channelPanel.classList.add('is-visible');
  }

  function moveSelection(delta) {
    if (state.column === 'groups') {
      var count = state.groups.length;
      if (!count) return;
      state.groupIndex = (state.groupIndex + delta + count) % count;
      state.itemIndex = 0;
      panel.groupKey = null;
      renderChannels();
      return;
    }
    var list = groupItems();
    if (!list.length) return;
    state.itemIndex = (state.itemIndex + delta + list.length) % list.length;
    paintChannels();
  }

  function confirmChannel() {
    if (state.column === 'groups') {
      state.column = 'items';
      paintChannels();
      return;
    }
    var item = groupItems()[state.itemIndex];
    if (!item) return;
    // 选中的就是当前正在播的台：没必要重新连接
    if (state.current && item.url === state.current.url && state.infoKind !== 'error') {
      // 暂停层里对着当前台确认：恢复播放（暂停只是漏斗第一步）
      if (!state.playing) {
        state.infoKind = '';
        shell('playerPlay');
      }
      closePanels();
      return;
    }
    closePanels();
    play(item, { force: true });
  }

  /* ---------- 启动台 / 节目源管理 ---------- */

  function profile() {
    return Config.profileOf(state.config, state.profileId);
  }

  function saveConfig() {
    Config.save(localStorage, state.config);
  }

  function sourceById(id) {
    for (var i = 0; i < state.sources.length; i += 1) {
      if (state.sources[i].id === id) return state.sources[i];
    }
    return null;
  }

  function startupSource() {
    if (params.get('m3u')) return state.sources[0] || null;
    if (!state.sources.length) return null;
    // 两个入口规则一致：启动台 → 最后观看（都由 startupTarget 决定）；
    // 目标所在源不在了、或者还没看过任何台，回落到第一个源
    var target = Config.startupTarget(profile());
    if (target) {
      var found = sourceById(target.sourceId);
      if (found) return found;
    }
    return state.sources[0];
  }

  /** 换台层右栏按右键：设为启动台；在已设的台上再按一次切回“最后观看” */
  function toggleStartup() {
    if (state.column !== 'items') return;
    var group = state.groups[state.groupIndex];
    var item = groupItems()[state.itemIndex];
    if (!group || !item || !state.source) return;

    var prof = profile();
    if (Config.isStartupItem(prof, state.source.id, group.name, item, state.itemIndex)) {
      prof.startup = { mode: 'last', target: null };
      osd('启动：最后观看的电视台', 2000);
    } else {
      prof.startup = {
        mode: 'channel',
        // 最后一级是两个入口里唯一能区分同一分类重名台的东西
        target: {
          sourceId: state.source.id,
          group: group.name,
          title: item.title,
          index: state.itemIndex
        }
      };
      osd('启动：' + item.title, 2000);
    }
    saveConfig();
    paintChannels();
  }

  /** 当前台在本分类里的序号（0 起），和源 / 分类名 / 台名一起构成完整身份 */
  function currentChannelIndex() {
    if (!state.current) return 0;
    var groupName = state.current.group || '未分组';
    for (var i = 0; i < state.groups.length; i += 1) {
      if (state.groups[i].name !== groupName) continue;
      var items = state.groups[i].items;
      for (var j = 0; j < items.length; j += 1) {
        if (items[j].url === state.current.url) return j;
      }
    }
    return 0;
  }

  /** 首帧出来才记“最后观看”，避免把播不出来的台记进去 */
  function markWatched() {
    if (!state.current || !state.source) return;
    var prof = profile();
    var groupName = state.current.group || '未分组';
    var index = currentChannelIndex();
    var last = prof.lastWatched;
    if (last && last.sourceId === state.source.id &&
        last.group === groupName && last.title === state.current.title &&
        last.index === index) return;
    prof.lastWatched = {
      sourceId: state.source.id,
      group: groupName,
      title: state.current.title,
      index: index,
      at: Date.now()
    };
    saveConfig();
  }

  function manageSource() {
    var source = state.sources[state.sourceIndex];
    if (!source) return;
    if (source.ephemeral) { osd('临时源不能修改', 1800); return; }
    if (source.builtin) { osd('内置源不能改名或删除', 2000); return; }
    openActions(source.label, [
      { label: '改名', action: 'rename' },
      { label: '删除', action: 'delete', danger: true },
      { label: '取消', action: 'cancel' }
    ], source.id);
  }

  function deleteSource(id) {
    var result = Config.removeSource(state.config, id);
    if (!result.ok) { osd(result.error, 2000); return; }
    saveConfig();
    syncSources();
    var wasActive = state.activeId === id;
    state.sourceIndex = Math.min(state.sourceIndex, state.sources.length);
    closeActions();
    osd('已删除：' + result.source.label, 2200);
    if (wasActive) {
      state.activeId = '';
      state.sourceIndex = 0;
      state.items = [];
      state.groups = [];
      selectSource();
    }
  }

  function openActions(title, rows, sourceId) {
    hideInfoVisual();
    hideSwitching();
    sourcePanel.classList.remove('is-visible');
    channelPanel.classList.remove('is-visible');
    actionPanel.classList.add('is-visible');
    state.mode = 'actions';
    state.actionRows = rows;
    state.actionIndex = 0;
    state.actionSourceId = sourceId || '';
    actionTitle.textContent = title;
    renderActions();
  }

  function renderActions() {
    actionList.replaceChildren();
    state.actionRows.forEach(function (row, index) {
      var li = document.createElement('li');
      var label = document.createElement('span');
      label.className = 'label';
      label.textContent = row.label;
      li.appendChild(label);
      if (row.danger) li.classList.add('is-danger');
      li.classList.toggle('is-focus', index === state.actionIndex);
      li.addEventListener('click', function () {
        if (state.mode !== 'actions') return;
        state.actionIndex = index;
        runAction(row);
      });
      actionList.appendChild(li);
    });
    scrollToIndex(actionList, state.actionIndex);
  }

  function runAction(row) {
    if (!row) return;
    if (row.action === 'rename') {
      openRenameDialog(state.actionSourceId);
      return;
    }
    if (row.action === 'delete') {
      var source = sourceById(state.actionSourceId);
      openActions('删除「' + (source ? source.label : '节目源') + '」？', [
        { label: '删除', action: 'delete-do', danger: true },
        { label: '取消', action: 'cancel' }
      ], state.actionSourceId);
      return;
    }
    if (row.action === 'delete-do') {
      deleteSource(state.actionSourceId);
      return;
    }
    closeActions();
  }

  function closeActions() {
    actionPanel.classList.remove('is-visible');
    state.mode = 'sources';
    state.actionRows = [];
    sourcePanel.classList.add('is-visible');
    renderSources();
  }

  function actionsKey(code) {
    var count = state.actionRows.length;
    if (!count) return false;
    switch (code) {
      case 38:
        state.actionIndex = (state.actionIndex - 1 + count) % count;
        renderActions();
        return true;
      case 40:
        state.actionIndex = (state.actionIndex + 1) % count;
        renderActions();
        return true;
      case 13:
      case 23:
        runAction(state.actionRows[state.actionIndex]);
        return true;
      default:
        return false;
    }
  }

  function openAddDialog() {
    openInputDialog('add', '', {
      title: '添加节目源',
      hint: '输入 m3u 地址（http 或 https），【确认】保存'
    });
  }

  function openRenameDialog(sourceId) {
    var source = sourceById(sourceId);
    if (!source) return;
    openInputDialog('rename', source.label, {
      title: '改节目源名字',
      hint: '输入新名字，【确认】保存',
      sourceId: sourceId
    });
  }

  function openInputDialog(kind, value, options) {
    var opts = options || {};
    actionPanel.classList.remove('is-visible');
    sourcePanel.classList.add('is-visible');
    state.mode = 'dialog';
    state.dialogKind = kind;
    state.dialogSourceId = opts.sourceId || '';
    dialogTitle.textContent = opts.title || '';
    dialogHint.textContent = opts.hint || '';
    dialogHint.classList.remove('is-error');
    dialogInput.value = value || '';
    dialogEl.hidden = false;
    dialogInput.focus();
    try { dialogInput.select(); } catch (err) { /* 选中失败也能输入 */ }
  }

  function closeDialog() {
    dialogEl.hidden = true;
    dialogInput.blur();
    state.dialogKind = '';
    state.dialogSourceId = '';
    state.mode = 'sources';
    actionPanel.classList.remove('is-visible');
    sourcePanel.classList.add('is-visible');
    renderSources();
  }

  function submitDialog() {
    if (state.mode !== 'dialog') return;
    var value = dialogInput.value;

    if (state.dialogKind === 'add') {
      var added = Config.addSource(state.config, value);
      if (!added.ok) {
        dialogHint.textContent = added.error;
        dialogHint.classList.add('is-error');
        dialogInput.focus();
        return;
      }
      saveConfig();
      syncSources();
      closeDialog();
      state.sourceIndex = state.sources.length - 1;
      renderSources();
      osd('已添加：' + added.source.label, 2200);
      // 直接切到新源，少按一次
      selectSource();
      return;
    }

    if (state.dialogKind === 'rename') {
      var renamed = Config.renameSource(state.config, state.dialogSourceId, value);
      if (!renamed.ok) {
        dialogHint.textContent = renamed.error;
        dialogHint.classList.add('is-error');
        dialogInput.focus();
        return;
      }
      saveConfig();
      syncSources();
      closeDialog();
      osd('已改名：' + renamed.source.label, 2200);
      return;
    }

    closeDialog();
  }

  /* ---------- 按键 ---------- */

  /** 播不了的时候：◀▶ 只给一句提示；确认交给 videoKey（信息层已显示，直接进换台层）。 */
  function errorKeys(code) {
    if (state.infoKind !== 'error') return false;
    if (code === 37 || code === 39) {
      osd('这个频道播不了 · 【▲ ▼】换台', 2200);
      return true;
    }
    return false;
  }

  /** 换台 / 缓冲等待中按确认：把提示层呼出来（播放器已经不管了，只给反馈） */
  function showBusy() {
    if (!state.current) return;
    showInfo('busy', (switchingEl.hidden ? '正在缓冲…' : '正在换台…') + ' · 再按【确认】打开换台界面');
  }

  function videoKey(code) {
    switch (code) {
      case 13:
      case 23:
        // 纯音频层：确认=暂停（进暂停界面）；其他提示层：确认打开换台界面；
        // 播放中确认=暂停，提示层（暂停/错误/换台中）里再按确认=打开换台层
        if (state.infoKind === 'audio') togglePlay();
        else if (state.infoKind) openChannels();
        else if (state.playing) togglePlay();
        else showBusy();
        return true;
      case 37:
        seekBy(-10);
        return true;
      case 39:
        seekBy(10);
        return true;
      case 38:
        step(-1);
        return true;
      case 40:
        step(1);
        return true;
      default:
        return false;
    }
  }

  function sourcesKey(code) {
    var count = state.sources.length + 1;
    switch (code) {
      case 38:
        state.sourceIndex = (state.sourceIndex - 1 + count) % count;
        renderSources();
        scrollToIndex(sourceList, state.sourceIndex);
        return true;
      case 40:
        state.sourceIndex = (state.sourceIndex + 1) % count;
        renderSources();
        scrollToIndex(sourceList, state.sourceIndex);
        return true;
      case 39:
        manageSource();
        return true;
      case 13:
      case 23:
        selectSource();
        return true;
      default:
        return false;
    }
  }

  var startupArmAt = 0;

  function channelsKey(code) {
    switch (code) {
      case 38:
        moveSelection(-1);
        return true;
      case 40:
        moveSelection(1);
        return true;
      case 37:
        state.column = 'groups';
        paintChannels();
        return true;
      case 39:
        // 设启动台防误触：连按两下右键才切换，第一次只给提示
        if (state.column === 'items') {
          var now = Date.now();
          if (now - startupArmAt <= 1600) {
            startupArmAt = 0;
            toggleStartup();
          } else {
            startupArmAt = now;
            osd('再按一次【▶】设置启动台', 1600);
          }
        } else { state.column = 'items'; paintChannels(); }
        return true;
      case 13:
      case 23:
        confirmChannel();
        return true;
      default:
        return false;
    }
  }

  function toggleMenu() {
    userPressed = true;
    if (state.mode === 'dialog' || state.mode === 'actions') return;
    if (state.mode === 'speed') { closeSpeed(); return; }
    if (state.mode === 'video') {
      // 非直播节目（音频/视频文件）：菜单 = 播放速度选择
      if (state.current && isFileMedia(state.current.url)) {
        openSpeed();
        return;
      }
      // 播放 / 暂停时按菜单：直接进换台层（当前源）；源没拉下来才去换源
      if (state.items.length) openChannels();
      else openSources();
      return;
    }
    if (state.mode === 'channels') {
      // 换台层再按一次菜单：去换源
      openSources();
      return;
    }
    // 换源层再按菜单：回到换台层（一个频道都没有就收起来）
    if (state.groups.length) openChannels();
    else closePanels();
  }

  function onKeyDown(event) {
    var code = event.keyCode;
    var handled = false;

    if (state.mode === 'dialog') {
      // 输入法正在拼字时，回车是选词，不是提交
      if (event.isComposing || code === 229) return;
      // 输入框自己处理字符、方向键、退格；这里只管确认和返回
      if (code === 13) {
        submitDialog();
        handled = true;
      } else if (code === 4 || code === 27) {
        closeDialog();
        handled = true;
      } else {
        return;
      }
    } else if (code === 82 || code === 93) {
      toggleMenu();
      handled = true;
    } else if (code === 4 || code === 27) {
      handled = window.__simpleBack();
    } else if (state.mode === 'video') {
      handled = errorKeys(code) || videoKey(code);
    } else if (state.mode === 'sources') {
      handled = sourcesKey(code);
    } else if (state.mode === 'actions') {
      handled = actionsKey(code);
    } else if (state.mode === 'speed') {
      handled = speedKey(code);
    } else {
      handled = channelsKey(code);
    }

    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  window.__simpleBack = function () {
    if (state.mode === 'dialog') { closeDialog(); return true; }
    if (state.mode === 'actions') { closeActions(); return true; }
    if (state.mode === 'speed') { closeSpeed(); return true; }
    if (state.mode !== 'video') { closePanels(); return true; }
    // 暂停层里按后退：直接恢复播放，不算退出动作
    if (state.infoKind === 'pause') {
      state.infoKind = '';
      hideInfo();
      shell('playerPlay');
      osd(state.current ? state.current.title : '', 1200);
      return true;
    }
    // 换台 / 缓冲的提示层：只收起提示层，播放器还在加载，不动它
    if (state.infoKind === 'busy') {
      hideInfo();
      return true;
    }
    // 纯音频提示层是虚拟画面的一部分：后退不关它，连按两下由壳退出 App
    return false;
  };

  window.__simpleToast = function (text) {
    osd(text, 2200);
    return true;
  };

  window.__simpleKey = function (name) {
    switch (name) {
      case 'menu': toggleMenu(); break;
      case 'toggle': togglePlay(); break;
      case 'play': if (!state.playing) shell('playerPlay'); break;
      case 'pause': if (state.playing) shell('playerPause'); break;
      case 'next': step(1); break;
      case 'prev': step(-1); break;
      case 'ff': seekBy(30); break;
      case 'rew': seekBy(-10); break;
      default: return false;
    }
    return true;
  };

  /* ---------- 原生播放器 → 页面 ---------- */

  window.__nativeEvent = function (type, value) {
    switch (type) {
      case 'ready':
        state.durationMs = value || 0;
        clearTimeout(watchdogTimer);
        break;
      case 'playing':
        state.playing = true;
        clearTimeout(bufferTimer);
        clearTimeout(watchdogTimer);
        hideInfo();
        // 轨道报告可能晚到这里：纯音频重新把提示层放上来
        reconcileAudioInfo();
        hideSwitching();
        markWatched();
        if (state.pendingTitle) {
          osd(state.pendingTitle, 1600);
          state.pendingTitle = '';
        }
        break;
      case 'audioOnly':
        // 原生按轨道报告：0=有视频轨，1=纯音频（mp3 等）
        state.audioOnly = !!value;
        if (state.mode === 'video') reconcileAudioInfo();
        break;
      case 'paused':
        // 用户主动暂停：显示台名 + 按键说明（换台/缓冲过程中不弹）
        state.playing = false;
        if (switchingEl.hidden && state.mode === 'video') {
          showInfo('pause', '已暂停 · 再按【确认】打开换台界面');
          // 纯音频暂停时收起进度条，不挡暂停界面的按钮说明
          syncAudioProgress();
        }
        break;
      case 'ended':
        state.playing = false;
        clearTimeout(watchdogTimer);
        // 非直播节目（音频/视频文件）：播完自动接下一个，最后一个播完回到第一个
        if (state.current && isFileMedia(state.current.url)) {
          step(1);
          break;
        }
        // 直播源不该“播完”。源站偶尔返回带 ENDLIST 的假列表（几段就结束），
        // 以前这里直接跳下一台，结果整晚在频道之间无限循环。重连一次，再不行就停住。
        if (state.current && state.endedRetries < 1) {
          state.endedRetries += 1;
          play(state.current, { force: true });
        } else {
          hideSwitching();
          showInfo('error', '这个频道没有信号 · 【▲ ▼】换台');
        }
        break;
      case 'buffering':
        if (value) {
          clearTimeout(bufferTimer);
          // 卡住时不要弹「暂停」，而是把台名 + 网速摆出来，直到重新出画
          bufferTimer = setTimeout(function () {
            // 面板打开时不抢画面：换源/换台层自己会说明情况
            if (state.playing || state.mode !== 'video') return;
            showSwitching(state.current ? state.current.title : '正在缓冲…');
          }, 1200);
        } else {
          clearTimeout(bufferTimer);
          if (!state.playing && state.mode === 'video') hideSwitching();
        }
        break;
      case 'error':
        state.playing = false;
        clearTimeout(watchdogTimer);
        hideSwitching();
        showInfo('error', '这个频道播不了 · 【▲ ▼】换台');
        break;
      case 'unstable':
        // 原生侧发现源站连续断流（90 秒内 8 次加载失败），主动停了
        state.playing = false;
        clearTimeout(watchdogTimer);
        hideSwitching();
        showInfo('error', '这个源一直断流，先停下了 · 【▲ ▼】换台');
        break;
      default:
        break;
    }
  };

  window.__nativeTick = function (position, duration, playing, bytesPerSecond) {
    state.posMs = position || 0;
    if (duration) state.durationMs = duration;
    state.playing = !!playing;
    if (typeof bytesPerSecond === 'number') state.bandwidth = bytesPerSecond;
    if (progressEl.classList.contains('is-visible')) updateProgress();
    paintSpeed();
  };

  document.addEventListener('contextmenu', function (event) { event.preventDefault(); });
  window.addEventListener('keydown', onKeyDown, true);

  /* ---------- 启动 ---------- */

  function boot() {
    progressEl.hidden = false;
    osdEl.hidden = false;
    sourcePanel.hidden = false;
    channelPanel.hidden = false;
    actionPanel.hidden = false;
    infoEl.hidden = true;

    if (!Parser || !SDK || !Config) {
      showSwitching('播放器脚本加载失败');
      return;
    }

    if (!SHELL) {
      // 没有壳就没有原生播放器，这套界面用不了
      showSwitching('请用「气象分析」电视版打开');
      return;
    }

    document.documentElement.classList.add('native');
    showSwitching('正在加载…');

    state.config = Config.load(localStorage);
    state.profileId = Config.profileId(params.get('profile'));
    syncSources();

    // 两个入口启动规则一致：有启动台开启动台，否则接最后观看；目标找不到都按漏斗回落
    var startSource = startupSource();
    state.activeId = params.get('m3u') ? 'custom:url' : (startSource ? startSource.id : '');

    renderSources();
    var source = activeSource();
    if (!source) {
      hideSwitching();
      osd('没有可用的节目源', 4000);
      return;
    }

    fetchWithFallback(source)
      .then(function (result) {
        state.activeId = result.source.id;
        applyItems(result.source, result.items, { autoplay: true, startup: true });
      })
      .catch(function (error) {
        hideSwitching();
        osd('播放列表加载失败：' + ((error && error.message) || '网络错误'), 5000);
      });

    setInterval(function () {
      if (document.hidden || !state.items.length || !state.source) return;
      if (Date.now() - state.loadedAt < REFRESH_MS) return;
      fetchSource(state.source)
        .then(function (result) {
          applyItems(state.source, parseItems(result), { keep: true });
        })
        .catch(function () { /* 静默失败 */ });
    }, 60000);
  }

  /* 转圈：CSS 无限动画会让透明 WebView 每帧合成一次整屏，缓冲时 GPU/CPU
     被白白吃掉。改成 JS 每 125ms 转 30°，只影响那几个小圆环。 */
  var spinDeg = 0;
  setInterval(function () {
    spinDeg = (spinDeg + 30) % 360;
    var list = document.querySelectorAll('.spinner');
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].offsetParent) list[i].style.transform = 'rotate(' + spinDeg + 'deg)';
    }
  }, 125);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
