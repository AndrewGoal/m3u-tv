'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Config = require('../player/tv-config.js');

function fakeStorage() {
  const data = {};
  return {
    getItem(key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem(key, value) { data[key] = String(value); },
    data
  };
}

const target = { sourceId: 'builtin:iptv-file', group: '•中國「Relay」', title: 'CCTV 1 综合「Relay」', index: 0 };

test('默认配置：五个内置源 + 两个独立入口', () => {
  const config = Config.createConfig();
  assert.equal(config.sources.length, 5);
  assert.deepEqual(config.sources.map((s) => s.id), [
    'builtin:weather-live', 'builtin:weather-file', 'builtin:iptv-file',
    'builtin:gentle-lowly', 'builtin:iptv-cn'
  ]);
  assert.deepEqual(config.sources.slice(3).map((s) => s.label), ['柔和谦卑', '电视节目（国内）']);
  assert.equal(config.profiles.simple.startup.mode, 'last');
  assert.equal(config.profiles.tv.startup.mode, 'last');
  assert.equal(config.profiles.simple.lastWatched, null);
});

test('两个入口启动规则一致：启动台优先，其次最后观看，都没有就回落到第一个源', () => {
  const config = Config.createConfig();
  assert.equal(Config.DEFAULT_SOURCE_MODE, undefined);

  const simple = Config.profileOf(config, 'simple');
  const tv = Config.profileOf(config, 'tv');
  assert.equal(Config.startupTarget(simple), null);
  assert.equal(Config.startupTarget(tv), null);

  const last = { sourceId: 'builtin:iptv-file', group: '中国', title: 'CCTV 1' };
  simple.lastWatched = last;
  tv.lastWatched = last;
  assert.deepEqual(Config.startupTarget(simple), last);
  assert.deepEqual(Config.startupTarget(tv), last);

  simple.startup = { mode: 'channel', target };
  assert.deepEqual(Config.startupTarget(simple), target);
  assert.deepEqual(Config.startupTarget(tv), last);
});

test('normalize：内置源始终在最前，坏数据和重复地址被丢掉', () => {
  const config = Config.normalize({
    sources: [
      { id: 'builtin:iptv-file', label: '被改过的名字', url: 'x' },
      { id: 'user:1', label: '风起云涌', url: 'https://a.example/list.m3u' },
      { id: 'user:2', label: '重复地址', url: 'https://a.example/list.m3u' },
      { id: 'user:3', label: '没有地址' },
      { id: 'user:4', label: '', url: 'https://b.example/list.m3u' }
    ]
  });
  assert.equal(config.sources.length, 7);
  assert.deepEqual(config.sources.slice(0, 5).map((s) => s.id), [
    'builtin:weather-live', 'builtin:weather-file', 'builtin:iptv-file',
    'builtin:gentle-lowly', 'builtin:iptv-cn'
  ]);
  assert.equal(config.sources[0].label, '气象分析（无滞后，现取）');
  assert.deepEqual(config.sources.slice(5).map((s) => s.url), [
    'https://a.example/list.m3u', 'https://b.example/list.m3u'
  ]);
  assert.equal(config.sources[5].label, '风起云涌');
  assert.equal(config.sources[6].label, 'm3u 源');
});

test('addSource：只收 http(s)、去重、默认四字名', () => {
  const config = Config.createConfig();

  assert.equal(Config.addSource(config, '').ok, false);
  assert.equal(Config.addSource(config, 'ftp://x/list.m3u').ok, false);
  assert.equal(Config.addSource(config, 'not a url').ok, false);

  const first = Config.addSource(config, '  https://a.example/list.m3u  ');
  assert.equal(first.ok, true);
  assert.equal(first.source.url, 'https://a.example/list.m3u');
  assert.equal(Array.from(first.source.label).length, 4);
  assert.equal(first.source.builtin, false);

  assert.equal(Config.addSource(config, 'https://a.example/list.m3u').ok, false);

  const named = Config.addSource(config, 'https://b.example/list.m3u', '  自定义名字  ');
  assert.equal(named.source.label, '自定义名字');
  assert.equal(config.sources.length, 7);
});

test('内置源不能删、不能改名；自定义源可以', () => {
  const config = Config.createConfig();
  const custom = Config.addSource(config, 'https://a.example/list.m3u').source;

  assert.equal(Config.removeSource(config, 'builtin:iptv-file').ok, false);
  assert.equal(Config.renameSource(config, 'builtin:iptv-file', '新名字').ok, false);
  assert.equal(Config.findSource(config, 'builtin:iptv-file').label, '电视节目（国内外电视台）');

  assert.equal(Config.renameSource(config, custom.id, '  ').ok, false);
  assert.equal(Config.renameSource(config, custom.id, '柳暗花明').ok, true);
  assert.equal(custom.label, '柳暗花明');

  assert.equal(Config.removeSource(config, custom.id).ok, true);
  assert.equal(config.sources.length, 5);
});

test('resolveStartup：严格同名，台/分类不见了按阶梯回落', () => {
  const groups = [
    { name: '中国', items: [{ title: 'CCTV 1', group: '中国' }, { title: 'CCTV 2', group: '中国' }] },
    { name: '台湾', items: [{ title: '中视', group: '台湾' }] }
  ];

  assert.equal(Config.resolveStartup(groups, { group: '台湾', title: '中视' }), groups[1].items[0]);
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV 2' }), groups[0].items[1]);

  // 台不见了 → 本分类第一个
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV 9' }), groups[0].items[0]);
  // 分类不见了 → 第一个分类第一个
  assert.equal(Config.resolveStartup(groups, { group: '香港', title: '翡翠台' }), groups[0].items[0]);
  // 没有目标 → 第一个
  assert.equal(Config.resolveStartup(groups, null), groups[0].items[0]);
  // 空列表
  assert.equal(Config.resolveStartup([], target), null);
});

test('resolveStartup 不做模糊匹配（多余空格也算不同）', () => {
  const groups = [{ name: '中国', items: [{ title: 'CCTV 1', group: '中国' }] }];
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV1' }), groups[0].items[0]);
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: ' CCTV 1' }), groups[0].items[0]);
});

