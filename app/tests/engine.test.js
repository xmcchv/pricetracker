const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const store = new Map();
const fakeStorage = {
  async getItem(k) {
    return store.has(k) ? store.get(k) : null;
  },
  async setItem(k, v) {
    store.set(k, v);
  },
  async removeItem(k) {
    store.delete(k);
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@react-native-async-storage/async-storage') {
    return { __esModule: true, default: fakeStorage };
  }
  return origLoad.apply(this, arguments);
};

const engine = require(path.join(__dirname, '..', 'tests_dist', 'local', 'engine.js'));
const collectors = require(path.join(__dirname, '..', 'tests_dist', 'local', 'collectors.js'));

const DB_KEY = 'pricetracker_local_db_v1';

function resetStore(initial) {
  store.clear();
  if (initial) store.set(DB_KEY, JSON.stringify(initial));
  engine.__setStorageForTest(fakeStorage);
}

function legacyDb() {
  return {
    version: 1,
    seq: { product: 2, item: 3, point: 6 },
    products: [{ id: 1, name: '测试商品', kind: 'general', created_at: 1 }],
    items: [
      {
        id: 1,
        name: '拼多多店',
        category: 'other',
        unit: '元',
        source_type: 'manual',
        source_ref: 'https://p.pinduoduo.com/x',
        params: { platform: 'pdd', shop: '拼多多店', url: 'https://p.pinduoduo.com/x', adjust: -10 },
        target_price: null,
        target_direction: 'below',
        enabled: true,
        product_id: 1,
        role: 'default',
        created_at: 1,
      },
    ],
    points: {
      '1': [
        { id: 1, item_id: 1, price: 100, ts: 1700000000, source: 'manual', note: 'a' },
        { id: 2, item_id: 1, price: 120, ts: 1700000600, source: 'manual', note: 'b' },
        { id: 3, item_id: 1, price: 90, ts: 1700086400, source: 'manual', note: 'c' },
      ],
    },
    meta: { firstBackfillAttempted: true, barHistoryV2Done: true, lastAutoRefresh: Date.now() },
  };
}

test('平台识别与链接提取', () => {
  assert.equal(collectors.detectShopPlatform('https://item.jd.com/100012043978.html').key, 'jd');
  assert.equal(collectors.detectShopPlatform('【淘宝】https://m.tb.cn/h.abc').key, 'taobao');
  assert.equal(collectors.detectShopPlatform('https://mobile.yangkeduo.com/goods.html?goods_id=1').key, 'pdd');
  assert.equal(collectors.detectShopPlatform('https://haohuo.jinritemai.com/views/product/item?id=1').key, 'douyin');
  assert.equal(collectors.detectShopPlatform('https://example.com/item/1').key, 'other');
  assert.equal(collectors.extractFirstUrl('看看这个 https://item.jd.com/1.html，好用'), 'https://item.jd.com/1.html');
});

test('黄金交易时段判断（北京时间，含夜盘）', () => {
  const ts = (s) => Date.parse(s);
  assert.equal(collectors.isGoldMarketOpen(ts('2026-12-29T10:00:00+08:00')), true); // 周二日盘
  assert.equal(collectors.isGoldMarketOpen(ts('2026-12-29T12:00:00+08:00')), false); // 午休
  assert.equal(collectors.isGoldMarketOpen(ts('2026-12-29T22:40:00+08:00')), true); // 周二夜盘
  assert.equal(collectors.isGoldMarketOpen(ts('2026-12-30T01:30:00+08:00')), true); // 周三凌晨夜盘
  assert.equal(collectors.isGoldMarketOpen(ts('2026-12-28T01:30:00+08:00')), false); // 周一凌晨无夜盘
  assert.equal(collectors.isGoldMarketOpen(ts('2027-01-02T10:00:00+08:00')), false); // 周六
});

test('旧版单 key 数据库迁移为分片存储，重启可恢复', async () => {
  resetStore(legacyDb());
  await engine.initLocalEngine();
  const header = JSON.parse(store.get(DB_KEY));
  assert.equal('points' in header, false);
  assert.deepEqual([...store.keys()].filter((k) => k.startsWith('pricetracker_points_v1:')), ['pricetracker_points_v1:1']);
  assert.equal(JSON.parse(store.get('pricetracker_points_v1:1')).length, 3);

  // 模拟重启：清空内存状态，从分片存储重新加载
  engine.__setStorageForTest(fakeStorage);
  await engine.initLocalEngine();
  const hist = await engine.localApi.history(1, 0);
  assert.equal(hist.stats.count, 3);
  assert.equal(hist.stats.current, 90);
  assert.equal(hist.coverage.count, 3);
  // 同一天两点 100/120 + 次日 90：首日 开=100 高=120 低=100 收=120；次日 开=前收120 收=90
  assert.equal(hist.candles.length, 2);
  assert.deepEqual(
    { open: hist.candles[0].open, high: hist.candles[0].high, low: hist.candles[0].low, close: hist.candles[0].close },
    { open: 100, high: 120, low: 100, close: 120 }
  );
  assert.deepEqual(
    { open: hist.candles[1].open, high: hist.candles[1].high, low: hist.candles[1].low, close: hist.candles[1].close },
    { open: 120, high: 120, low: 90, close: 90 }
  );

  const stats = await engine.localApi.storageStats();
  assert.equal(stats.total_points, 3);
  assert.ok(stats.total_bytes > 0);
  assert.equal(stats.items[0].count, 3);
});

