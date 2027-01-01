import AsyncStorage from '@react-native-async-storage/async-storage';
import { CandlePoint, Item, OverviewSummary, PricePoint, Product, ProductKind, Stats } from '../types';
import {
  BANK_BAR_PRESETS,
  JEWELRY_BRAND_PRESETS,
  extractSku,
  fetchCngoldBankBarHistory,
  fetchGoldDailyCandles,
  fetchGoldIntraday,
  fetchGoldRealtimeQuote,
  fetchJdPrice,
  fetchJinjiaHistory,
  fetchSgeOfficialCloses,
  fetchSinaGold,
  fetchTaobaoPrice,
  fetchTgdBars,
  fetchUrlPrice,
  fetchXianyuCustomApi,
  resolveJdTarget,
  resolveTaobaoTarget,
} from './collectors';

const STORAGE_KEY = 'pricetracker_local_db_v1';
const POINT_KEY_PREFIX = 'pricetracker_points_v1:';
const INTERVAL_MIN = 30;

interface StoredPoint extends PricePoint {
  id: number;
  item_id: number;
}

interface LocalState {
  version: number;
  seq: { product: number; item: number; point: number };
  products: Product[];
  items: Item[];
  points: Record<string, StoredPoint[]>;
  meta: {
    firstBackfillDone?: boolean;
    firstBackfillAttempted?: boolean;
    barHistoryV2Done?: boolean;
    lastAutoRefresh?: number;
  };
}

export interface KVStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem?(key: string): Promise<void>;
}

let storageImpl: KVStorage = AsyncStorage;

export function __setStorageForTest(s: KVStorage) {
  storageImpl = s;
  state = null;
  initPromise = null;
  lastSaveTimer = null;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  saveChain = Promise.resolve();
  headerDirty = false;
  pendingPointIds.clear();
  pendingRemovedPointIds.clear();
}

let state: LocalState | null = null;
let initPromise: Promise<LocalState> | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let lastSaveTimer: ReturnType<typeof setTimeout> | null = null;
let saveChain: Promise<void> = Promise.resolve();
let headerDirty = false;
const pendingPointIds = new Set<string>();
const pendingRemovedPointIds = new Set<string>();
let backfillPromise: Promise<{ ok: boolean; items: any[]; errors: string[] }> | null = null;
let refreshAllPromise: Promise<{ ok_count: number; total: number; results: any[] }> | null = null;
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null;
let onDataChanged: (() => void) | null = null;

export function setLocalDataChangeListener(fn: (() => void) | null) {
  onDataChanged = fn;
}

function notifyChanged() {
  try {
    onDataChanged?.();
  } catch {}
}

const nowSec = () => Math.floor(Date.now() / 1000);
const r2 = (v: number) => Math.round(v * 100) / 100;

/** 北京时间某日 15:00 的 unix 秒（与手机所在时区无关） */
function dayToBj15Ts(dayStr: string): number {
  const [y, m, d] = dayStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d, 7, 0, 0) / 1000);
}

function dayToBjRange(dayStr: string): [number, number] {
  const [y, m, d] = dayStr.split('-').map(Number);
  const start = (Date.UTC(y, m - 1, d, 0, 0, 0) - 8 * 3600 * 1000) / 1000;
  return [start, start + 86400];
}

function localDayStr(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function mustState(): LocalState {
  if (!state) throw new Error('本地数据库尚未初始化');
  return state;
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveNow().catch(() => {});
  }, 200);
}

function markDirty() {
  headerDirty = true;
  scheduleSave();
}

/** 只标记某个价格项的点数据需要落盘，避免每次刷新都重写整个数据库 */
function markPointsDirty(itemId: number) {
  pendingPointIds.add(String(itemId));
  scheduleSave();
}

function queueRemovePoints(itemIds: number[]) {
  for (const id of itemIds) {
    const key = String(id);
    pendingRemovedPointIds.add(key);
    pendingPointIds.delete(key);
  }
}

function pointKey(itemId: string | number) {
  return `${POINT_KEY_PREFIX}${itemId}`;
}

function serializeHeader(s: LocalState): string {
  const { points, ...rest } = s;
  return JSON.stringify(rest);
}

/**
 * 分片持久化：
 * - 主 key（STORAGE_KEY）只存商品/价格项/序号/元数据等小数据；
 * - 每个价格项的历史点单独存到 POINT_KEY_PREFIX + itemId，避免 Android AsyncStorage 单条 ~2MB 限制，
 *   也避免新增一个价格点就全量重写全部历史。
 */
function saveNow(): Promise<void> {
  if (!state) return Promise.resolve();
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!headerDirty && pendingPointIds.size === 0 && pendingRemovedPointIds.size === 0) return saveChain;

  const headerSnapshot = headerDirty ? serializeHeader(state) : null;
  const pointIds = Array.from(pendingPointIds);
  const removedIds = Array.from(pendingRemovedPointIds);
  const pointSnapshots: [string, string][] = pointIds.map((id) => [pointKey(id), JSON.stringify(state!.points[id] || [])]);
  const removedKeys = removedIds.map((id) => pointKey(id));

  headerDirty = false;
  pendingPointIds.clear();
  pendingRemovedPointIds.clear();

  saveChain = saveChain
    .then(async () => {
      // 先写价格点分片、清理已删除分片，最后再提交主数据头：
      // 旧库迁移过程中即使中途被杀，重开仍能基于旧主 key 重新迁移，不会先丢历史点
      for (const [k, v] of pointSnapshots) await storageImpl.setItem(k, v);
      for (const k of removedKeys) {
        if (storageImpl.removeItem) await storageImpl.removeItem(k);
        else await storageImpl.setItem(k, '[]');
      }
      if (headerSnapshot !== null) await storageImpl.setItem(STORAGE_KEY, headerSnapshot);
    })
    .catch(() => {
      // 写入失败时把标记放回队列，下次保存重试
      if (headerSnapshot !== null) headerDirty = true;
      for (const id of pointIds) pendingPointIds.add(id);
      for (const id of removedIds) pendingRemovedPointIds.add(id);
    });
  return saveChain;
}

