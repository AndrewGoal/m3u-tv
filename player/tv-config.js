/**
 * 电视端配置：节目源、每个桌面入口独立的启动台。
 *
 * 同时支持浏览器（window.TVConfig）与 Node（require），便于单元测试。
 *
 * 配置结构：
 *   {
 *     version: 1,
 *     sources: [ { id, label, url|provider, builtin? } ],
 *     profiles: {
 *       simple: { startup: { mode: 'last'|'channel', target: {sourceId,group,title,index}|null },
 *                 lastWatched: {sourceId,group,title,index,at}|null },
 *       tv: { ... }
 *     }
 *   }
 *
 * 台的完整身份 = 源 + 分类名 + 台名 + 当前分类下的频道序号（0 起）。
 * 最后一级用来区分同一分类里的重名台；旧配置没有 index 时补 0。
 *
 * 节目源数组由两个入口共享；startup / lastWatched 各自独立。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TVConfig = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE_KEY = 'm3u-tv:config:v1';
  var VERSION = 1;
  var PROFILE_IDS = ['simple', 'tv'];

  var WEATHER_M3U_URL = 'https://andrewgoal.github.io/cctv_weather_forecasting_m3u/cctv_weather_forecasting.m3u';
  var IPTV_M3U_URL = 'https://iptv.yang-1989.xyz/playlist.m3u';
  var GENTLE_LOWLY_M3U_URL = 'https://raw.githubusercontent.com/AndrewGoal/gentle_and_lowly_mp3_download/master/gentle_and_lowly.m3u';
  var IPTV_CN_M3U_URL = 'https://guovin.github.io/iptv-api/ipv4.m3u';

  var BUILTIN_SOURCES = [
    { id: 'builtin:weather-live', label: '气象分析（无滞后，现取）', provider: 'weatherLive', builtin: true },
    { id: 'builtin:weather-file', label: '气象分析（或滞后，兜底）', url: WEATHER_M3U_URL, builtin: true },
    { id: 'builtin:iptv-file', label: '电视节目（国内外电视台）', url: IPTV_M3U_URL, builtin: true },
    { id: 'builtin:gentle-lowly', label: '柔和谦卑', url: GENTLE_LOWLY_M3U_URL, builtin: true },
    { id: 'builtin:iptv-cn', label: '电视节目（国内）', url: IPTV_CN_M3U_URL, builtin: true }
  ];

  /** 新节目源的默认名字：四字成语 / 短语 */
  var NAME_POOL = [
    '海纳百川', '气象万千', '万象更新', '川流不息', '风起云涌', '云开雾散',
    '山清水秀', '柳暗花明', '一帆风顺', '龙马精神', '蒸蒸日上', '欣欣向荣',
    '厚德载物', '自强不息', '宁静致远', '天道酬勤', '海阔天空', '鹏程万里',
    '锦绣前程', '春意盎然', '秋高气爽', '星罗棋布', '水落石出', '峰回路转',
    '别有洞天', '心旷神怡', '百花齐放', '百家争鸣', '旭日东升', '皓月千里'
  ];

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function emptyProfile() {
    return {
      startup: { mode: 'last', target: null },
      lastWatched: null
    };
  }

  function createConfig() {
    var config = { version: VERSION, sources: clone(BUILTIN_SOURCES), profiles: {} };
    PROFILE_IDS.forEach(function (id) {
      config.profiles[id] = emptyProfile();
    });
    return config;
  }

  function profileId(value) {
    return PROFILE_IDS.indexOf(value) >= 0 ? value : 'simple';
  }

  function profileOf(config, id) {
    return config.profiles[profileId(id)];
  }

  function normalizeTarget(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var sourceId = String(raw.sourceId == null ? '' : raw.sourceId);
    var group = String(raw.group == null ? '' : raw.group);
    var title = String(raw.title == null ? '' : raw.title);
    if (!sourceId || !group || !title) return null;
    var index = Number(raw.index);
    if (!isFinite(index) || index < 0) index = 0;
    var target = { sourceId: sourceId, group: group, title: title, index: Math.floor(index) };
    if (typeof raw.at === 'number') target.at = raw.at;
    return target;
  }

  function normalizeProfile(raw) {
    var profile = emptyProfile();
    if (!raw || typeof raw !== 'object') return profile;

    var startup = raw.startup || {};
    var target = normalizeTarget(startup.target);
    if (startup.mode === 'channel' && target) {
      profile.startup = { mode: 'channel', target: target };
    }

    var last = normalizeTarget(raw.lastWatched);
    if (last) profile.lastWatched = last;
    return profile;
  }

  function normalizeSource(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var url = typeof raw.url === 'string' ? raw.url.trim() : '';
    var provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
    if (!url && !provider) return null;
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : ('user:' + Date.now() + ':' + Math.floor(Math.random() * 1000)),
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : 'm3u 源',
      url: url,
      provider: provider,
      builtin: !!raw.builtin,
      custom: !raw.builtin
    };
  }

  /** 把存储里的东西收拾干净：五个内置源始终在最前，坏数据直接丢掉 */
  function normalize(raw) {
    var config = createConfig();
    if (!raw || typeof raw !== 'object') return config;

    var saved = Array.isArray(raw.sources) ? raw.sources : [];

    // 内置源固定不变：不能删，也不允许改名
    config.sources = BUILTIN_SOURCES.map(function (builtin) {
      return {
        id: builtin.id,
        label: builtin.label,
        url: builtin.url || '',
        provider: builtin.provider || '',
        builtin: true,
        custom: false
      };
    });

    var seen = {};
    BUILTIN_SOURCES.forEach(function (builtin) {
      if (builtin.url) seen['url:' + builtin.url] = true;
      if (builtin.provider) seen['provider:' + builtin.provider] = true;
    });

    saved.forEach(function (item) {
      var source = normalizeSource(item);
      if (!source || source.builtin) return;
      if (BUILTIN_SOURCES.some(function (builtin) { return builtin.id === source.id; })) return;
      var key = source.provider ? 'provider:' + source.provider : 'url:' + source.url;
      if (seen[key]) return;
      seen[key] = true;
      source.custom = true;
      config.sources.push(source);
    });

    PROFILE_IDS.forEach(function (id) {
      config.profiles[id] = normalizeProfile(raw.profiles && raw.profiles[id]);
    });
    return config;
  }

  function load(storage) {
    try {
      var raw = storage && storage.getItem(STORAGE_KEY);
      if (raw) return normalize(JSON.parse(raw));
    } catch (err) { /* 存储坏了就用默认 */ }
    return createConfig();
  }

  function save(storage, config) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(config));
      return true;
    } catch (err) {
      return false;
    }
  }

  function pickName(used) {
    var taken = {};
    (used || []).forEach(function (label) { taken[label] = true; });
    var name = NAME_POOL[Math.floor(Math.random() * NAME_POOL.length)];
    for (var i = 0; i < 12 && taken[name]; i += 1) {
      name = NAME_POOL[Math.floor(Math.random() * NAME_POOL.length)];
    }
    return name;
  }

  function normalizeUrl(value) {
    var text = String(value == null ? '' : value).trim();
    if (!/^https?:\/\//i.test(text)) return '';
    try {
      return new URL(text).href;
    } catch (err) {
      return '';
    }
  }

  function addSource(config, url, label) {
    var normalized = normalizeUrl(url);
    if (!normalized) return { ok: false, error: '请输入 http(s) 开头的 m3u 地址' };

    var duplicate = config.sources.some(function (source) { return source.url === normalized; });
    if (duplicate) return { ok: false, error: '这个地址已经添加过了' };

    var name = String(label == null ? '' : label).trim();
    if (!name) {
      name = pickName(config.sources.map(function (source) { return source.label; }));
    }

    var source = {
      id: 'user:' + Date.now() + ':' + Math.floor(Math.random() * 1000),
      label: name,
      url: normalized,
      builtin: false,
      custom: true
    };
    config.sources.push(source);
    return { ok: true, source: source };
  }

  function findSource(config, id) {
    for (var i = 0; i < config.sources.length; i += 1) {
      if (config.sources[i].id === id) return config.sources[i];
    }
    return null;
  }

  function removeSource(config, id) {
    var source = findSource(config, id);
    if (!source) return { ok: false, error: '找不到这个节目源' };
    if (source.builtin) return { ok: false, error: '内置源不能删除' };
    config.sources = config.sources.filter(function (item) { return item.id !== id; });
    return { ok: true, source: source };
  }

  function renameSource(config, id, label) {
    var source = findSource(config, id);
    if (!source) return { ok: false, error: '找不到这个节目源' };
    if (source.builtin) return { ok: false, error: '内置源不能改名' };
    var name = String(label == null ? '' : label).trim();
    if (!name) return { ok: false, error: '名字不能为空' };
    source.label = name;
    return { ok: true, source: source };
  }

  /** 当前启动目标：固定台，或最后观看的台 */
  function startupTarget(profile) {
    if (!profile || !profile.startup) return null;
    if (profile.startup.mode === 'channel') return profile.startup.target || null;
    return profile.lastWatched || null;
  }

  /**
   * 在已加载的分类里定位启动台。
   * 严格按 源 + 分类名 + 台名 + 当前分类下的频道序号 匹配，不做模糊：
   *   序号对不上（源里插台 / 删台）→ 本分类第一个同名台
   *   台不见了 → 所在分类的第一个台
   *   分类不见了 → 第一个分类的第一个台
   */
  function resolveStartup(groups, target) {
    if (!groups || !groups.length) return null;
    var first = groups[0].items && groups[0].items[0];
    if (!target) return first || null;

    var targetIndex = typeof target.index === 'number' && target.index >= 0 ? target.index : 0;
    for (var i = 0; i < groups.length; i += 1) {
      if (groups[i].name !== target.group) continue;
      var items = groups[i].items || [];

      // 最末一级：分类内序号和台名都对得上，就是它（同名台靠序号区分）
      if (items[targetIndex] && items[targetIndex].title === target.title) {
        return items[targetIndex];
      }
      // 序号变了：退回本分类第一个同名台
      for (var j = 0; j < items.length; j += 1) {
        if (items[j].title === target.title) return items[j];
      }
      return items[0] || first || null;
    }
    return first || null;
  }

  function isStartupItem(profile, sourceId, group, item, index) {
    if (!profile || !item) return false;
    var target = profile.startup && profile.startup.mode === 'channel' ? profile.startup.target : null;
    if (!target || target.sourceId !== sourceId || target.group !== group || target.title !== item.title) return false;
    var targetIndex = typeof target.index === 'number' && target.index >= 0 ? target.index : 0;
    return targetIndex === (typeof index === 'number' ? index : 0);
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    BUILTIN_SOURCES: BUILTIN_SOURCES,
    PROFILE_IDS: PROFILE_IDS,
    createConfig: createConfig,
    normalize: normalize,
    load: load,
    save: save,
    profileId: profileId,
    profileOf: profileOf,
    pickName: pickName,
    addSource: addSource,
    findSource: findSource,
    removeSource: removeSource,
    renameSource: renameSource,
    startupTarget: startupTarget,
    resolveStartup: resolveStartup,
    isStartupItem: isStartupItem
  };
});