test('删除最后一个价格项保留商品并清理分片；新增价格点只落对应分片', async () => {
  resetStore(legacyDb());
  await engine.initLocalEngine();

  await engine.localApi.deleteItem(1);
  const header = JSON.parse(store.get(DB_KEY));
  assert.equal(header.products.length, 1);
  assert.equal(header.items.length, 0);
  assert.equal(store.has('pricetracker_points_v1:1'), false);

  const created = await engine.localApi.createProduct({
    name: '新商品',
    kind: 'general',
    items: [
      {
        name: '京东自营',
        category: 'other',
        unit: '元',
        source_type: 'manual',
        source_ref: 'https://item.jd.com/1.html',
        role: 'default',
        params: { platform: 'jd', shop: '京东自营', url: 'https://item.jd.com/1.html' },
        initial_price: 1999,
      },
    ],
  });
  const itemId = created.items[0].id;
  await engine.localApi.addPrice(itemId, { price: 1899, note: '券后' });
  const shard = JSON.parse(store.get('pricetracker_points_v1:' + itemId));
  assert.deepEqual(shard.map((p) => p.price), [1999, 1899]);

  engine.__setStorageForTest(fakeStorage);
  await engine.initLocalEngine();
  const h2 = await engine.localApi.history(itemId, 0);
  assert.equal(h2.stats.count, 2);
  assert.equal(h2.stats.current, 1899);
});

test('多链接商品列表按最低价选择 primary；黄金默认角色为基础金价', async () => {
  const NOW = Math.floor(Date.now() / 1000) - 60;
  const db = {
    version: 1,
    seq: { product: 3, item: 6, point: 6 },
    products: [
      { id: 1, name: '比价商品', kind: 'general', created_at: 1 },
      { id: 2, name: '黄金', kind: 'gold', created_at: 2 },
    ],
    items: [
      { id: 1, name: 'A店', category: 'other', unit: '元', source_type: 'manual', source_ref: '', params: { shop: 'A店' }, target_price: null, target_direction: 'below', enabled: true, product_id: 1, role: 'default', created_at: 1 },
      { id: 2, name: 'B店', category: 'other', unit: '元', source_type: 'manual', source_ref: '', params: { shop: 'B店' }, target_price: null, target_direction: 'below', enabled: true, product_id: 1, role: 'default', created_at: 1 },
      { id: 3, name: 'Au99.99', category: 'gold_spot', unit: '元/克', source_type: 'gold_spot', source_ref: 'au9999', params: {}, target_price: null, target_direction: 'below', enabled: true, product_id: 2, role: 'base', created_at: 2 },
      { id: 4, name: '建行金条', category: 'gold_bar', unit: '元/克', source_type: 'gold_quote', source_ref: 'ccb-longding', params: { section: 'ccb-longding' }, target_price: null, target_direction: 'below', enabled: true, product_id: 2, role: 'bar', created_at: 2 },
    ],
    points: {
      '1': [{ id: 1, item_id: 1, price: 200, ts: NOW, source: 'manual', note: '' }],
      '2': [{ id: 2, item_id: 2, price: 180, ts: NOW, source: 'manual', note: '' }],
      '3': [{ id: 3, item_id: 3, price: 770, ts: NOW, source: 'real', note: '' }],
      '4': [{ id: 4, item_id: 4, price: 795, ts: NOW, source: 'real', note: '' }],
    },
    meta: { firstBackfillAttempted: true, barHistoryV2Done: true, lastAutoRefresh: Date.now() },
  };
  resetStore(db);
  await engine.initLocalEngine();
  const res = await engine.localApi.products(30);
  const general = res.products.find((p) => p.product.id === 1);
  assert.equal(general.primary.item.id, 2);
  const gold = res.products.find((p) => p.product.id === 2);
  assert.equal(gold.default_role, 'base');
  assert.equal(gold.primary.item.id, 3);
  const detail = await engine.localApi.productDetail(2, 30);
  assert.equal(detail.default_role, 'base');
});