async function loadPointsForItem(itemId: number): Promise<StoredPoint[]> {
  try {
    const raw = await storageImpl.getItem(pointKey(itemId));
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as StoredPoint[]) : [];
  } catch {
    return [];
  }
}

// ======================== 统计函数（与后端 stats.py 一致） ========================

function computeStats(points: StoredPoint[], targetPrice?: number | null, targetDir = 'below'): Stats {
  if (!points.length) {
    return {
      count: 0,
      current: null,
      high: null,
      low: null,
      avg: null,
      change: null,
      change_pct: null,
      volatility_pct: null,
      low_percentile: null,
      target_hit: false,
    };
  }
  const prices = points.map((p) => p.price);
  const current = prices[prices.length - 1];
  const high = Math.max(...prices);
  const low = Math.min(...prices);
  const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
  const first = prices[0];
  const change = current - first;
  const changePct = first ? (change / first) * 100 : 0;

  const rets: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] > 0) rets.push((prices[i] - prices[i - 1]) / prices[i - 1]);
  }
  let vol = 0;
  if (rets.length >= 2) {
    const m = rets.reduce((a, b) => a + b, 0) / rets.length;
    vol = Math.sqrt(rets.reduce((a, r) => a + (r - m) * (r - m), 0) / (rets.length - 1)) * 100;
  }
  const belowCount = prices.filter((p) => p >= current).length;
  const targetHit = targetPrice ? (targetDir === 'below' ? current <= targetPrice : current >= targetPrice) : false;
  return {
    count: prices.length,
    current: r2(current),
    high: r2(high),
    low: r2(low),
    avg: r2(avg),
    change: r2(change),
    change_pct: r2(changePct),
    volatility_pct: r2(vol),
    low_percentile: r2((belowCount / prices.length) * 100),
    last_ts: points[points.length - 1].ts,
    target_hit: targetHit,
  };
}

function downsample(points: StoredPoint[], maxPoints = 240): StoredPoint[] {
  if (points.length <= maxPoints) return points;
  const bucket = points.length / maxPoints;
  const out: StoredPoint[] = [];
  for (let i = 0; i < maxPoints; i++) {
    const start = Math.floor(i * bucket);
    const end = Math.max(Math.floor((i + 1) * bucket), start + 1);
    const chunk = points.slice(start, end);
    if (!chunk.length) continue;
    const avg = chunk.reduce((a, p) => a + p.price, 0) / chunk.length;
    out.push({ ...chunk[chunk.length - 1], price: r2(avg) });
  }
  return out;
}

function dailyCloseSeries(points: StoredPoint[]) {
  const byDay: Record<string, StoredPoint> = {};
  for (const p of points) byDay[localDayStr(p.ts)] = p;
  return Object.keys(byDay)
    .sort()
    .map((d) => ({ day: d, price: byDay[d].price, ts: byDay[d].ts, source: byDay[d].source }));
}

/** 由原始价格点按自然日聚合出未降采样的日K（单日多点为 开=首/收=末/高=最高/低=最低；单点为 开=前收） */
function buildDailyCandles(points: StoredPoint[]): CandlePoint[] {
  const byDay: Record<string, StoredPoint[]> = {};
  for (const p of points) {
    const key = localDayStr(p.ts);
    if (!byDay[key]) byDay[key] = [];
    byDay[key].push(p);
  }
  const out: CandlePoint[] = [];
  let prevClose: number | null = null;
  for (const day of Object.keys(byDay).sort()) {
    const arr = byDay[day].slice().sort((a, b) => a.ts - b.ts || a.id - b.id);
    const close = arr[arr.length - 1].price;
    const open = arr.length > 1 ? arr[0].price : prevClose ?? close;
    let high = Math.max(open, close);
    let low = Math.min(open, close);
    for (const p of arr) {
      if (p.price > high) high = p.price;
      if (p.price < low) low = p.price;
    }
    out.push({
      ts: arr[arr.length - 1].ts,
      open: r2(open),
      high: r2(high),
      low: r2(low),
      close: r2(close),
    });
    prevClose = close;
  }
  return out;
}

function getPoints(itemId: number, days?: number): StoredPoint[] {
  const s = mustState();
  const all = (s.points[String(itemId)] || []).filter((p) => p.source !== 'demo' && p.source !== 'estimate');
  if (!days || days <= 0) return all.slice();
  const cutoff = nowSec() - days * 86400;
  return all.filter((p) => p.ts >= cutoff);
}

function latestPoint(itemId: number): StoredPoint | null {
  const pts = getPoints(itemId);
  return pts.length ? pts[pts.length - 1] : null;
}

function insertSorted(arr: StoredPoint[], pt: StoredPoint) {
  arr.push(pt);
  arr.sort((a, b) => a.ts - b.ts || a.id - b.id);
}

function addPoint(itemId: number, price: number, ts?: number, source = 'real', note = ''): StoredPoint {
  if (source === 'demo' || source === 'estimate') throw new Error('已禁用演示/估算数据');
  const s = mustState();
  const key = String(itemId);
  if (!s.points[key]) s.points[key] = [];
  const pt: StoredPoint = {
    id: s.seq.point++,
    item_id: itemId,
    price: r2(price),
    ts: ts || nowSec(),
    source,
    note,
  };
  insertSorted(s.points[key], pt);
  markPointsDirty(itemId);
  return pt;
}

function replaceNonManualDailyPoints(itemId: number, daily: [string, number][], noteTpl: string) {
  const s = mustState();
  const key = String(itemId);
  const manual = (s.points[key] || []).filter((p) => p.source === 'manual');
  const rows: StoredPoint[] = daily.map(([d, price]) => ({
    id: s.seq.point++,
    item_id: itemId,
    price: r2(price),
    ts: dayToBj15Ts(d),
    source: 'real',
    note: noteTpl.replace('{date}', d),
  }));
  rows.sort((a, b) => a.ts - b.ts || a.id - b.id);
  const merged = manual.concat(rows).sort((a, b) => a.ts - b.ts || a.id - b.id);
  s.points[key] = merged;
  markPointsDirty(itemId);
}