test('启动台身份最后一级是“当前分类下的频道序号”：重名台各算各的', () => {
  const first = { title: 'CCTV 1', group: '中国', url: 'http://a/1' };
  const other = { title: 'CCTV 2', group: '中国', url: 'http://a/2' };
  const second = { title: 'CCTV 1', group: '中国', url: 'http://a/3' };
  const groups = [{ name: '中国', items: [first, other, second] }];

  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV 1', index: 0 }), first);
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV 1', index: 2 }), second);

  // 序号对不上（源里插台 / 删台）：退回本分类第一个同名台
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV 1', index: 1 }), first);
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV 1', index: 99 }), first);
  // 旧配置没有 index：当作 0，仍然按台名找得到
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV 1' }), first);
  assert.equal(Config.resolveStartup(groups, { group: '中国', title: 'CCTV 2' }), other);
});

test('normalizeTarget：序号缺失或非法时补 0，合法序号保留', () => {
  const storage = fakeStorage();
  const config = Config.createConfig();
  config.profiles.simple.startup = {
    mode: 'channel',
    target: { sourceId: 'builtin:iptv-file', group: '中国', title: 'CCTV 1' }
  };
  config.profiles.simple.lastWatched = {
    sourceId: 'builtin:iptv-file', group: '中国', title: 'CCTV 1', index: 3, at: 9
  };
  Config.save(storage, config);

  const restored = Config.load(storage);
  assert.equal(restored.profiles.simple.startup.target.index, 0);
  assert.equal(restored.profiles.simple.lastWatched.index, 3);

  const bad = Config.normalize({
    profiles: { simple: { startup: { mode: 'channel', target: { sourceId: 's', group: 'g', title: 't', index: -4 } } } }
  });
  assert.equal(bad.profiles.simple.startup.target.index, 0);
});

test('两个入口的启动台和最后观看互不影响，并且能落盘还原', () => {
  const storage = fakeStorage();
  const config = Config.load(storage);

  config.profiles.simple.startup = { mode: 'channel', target };
  config.profiles.simple.lastWatched = target;
  config.profiles.tv.lastWatched = { sourceId: 'builtin:iptv-file', group: '台湾', title: '中视', at: 1 };

  assert.equal(Config.startupTarget(Config.profileOf(config, 'simple')).title, target.title);
  assert.equal(Config.startupTarget(Config.profileOf(config, 'tv')).title, '中视');
  assert.equal(Config.profileOf(config, 'tv').startup.mode, 'last');

  Config.save(storage, config);
  const restored = Config.load(storage);

  assert.equal(restored.profiles.simple.startup.mode, 'channel');
  assert.deepEqual(restored.profiles.simple.startup.target, target);
  assert.equal(restored.profiles.tv.startup.mode, 'last');
  assert.equal(restored.profiles.tv.lastWatched.title, '中视');
  // 不认识的入口名回落到 simple
  assert.equal(Config.profileOf(restored, 'nope').startup.mode, 'channel');
});

test('isStartupItem 只认固定台，不认最后观看，且要序号也对上', () => {
  const profile = { startup: { mode: 'channel', target }, lastWatched: target };
  assert.equal(Config.isStartupItem(profile, target.sourceId, target.group, { title: target.title }, 0), true);
  assert.equal(Config.isStartupItem(profile, target.sourceId, target.group, { title: target.title }, 1), false);
  assert.equal(Config.isStartupItem(profile, 'builtin:weather-file', target.group, { title: target.title }, 0), false);

  profile.startup = { mode: 'last', target: null };
  assert.equal(Config.isStartupItem(profile, target.sourceId, target.group, { title: target.title }, 0), false);
});