function upsertDailyRealPoint(itemId: number, dayStr: string, price: number, note: string) {
  const s = mustState();
  const key = String(itemId);
  const [ds, de] = dayToBjRange(dayStr);
  const rest = (s.points[key] || []).filter((p) => p.source === 'manual' || p.ts < ds || p.ts >= de);
  rest.push({
    id: s.seq.point++,
    item_id: itemId,
    price: r2(price),
    ts: dayToBj15Ts(dayStr),
    source: 'real',
    note,
  });
  rest.sort((a, b) => a.ts - b.ts || a.id - b.id);
  s.points[key] = rest;
  markPointsDirty(itemId);
}

// ======================== 数据 CRUD 与商品聚合 ========================

function summarizeItems(items: Item[], rangeDays = 30): OverviewSummary[] {
  return items.map((item) => {
    const pts = getPoints(item.id, Math.max(rangeDays, 35));
    const latest = pts.length ? pts[pts.length - 1] : null;
    const lastTs = latest ? latest.ts : 0;
    const pts7 = pts.filter((p) => p.ts >= lastTs - 7 * 86400);
    const ptsRange = pts.filter((p) => p.ts >= lastTs - rangeDays * 86400);
    const stats30 = computeStats(pts, item.target_price, item.target_direction || 'below');
    const st7 = pts7.length ? computeStats(pts7) : null;
    const stRange = ptsRange.length
      ? computeStats(ptsRange, item.target_price, item.target_direction || 'below')
      : stats30;
    return {
      item,
      latest: latest ? { price: latest.price, ts: latest.ts, source: latest.source, note: latest.note } : null,
      change_7d_pct: st7 ? st7.change_pct : null,
      change_7d: st7 ? st7.change : null,
      stats_range: stRange,
      spark: downsample(ptsRange, 40).map((p) => ({ ts: p.ts, price: p.price })),
    };
  });
}

function defaultRoleFor(kind: string, summaries: OverviewSummary[]): string {
  const pref = kind === 'gold' ? ['base', 'bar'] : kind === 'phone' ? ['new', 'used'] : ['default', 'new'];
  for (const r of pref) {
    if (summaries.some((s) => (s.item.role || 'default') === r)) return r;
  }
  if (summaries.length) return summaries[0].item.role || 'default';
  return kind === 'gold' ? 'base' : kind === 'phone' ? 'new' : 'default';
}

function roleBrief(summaries: OverviewSummary[], role: string) {
  const subs = summaries.filter((s) => (s.item.role || 'default') === role);
  const prices = subs.map((s) => s.latest?.price).filter((p): p is number => p != null);
  return {
    count: subs.length,
    min_price: prices.length ? Math.min(...prices) : null,
    max_price: prices.length ? Math.max(...prices) : null,
    avg_price: prices.length ? r2(prices.reduce((a, b) => a + b, 0) / prices.length) : null,
    unit: subs.length ? subs[0].item.unit : '',
  };
}

function createProductRaw(name: string, kind: ProductKind): Product {
  const s = mustState();
  const p: Product = { id: s.seq.product++, name, kind, created_at: nowSec() };
  s.products.push(p);
  markDirty();
  return p;
}

function createItemRaw(data: Record<string, any>): Item {
  const s = mustState();
  const cat = data.category || 'other';
  let pid = data.product_id != null ? Number(data.product_id) : null;
  if (pid == null) {
    const kind: ProductKind = cat.startsWith('phone') ? 'phone' : cat.startsWith('gold') ? 'gold' : 'general';
    pid = createProductRaw(data.product_name || data.name, kind).id;
  }
  const item: Item = {
    id: s.seq.item++,
    name: String(data.name || '').trim() || '未命名',
    category: cat,
    unit: data.unit || '元',
    source_type: data.source_type || 'manual',
    source_ref: data.source_ref || '',
    params: { ...(data.params || {}) },
    target_price: data.target_price != null && data.target_price !== '' ? Number(data.target_price) : null,
    target_direction: data.target_direction || 'below',
    enabled: data.enabled !== false && data.enabled !== 0,
    product_id: pid,
    role: data.role || 'default',
    created_at: nowSec(),
  };
  s.items.push(item);
  s.points[String(item.id)] = [];
  markDirty();
  return item;
}

function updateItemRaw(id: number, payload: Record<string, any>): Item {
  const s = mustState();
  const idx = s.items.findIndex((i) => i.id === id);
  if (idx < 0) throw new Error('物品不存在');
  const cur = s.items[idx];
  const next: Item = { ...cur };
  for (const k of ['name', 'category', 'unit', 'source_type', 'source_ref', 'target_direction', 'role'] as const) {
    if (payload[k] !== undefined) (next as any)[k] = payload[k];
  }
  if (payload.target_price !== undefined) {
    next.target_price = payload.target_price != null && payload.target_price !== '' ? Number(payload.target_price) : null;
  }
  if (payload.enabled !== undefined) next.enabled = Boolean(payload.enabled);
  if (payload.product_id !== undefined) next.product_id = payload.product_id;
  if (payload.params !== undefined) next.params = { ...cur.params, ...payload.params };
  s.items[idx] = next;
  markDirty();
  return next;
}

async function createItemInternal(data: Record<string, any>): Promise<Item> {
  const initPrice = data.initial_price;
  const item = createItemRaw(data);
  const initSource = data.initial_source === 'real' ? 'real' : 'manual';
  if (initPrice && Number(initPrice) > 0) {
    addPoint(item.id, Number(initPrice), undefined, initSource, data.initial_note || '创建时录入价格');
  }
  if (item.source_type === 'manual') return item;
  // 创建时已经带有价格（自动识别价或用户填写的到手价/券后价）就不再立即抓一遍覆盖它
  if (initPrice && Number(initPrice) > 0) {
    await saveNow();
    return mustState().items.find((i) => i.id === item.id) || item;
  }
  await doRefreshItem(item.id);
  saveNow();
  return mustState().items.find((i) => i.id === item.id) || item;
}

// ======================== 行情抓取与历史回填 ========================

function getItemOrThrow(id: number): Item {
  const it = mustState().items.find((i) => i.id === id);
  if (!it) throw new Error('物品不存在');
  return it;
}

async function doRefreshItem(itemId: number): Promise<any> {
  const item = getItemOrThrow(itemId);
  const st = item.source_type;
  const params = item.params || {};
  try {
    if (st === 'manual' || st === 'gold_model') {
      return {
        item_id: itemId,
        ok: false,
        skipped: true,
        message: '手动维护物品不会自动生成价格点，请点击「录入价格」添加真实记录',
      };
    }
    if (st === 'gold_spot') {
      const ref = item.source_ref || 'au9999';
      const label =
        ref === 'au9999' ? '上海金交所 Au99.99' : ref === 'autd' ? '上海金交所 黄金T+D' : '伦敦现货黄金折算';
      let price: number | null = null;
      let note = '';
      // 优先使用与分时卡片一致的金投网/同花顺实时报价，失败再回退新浪行情
      try {
        const q = await fetchGoldRealtimeQuote(ref);
        if (q && q.price > 0) {
          price = q.price;
          note = `实时行情：${label}（金投网/同花顺，昨收 ${q.prevClose}）`;
        }
      } catch {}
      if (price == null) {
        const spot = await fetchSinaGold();
        if (!(ref in spot)) throw new Error(`不支持的金价品种: ${ref}`);
        price = spot[ref];
        note = `实时行情：${label}（新浪行情）`;
      }
      const now = nowSec();
      const latest = latestPoint(itemId);
      const sameMinute = !!latest && Math.floor(latest.ts / 60) === Math.floor(now / 60);
      const samePriceToday =
        !!latest && latest.source === 'real' && latest.price === r2(price) && localDayStr(latest.ts) === localDayStr(now);
      if (sameMinute || samePriceToday) {
        await saveNow();
        return {
          item_id: itemId,
          ok: true,
          price: r2(price),
          note: label,
          toast: `当前价 ¥${r2(price)} 未变，未重复记录`,
        };
      }
      addPoint(itemId, price, undefined, 'real', note);
      await saveNow();
      return { item_id: itemId, ok: true, price, note: label };
    }
    if (st === 'gold_quote') {
      const section = params.section || item.source_ref;
      if (!section) throw new Error('缺少金条/首饰金挂牌价 section 参数');
      let candidates: [string, number][] = [];
      if (params.jinjia_slug) {
        try {
          candidates = await fetchJinjiaHistory(params.jinjia_slug);
        } catch {}
      }
      if (!candidates.length) candidates = await fetchTgdBars(section, 90);
      const [dayStr, price] = candidates[candidates.length - 1];
      const label = params.source_label || item.name || section;
      const note = `${label} ${dayStr} 公开挂牌价（真实报价）`;
      upsertDailyRealPoint(itemId, dayStr, price, note);
      await saveNow();
      return { item_id: itemId, ok: true, price, note };
    }
    if (st === 'jd') {
      const sku = params.sku || extractSku(item.source_ref || params.url || '');
      const r = await fetchJdPrice(sku);
      const note = `京东实时页面报价 SKU:${sku}`;
      addPoint(itemId, r.price, undefined, 'real', note);
      if (params.auto_title && r.title) updateItemRaw(itemId, { name: r.title.slice(0, 60) });
      await saveNow();
      return { item_id: itemId, ok: true, price: r.price, note };
    }
    if (st === 'taobao') {
      const r = await fetchTaobaoPrice(item);
      const latest = latestPoint(itemId);
      if (r.live) {
        addPoint(itemId, r.price, undefined, 'real', r.note);
        await saveNow();
        return { item_id: itemId, ok: true, price: r.price, note: r.note };
      }
      // 分享链接附带标价属于静态值：只有价格变化或还没有点时落库，避免定时任务刷出伪实时序列
      if (!latest || latest.price !== r.price) {
        addPoint(itemId, r.price, undefined, 'real', r.note);
        await saveNow();
        return {
          item_id: itemId,
          ok: true,
          price: r.price,
          note: r.note,
          toast: `记录价 ¥${r.price}（淘宝分享链接附带标价，非实时接口价）`,
        };
      }
      return {
        item_id: itemId,
        ok: true,
        price: r.price,
        note: r.note,
        toast: `当前记录 ¥${r.price}（分享标价未变；淘宝实时促销价受风控限制，可手动录入校准）`,
      };
    }
    if (st === 'url') {
      const r = await fetchUrlPrice(item);
      addPoint(itemId, r.price, undefined, 'real', r.note);
      await saveNow();
      return { item_id: itemId, ok: true, price: r.price, note: r.note };
    }
    if (st === 'xianyu') {
      const r = await fetchXianyuCustomApi(item);
      addPoint(itemId, r.price, undefined, 'real', r.note);
      await saveNow();
      return { item_id: itemId, ok: true, price: r.price, note: r.note };
    }
    return { item_id: itemId, ok: false, error: `未知数据源 ${st}` };
  } catch (e: any) {
    return { item_id: itemId, ok: false, error: e?.message || String(e) };
  }
}

async function poolMap<T, R>(list: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let cur = 0;
  async function worker() {
    while (cur < list.length) {
      const idx = cur++;
      out[idx] = await fn(list[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, Math.max(1, list.length)) }, () => worker()));
  return out;
}

// 批量/自动刷新仅包含低风控行情源；京东/淘宝严格仅允许详情页手动点击刷新（doRefreshItem）
function batchRefreshableItems(): Item[] {
  return mustState().items.filter(
    (it) =>
      it.enabled &&
      (it.source_type === 'gold_spot' ||
        it.source_type === 'gold_quote' ||
        it.source_type === 'url' ||
        (it.source_type === 'xianyu' && it.params?.xianyu_api_url))
  );
}

async function doRefreshAll() {
  const items = batchRefreshableItems();
  const results = await poolMap(items, 4, (it) => doRefreshItem(it.id));
  mustState().meta.lastAutoRefresh = Date.now();
  markDirty();
  notifyChanged();
  return {
    ok_count: results.filter((r) => r.ok).length,
    total: items.length,
    results,
  };
}

function summaryOf(item: Item) {
  const pts = getPoints(item.id);
  return {
    item_id: item.id,
    name: item.name,
    role: item.role,
    source_type: item.source_type,
    count: pts.length,
    sources: pts.reduce((acc: Record<string, number>, p) => {
      acc[p.source] = (acc[p.source] || 0) + 1;
      return acc;
    }, {}),
    start_date: pts.length ? localDayStr(pts[0].ts) : null,
    end_date: pts.length ? localDayStr(pts[pts.length - 1].ts) : null,
    latest_price: pts.length ? pts[pts.length - 1].price : null,
    low: pts.length ? Math.min(...pts.map((p) => p.price)) : null,
    high: pts.length ? Math.max(...pts.map((p) => p.price)) : null,
  };
}

/** 仅回填 4 家银行投资金条长历史（老版本升级补拉 / 首次回填共用） */
async function backfillBankBarsInternal(s: LocalState, pid: number) {
  const results: any[] = [];
  const errors: string[] = [];
  // 优先金投网/同花顺长历史：建行/工行/中行约 2016 年至今、招行约 2025-06 至今；失败则回退 t-goldream 365 天
  await poolMap(BANK_BAR_PRESETS, 2, async (preset) => {
    try {
      let it = s.items.find((i) => i.product_id === pid && i.role === 'bar' && i.params?.section === preset.section);
      const params = { section: preset.section, brand: preset.short, source_label: preset.name, color: preset.color };
      if (!it) {
        it = createItemRaw({
          name: preset.name,
          category: 'gold_bar',
          unit: '元/克',
          source_type: 'gold_quote',
          source_ref: preset.section,
          params,
          product_id: pid,
          role: 'bar',
        });
      }
      let bars: [string, number][] = [];
      let sourceLabel = 't-goldream 汇总';
      if (preset.cngoldCode) {
        try {
          bars = await fetchCngoldBankBarHistory(preset.cngoldCode);
          sourceLabel = '金投网/同花顺国内实物黄金行情';
        } catch {}
      }
      if (!bars.length) bars = await fetchTgdBars(preset.section, 365);
      replaceNonManualDailyPoints(it.id, bars, `${preset.name} {date} 公开挂牌价（${sourceLabel}）`);
      results.push(summaryOf(getItemOrThrow(it.id)));
      await saveNow();
    } catch (e: any) {
      errors.push(`${preset.name}: ${e?.message || e}`);
    }
  });
  return { results, errors };
}

async function backfillRealGoldInternal() {
  const s = mustState();
  let prod = s.products.find((p) => p.kind === 'gold');
  if (!prod) prod = createProductRaw('黄金', 'gold');
  const pid = prod.id;
  const results: any[] = [];
  const errors: string[] = [];

  // 1. 基础金价 Au99.99 / Au(T+D)（上金所官方日收盘 + 新浪实时点）
  const baseSpecs = [
    { inst: 'Au99.99', ref: 'au9999', name: 'Au99.99（上金所现货实盘）', sinaKey: 'au9999', color: '#D99B00' },
    { inst: 'Au(T+D)', ref: 'autd', name: '黄金 T+D（上金所延期）', sinaKey: 'autd', color: '#C53030' },
  ];
  await poolMap(baseSpecs, 2, async (spec) => {
    try {
      let it = s.items.find((i) => i.product_id === pid && i.source_type === 'gold_spot' && i.source_ref === spec.ref);
      if (!it) {
        it = createItemRaw({
          name: spec.name,
          category: 'gold_spot',
          unit: '元/克',
          source_type: 'gold_spot',
          source_ref: spec.ref,
          params: { color: spec.color },
          product_id: pid,
          role: 'base',
        });
      }
      const closes = await fetchSgeOfficialCloses(spec.inst, '2024-01-01');
      replaceNonManualDailyPoints(it.id, closes, `${spec.inst} 官方日收盘价 {date}（上海黄金交易所每日行情）`);
      try {
        const spot = await fetchSinaGold();
        if (spot[spec.sinaKey] > 0) addPoint(it.id, spot[spec.sinaKey], undefined, 'real', `实时行情：上金所 ${spec.inst}（新浪行情）`);
      } catch {}
      results.push(summaryOf(getItemOrThrow(it.id)));
      await saveNow();
    } catch (e: any) {
      errors.push(`${spec.inst}: ${e?.message || e}`);
    }
  });

  // 2. 银行金条 4 个（长历史回填）
  const bankRes = await backfillBankBarsInternal(s, pid);
  results.push(...bankRes.results);
  errors.push(...bankRes.errors);
  const bankBarFailed = bankRes.errors.length > 0;

  // 3. 首饰金 4 品牌（t-goldream 365 天 + 金价网含今日最新挂牌）
  await poolMap(JEWELRY_BRAND_PRESETS, 2, async (preset) => {
    try {
      let it = s.items.find(
        (i) => i.product_id === pid && i.role === 'jewelry' && (i.params?.brand === preset.brand || i.name.includes(preset.brand))
      );
      const params = {
        brand: preset.brand,
        section: preset.section,
        jinjia_slug: preset.slug,
        source_label: `${preset.brand}首饰金`,
        color: preset.color,
      };
      if (!it) {
        it = createItemRaw({
          name: preset.name,
          category: 'gold_jewelry',
          unit: '元/克',
          source_type: 'gold_quote',
          source_ref: preset.section,
          params,
          product_id: pid,
          role: 'jewelry',
        });
      } else {
        updateItemRaw(it.id, { params });
      }
      const [tgd, jj] = await Promise.allSettled([fetchTgdBars(preset.section, 365), fetchJinjiaHistory(preset.slug)]);
      const merged: Record<string, number> = {};
      if (tgd.status === 'fulfilled') for (const [d, p] of tgd.value) merged[d] = p;
      if (jj.status === 'fulfilled') for (const [d, p] of jj.value) merged[d] = p;
      if (!Object.keys(merged).length) throw new Error('公开挂牌源暂不可用');
      const daily = Object.entries(merged).sort((a, b) => (a[0] < b[0] ? -1 : 1)) as [string, number][];
      replaceNonManualDailyPoints(it.id, daily, `${preset.brand}首饰金 {date} 公开挂牌价（金价网/t-goldream 真实报价，工费另计）`);
      results.push(summaryOf(getItemOrThrow(it.id)));
      await saveNow();
    } catch (e: any) {
      errors.push(`${preset.brand}首饰金: ${e?.message || e}`);
    }
  });

  s.meta.firstBackfillDone = errors.length === 0;
  s.meta.firstBackfillAttempted = true;
  if (!bankBarFailed) s.meta.barHistoryV2Done = true;
  markDirty();
  await saveNow();
  notifyChanged();
  return { ok: errors.length === 0, items: results, errors };
}

function runBackfillSingleFlight() {
  if (backfillPromise) return backfillPromise;
  backfillPromise = backfillRealGoldInternal().finally(() => {
    backfillPromise = null;
  });
  return backfillPromise;
}

let bankBackfillPromise: Promise<{ ok: boolean; items: any[]; errors: string[] }> | null = null;

async function backfillBankBarsOnlyInternal() {
  const s = mustState();
  const prod = s.products.find((p) => p.kind === 'gold');
  if (!prod) return { ok: true, items: [], errors: [] };
  const { results, errors } = await backfillBankBarsInternal(s, prod.id);
  if (!errors.length) s.meta.barHistoryV2Done = true;
  markDirty();
  await saveNow();
  notifyChanged();
  return { ok: errors.length === 0, items: results, errors };
}

/** 老版本升级专用的单飞任务：只补银行金条长历史，不重跑上金所/首饰金 */
function runBankBackfillOnly() {
  if (bankBackfillPromise) return bankBackfillPromise;
  bankBackfillPromise = backfillBankBarsOnlyInternal().finally(() => {
    bankBackfillPromise = null;
  });
  return bankBackfillPromise;
}

// ======================== 初始化与后台自动刷新 ========================

function seedInitialState(): LocalState {
  const now = nowSec();
  const init: LocalState = {
    version: 1,
    seq: { product: 1, item: 1, point: 1 },
    products: [],
    items: [],
    points: {},
    meta: { lastAutoRefresh: 0 },
  };
  state = init;
  const gold = createProductRaw('黄金', 'gold');
  // 先建好黄金 10 个品种入口，首页立即可见，真实历史随后在后台拉取写入
  createItemRaw({
    name: 'Au99.99（上金所现货实盘）',
    category: 'gold_spot',
    unit: '元/克',
    source_type: 'gold_spot',
    source_ref: 'au9999',
    params: { color: '#D99B00' },
    product_id: gold.id,
    role: 'base',
  });
  createItemRaw({
    name: '黄金 T+D（上金所延期）',
    category: 'gold_spot',
    unit: '元/克',
    source_type: 'gold_spot',
    source_ref: 'autd',
    params: { color: '#C53030' },
    product_id: gold.id,
    role: 'base',
  });
  for (const p of BANK_BAR_PRESETS) {
    createItemRaw({
      name: p.name,
      category: 'gold_bar',
      unit: '元/克',
      source_type: 'gold_quote',
      source_ref: p.section,
      params: { section: p.section, brand: p.short, source_label: p.name, color: p.color },
      product_id: gold.id,
      role: 'bar',
    });
  }
  for (const p of JEWELRY_BRAND_PRESETS) {
    createItemRaw({
      name: p.name,
      category: 'gold_jewelry',
      unit: '元/克',
      source_type: 'gold_quote',
      source_ref: p.section,
      params: { brand: p.brand, section: p.section, jinjia_slug: p.slug, source_label: `${p.brand}首饰金`, color: p.color },
      product_id: gold.id,
      role: 'jewelry',
    });
  }
  // 默认手机示例（纯手动记录，无任何演示点）
  const phone = createProductRaw('iPhone 17 Pro 256G', 'phone');
  createItemRaw({
    name: 'iPhone 17 Pro 256G 全新价',
    category: 'phone_new',
    unit: '元/台',
    source_type: 'manual',
    role: 'new',
    params: { color: '#2B6CB0', note: '手动录入电商到手价，也可添加京东SKU自动抓取' },
    product_id: phone.id,
  });
  createItemRaw({
    name: 'iPhone 17 Pro 256G 二手·95新',
    category: 'phone_used',
    unit: '元/台',
    source_type: 'xianyu',
    source_ref: 'iPhone 17 Pro 256G 95新',
    role: 'used',
    params: { condition: '95新', color: '#38A169' },
    product_id: phone.id,
  });
  void now;
  return init;
}

export function initLocalEngine(): Promise<LocalState> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (!state) {
      try {
        const raw = await storageImpl.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.version === 1 && Array.isArray(parsed.items)) {
            if (parsed.points && typeof parsed.points === 'object') {
              // 旧版单 key 全量数据库 → 自动迁移为「主数据 + 每价格项独立点数据」分片存储
              state = parsed as LocalState;
              for (const it of state.items) {
                if (!Array.isArray(state.points[String(it.id)])) state.points[String(it.id)] = [];
                pendingPointIds.add(String(it.id));
              }
              headerDirty = true;
              await saveNow();
            } else {
              // 已迁移的分片格式：按 items 列表加载各自的价格点
              const header = parsed as Omit<LocalState, 'points'>;
              const loaded = await Promise.all(
                header.items.map(async (it) => [String(it.id), await loadPointsForItem(it.id)] as const)
              );
              state = { ...(header as LocalState), points: Object.fromEntries(loaded) };
            }
          }
        }
      } catch {}
      if (!state) {
        seedInitialState();
        await saveNow();
      }
    }
    if (!autoRefreshTimer) {
      autoRefreshTimer = setInterval(() => {
        const last = state?.meta.lastAutoRefresh || 0;
        if (Date.now() - last > INTERVAL_MIN * 60 * 1000) {
          doRefreshAll().catch(() => {});
        }
      }, 60 * 1000);
      // Node 测试环境下允许进程正常退出
      const t: any = autoRefreshTimer;
      if (t && typeof t.unref === 'function') t.unref();
    }
    const last = state!.meta.lastAutoRefresh || 0;
    if (Date.now() - last > INTERVAL_MIN * 60 * 1000 && state!.meta.firstBackfillDone) {
      setTimeout(() => doRefreshAll().catch(() => {}), 1500);
    }
    if (!state!.meta.firstBackfillAttempted) {
      // 首次使用：后台静默拉取真实黄金历史，首页先正常打开
      setTimeout(() => {
        runBackfillSingleFlight().catch(() => {});
      }, 300);
    } else if (!state!.meta.barHistoryV2Done) {
      // 老版本升级：只后台补拉银行金条更长历史日报价，不重跑上金所/首饰金（不阻塞首页）
      setTimeout(() => {
        runBankBackfillOnly().catch(() => {});
      }, 1200);
    }
    return mustState();
  })().catch((e) => {
    initPromise = null;
    throw e;
  });
  return initPromise;
}

// ======================== 与 api.ts 完全同构的本地 API ========================

const CATEGORIES = [
  { key: 'all', label: '全部' },
  { key: 'phone_new', label: '手机·新机' },
  { key: 'phone_used', label: '手机·二手' },
  { key: 'gold_spot', label: '黄金·基础金价' },
  { key: 'gold_bar', label: '黄金·金条' },
  { key: 'gold_jewelry', label: '黄金·首饰金' },
  { key: 'other', label: '其他物品' },
];

export const localApi = {
  overview: async (rangeDays = 30) => {
    await initLocalEngine();
    return {
      server_time: nowSec(),
      interval_min: INTERVAL_MIN,
      summaries: summarizeItems(mustState().items, rangeDays),
    };
  },

  products: async (rangeDays = 30) => {
    await initLocalEngine();
    const s = mustState();
    const out = s.products.map((p) => {
      const summaries = summarizeItems(s.items.filter((i) => i.product_id === p.id), rangeDays);
      const defRole = defaultRoleFor(p.kind, summaries);
      const primaryList = summaries.filter((s2) => (s2.item.role || 'default') === defRole);
      // 展示该角色下当前最低价（多链接比价时首页直接看到最低到手价；黄金默认角色为基础金价）
      const priced = primaryList
        .filter((s2) => s2.latest?.price != null)
        .sort((a, b) => (a.latest!.price as number) - (b.latest!.price as number));
      const primary = priced[0] || primaryList[0] || null;
      const roles: Record<string, any> = {};
      for (const r of ['new', 'used', 'bar', 'jewelry', 'base', 'default']) {
        const b = roleBrief(summaries, r);
        if (b.count) roles[r] = b;
      }
      return {
        product: p,
        default_role: defRole,
        default_item_id: primary ? primary.item.id : null,
        primary,
        roles,
      };
    });
    out.sort((a, b) => {
      const ga = a.product.kind === 'gold' ? 0 : 1;
      const gb = b.product.kind === 'gold' ? 0 : 1;
      return ga !== gb ? ga - gb : a.product.id - b.product.id;
    });
    return { server_time: nowSec(), interval_min: INTERVAL_MIN, products: out };
  },

  productDetail: async (id: number, rangeDays = 30) => {
    await initLocalEngine();
    const s = mustState();
    const p = s.products.find((x) => x.id === id);
    if (!p) throw new Error('商品不存在');
    const summaries = summarizeItems(s.items.filter((i) => i.product_id === id), rangeDays);
    return { product: p, default_role: defaultRoleFor(p.kind, summaries), summaries };
  },

  createProduct: async (body: Record<string, any>) => {
    await initLocalEngine();
    const name = String(body.name || '').trim();
    if (!name) throw new Error('商品名称不能为空');
    const kind: ProductKind = body.kind === 'phone' || body.kind === 'gold' ? body.kind : 'general';
    const s = mustState();
    let product = s.products.find((p) => p.name === name && p.kind === kind);
    if (!product) product = createProductRaw(name, kind);
    const items: Item[] = [];
    for (const itIn of body.items || []) {
      items.push(await createItemInternal({ ...itIn, product_id: product.id }));
    }
    await saveNow();
    return { product, items };
  },

  updateProduct: async (id: number, body: Record<string, any>) => {
    await initLocalEngine();
    const s = mustState();
    const p = s.products.find((x) => x.id === id);
    if (!p) throw new Error('商品不存在');
    if (body.name !== undefined) p.name = String(body.name).trim() || p.name;
    if (body.kind !== undefined) p.kind = body.kind;
    markDirty();
    await saveNow();
    return p;
  },

  deleteProduct: async (id: number) => {
    await initLocalEngine();
    const s = mustState();
    const itemIds = s.items.filter((i) => i.product_id === id).map((i) => i.id);
    queueRemovePoints(itemIds);
    for (const iid of itemIds) delete s.points[String(iid)];
    s.items = s.items.filter((i) => i.product_id !== id);
    s.products = s.products.filter((p) => p.id !== id);
    markDirty();
    await saveNow();
    return { ok: true };
  },

  refreshAll: async () => {
    await initLocalEngine();
    if (refreshAllPromise) return refreshAllPromise;
    refreshAllPromise = doRefreshAll().finally(() => {
      refreshAllPromise = null;
    });
    return refreshAllPromise;
  },

  history: async (id: number, days = 0) => {
    await initLocalEngine();
    const item = getItemOrThrow(id);
    const allPts = getPoints(id);
    const pts = getPoints(id, days > 0 ? days : undefined);
    const series = downsample(pts, 240).map((p) => ({
      id: p.id,
      price: p.price,
      ts: p.ts,
      source: p.source,
      note: p.note,
    }));
    const st = computeStats(pts, item.target_price, item.target_direction || 'below');
    const recent = pts
      .slice()
      .sort((a, b) => b.ts - a.ts || b.id - a.id)
      .slice(0, 60)
      .map((p) => ({ id: p.id, price: p.price, ts: p.ts, source: p.source, note: p.note }));
    let premium_ratio: number | null = null;
    const latest = pts.length ? pts[pts.length - 1] : null;
    if (item.category === 'gold_bar' || item.category === 'gold_jewelry') {
      const au = mustState().items.find((i) => i.source_type === 'gold_spot' && i.source_ref === 'au9999');
      const spot = au ? latestPoint(au.id) : null;
      if (spot && latest) premium_ratio = r2((latest.price / spot.price - 1) * 100);
    }
    return {
      item,
      stats: st,
      premium_ratio,
      series,
      recent,
      candles: buildDailyCandles(pts),
      coverage: {
        first_ts: allPts.length ? allPts[0].ts : 0,
        last_ts: allPts.length ? allPts[allPts.length - 1].ts : 0,
        count: allPts.length,
      },
    };
  },

  createItem: async (body: Record<string, any>) => {
    await initLocalEngine();
    return createItemInternal(body);
  },

  updateItem: async (id: number, body: Record<string, any>) => {
    await initLocalEngine();
    getItemOrThrow(id);
    return updateItemRaw(id, body);
  },

  deleteItem: async (id: number) => {
    await initLocalEngine();
    const s = mustState();
    queueRemovePoints([id]);
    s.items = s.items.filter((i) => i.id !== id);
    delete s.points[String(id)];
    // 删除最后一个价格项时保留商品本体（用户可在比价列表继续添加链接，避免误删整个商品）
    markDirty();
    await saveNow();
    return { ok: true };
  },

  refreshOne: async (id: number) => {
    await initLocalEngine();
    return doRefreshItem(id);
  },

  addPrice: async (id: number, body: { price: number; ts?: number; note?: string }) => {
    await initLocalEngine();
    getItemOrThrow(id);
    const price = Number(body.price);
    if (!Number.isFinite(price) || price <= 0) throw new Error('价格必须大于 0');
    const pt = addPoint(id, price, body.ts, 'manual', body.note || '手动录入');
    await saveNow();
    return { id: pt.id, price: pt.price, ts: pt.ts, source: pt.source, note: pt.note };
  },

  batchPrices: async (id: number, text: string) => {
    await initLocalEngine();
    getItemOrThrow(id);
    let count = 0;
    const errors: string[] = [];
    for (const rawLine of text.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
      try {
        let price = 0;
        let ts = nowSec();
        let note = '批量导入';
        if (parts.length === 1) {
          price = Number(parts[0]);
        } else if (/^20\d{2}-\d{2}-\d{2}$/.test(parts[0])) {
          const [y, m, d] = parts[0].split('-').map(Number);
          ts = Math.floor(new Date(y, m - 1, d, 0, 0, 0).getTime() / 1000);
          price = Number(parts[1]);
          note = parts.slice(2).join(' ') || '批量导入';
        } else {
          price = Number(parts[0]);
          ts = nowSec() + count;
          note = parts.slice(1).join(' ') || '批量导入';
        }
        if (!Number.isFinite(price) || price <= 0) throw new Error('价格需大于0');
        addPoint(id, price, ts, 'manual', note);
        count++;
      } catch (e: any) {
        errors.push(`${line}: ${e?.message || e}`);
      }
    }
    await saveNow();
    return { count, errors };
  },

  backfillRealGold: async () => {
    await initLocalEngine();
    return runBackfillSingleFlight();
  },

  compare: async (ids: number[], days: number) => {
    await initLocalEngine();
    const out = ids
      .slice(0, 10)
      .map((id) => mustState().items.find((i) => i.id === id))
      .filter((it): it is Item => Boolean(it))
      .map((item) => {
        const pts = getPoints(item.id, days > 0 ? days : undefined);
        return {
          item,
          stats: computeStats(pts, item.target_price, item.target_direction || 'below'),
          daily: dailyCloseSeries(pts),
        };
      });
    return { days, series: out };
  },

  resolveJd: async (input: string) => {
    const target = await resolveJdTarget(input || '');
    const r = await fetchJdPrice(target.sku);
    return {
      ok: true,
      platform: 'jd',
      sku: target.sku,
      sourceRef: target.sku,
      price: r.price,
      title: target.hintTitle || r.title,
      pageTitle: r.title,
      note: '京东移动页实时报价',
    };
  },

  resolveTaobao: async (input: string) => {
    const r = await resolveTaobaoTarget(input || '');
    return {
      ok: true,
      platform: 'taobao',
      itemId: r.itemId,
      sku: r.itemId,
      sourceRef: r.canonicalUrl,
      price: r.price,
      priceKind: r.priceKind,
      title: r.title,
      shareUrl: r.shareUrl,
      sharePrice: r.priceKind === 'share' && r.price != null ? r.price : undefined,
      note: r.note,
    };
  },

  presets: async () => ({
    categories: CATEGORIES,
    gold_brands: {},
    source_types: [
      { key: 'gold_spot', label: '黄金基础金价（实时行情）' },
      { key: 'gold_quote', label: '金条/首饰金（真实挂牌价自动采集）' },
      { key: 'jd', label: '京东商品（短链/分享文案/SKU自动抓取）' },
      { key: 'taobao', label: '淘宝/天猫商品（分享短链识别+手动校准）' },
      { key: 'xianyu', label: '闲鱼二手（手动录入）' },
      { key: 'url', label: '任意网页（URL+价格正则抓取）' },
      { key: 'manual', label: '纯手动记录（门店牌价/线下成交价）' },
    ],
  }),

  goldIntraday: async (id: number) => {
    await initLocalEngine();
    const item = getItemOrThrow(id);
    if (item.source_type !== 'gold_spot') throw new Error('仅基础金价品种支持当日分时行情');
    return fetchGoldIntraday(item.source_ref || 'au9999');
  },

  goldCandles: async (id: number) => {
    await initLocalEngine();
    const item = getItemOrThrow(id);
    if (item.source_type !== 'gold_spot') throw new Error('仅基础金价品种支持真实日K线');
    return { candles: await fetchGoldDailyCandles(item.source_ref || 'au9999') };
  },

  storageStats: async () => {
    await initLocalEngine();
    const s = mustState();
    let totalPoints = 0;
    const items = s.items.map((it) => {
      const pts = s.points[String(it.id)] || [];
      totalPoints += pts.length;
      const bytes = JSON.stringify(pts).length;
      return { id: it.id, name: it.name, count: pts.length, bytes };
    });
    const headerBytes = serializeHeader(s).length;
    return {
      total_points: totalPoints,
      total_bytes: headerBytes + items.reduce((sum, x) => sum + x.bytes, 0),
      header_bytes: headerBytes,
      items,
    };
  },
};

export type LocalApiType = typeof localApi;
