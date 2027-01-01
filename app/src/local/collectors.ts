/**
 * 手机端本地行情采集器：全部由手机直接发起 HTTPS 请求，不依赖任何电脑后端。
 * 支持：上海黄金交易所官方日收盘、t-goldream 挂牌序列、金价网首饰金挂牌价、
 *      新浪贵金属实时行情、京东移动页报价、通用 URL 正则、自建闲鱼均价接口。
 * 原则：只返回真实公开报价或手动记录，绝不生成演示/模型估算数据。
 */

import type { CandlePoint, GoldIntradayPoint, GoldIntradayResponse, GoldQuote } from '../types';

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

let customFetchImpl: FetchImpl | null = null;

/** 测试或特殊环境可注入自定义 fetch（默认使用手机原生 fetch，无浏览器 CORS 限制） */
export function setFetchImpl(fn: FetchImpl | null) {
  customFetchImpl = fn;
}

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export async function httpGetText(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 25000
): Promise<string> {
  const impl = customFetchImpl || (fetch as unknown as FetchImpl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await impl(url, { headers, redirect: 'follow', signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('网络请求超时，请检查手机网络后重试');
    throw new Error(e?.message || '网络请求失败');
  } finally {
    clearTimeout(timer);
  }
}

export function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/** 从 HTML 表格中提取 <tr> -> cells[] */
function extractTableRows(html: string): string[][] {
  const rows: string[][] = [];
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
  let tr: RegExpExecArray | null;
  while ((tr = trRe.exec(html)) !== null) {
    const cells: string[] = [];
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/g;
    let td: RegExpExecArray | null;
    while ((td = tdRe.exec(tr[1])) !== null) {
      cells.push(stripTags(td[1]));
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function bjTodayYmd(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function tsToBjDay(tsSeconds: number): string {
  const s = tsSeconds > 1e11 ? Math.floor(tsSeconds / 1000) : tsSeconds;
  return new Date(s * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// ======================== 1. t-goldream 挂牌序列 ========================

export async function fetchTgdBars(section: string, rng = 365): Promise<[string, number][]> {
  const url = `https://t-goldream.com/gold-price?section=${encodeURIComponent(section)}&range=${rng}`;
  const t = await httpGetText(url, { 'User-Agent': DESKTOP_UA }, 25000);

  const byDay: Record<string, number> = {};
  const m = /window\.__PS_KLINES__\s*=\s*(\{[\s\S]*?\});/.exec(t);
  if (m) {
    try {
      const data = JSON.parse(m[1]);
      const bars = Array.isArray(data?.bars) ? data.bars : [];
      for (const b of bars) {
        if (!Array.isArray(b) || b.length < 5) continue;
        const ts = Number(b[0]);
        const close = Number(b[4]);
        if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 100) continue;
        byDay[tsToBjDay(ts)] = Math.round(close * 100) / 100;
      }
    } catch {}
  }

  for (const cells of extractTableRows(t)) {
    if (cells.length >= 2 && /^20\d{2}-\d{2}-\d{2}$/.test(cells[0])) {
      const price = Number(cells[1].replace(/,/g, ''));
      if (Number.isFinite(price) && price > 100) byDay[cells[0]] = Math.round(price * 100) / 100;
    }
  }

  const out = Object.entries(byDay).sort((a, b) => (a[0] < b[0] ? -1 : 1)) as [string, number][];
  if (!out.length) throw new Error(`金条/首饰金页面未解析到历史挂牌序列：${section}`);
  return out;
}

// ======================== 2. 金价网首饰金历史 ========================

export async function fetchJinjiaHistory(slug: string): Promise<[string, number][]> {
  const url = `https://www.jinjia.com.cn/${slug}/history.html`;
  let text = '';
  let lastErr: any = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      text = await httpGetText(url, { 'User-Agent': DESKTOP_UA }, 20000);
      lastErr = null;
      break;
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await sleep(1000 * (attempt + 1));
    }
  }
  if (lastErr) throw lastErr;

  const byDay: Record<string, number> = {};
  const dl = /<ul[^>]*id="dlist"[^>]*>([\s\S]*?)<\/ul>/.exec(text);
  const block = dl ? dl[1] : text;
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/g;
  let li: RegExpExecArray | null;
  while ((li = liRe.exec(block)) !== null) {
    const mp = /class="new"[^>]*>[\s\S]*?<span[^>]*class="npx"[^>]*>\s*([\d.]+)\s*<\/span>/.exec(li[1]);
    const mt = /class="time"[^>]*>\s*(20\d{2}-\d{2}-\d{2})\s*<\/div>/.exec(li[1]);
    if (mp && mt) {
      const price = Number(mp[1]);
      if (Number.isFinite(price) && price > 100) byDay[mt[1]] = Math.round(price * 100) / 100;
    }
  }
  const out = Object.entries(byDay).sort((a, b) => (a[0] < b[0] ? -1 : 1)) as [string, number][];
  if (!out.length) throw new Error(`金价网品牌历史页未解析到报价：${slug}`);
  return out;
}

// ======================== 3. 上海黄金交易所官方日行情 ========================

function monthWindows(startYmd: string, endYmd: string): [string, string][] {
  const [sy, sm] = startYmd.split('-').map(Number);
  const [ey, em] = endYmd.split('-').map(Number);
  const out: [string, string][] = [];
  let y = sy;
  let m = sm;
  while (y < ey || (y === ey && m <= em)) {
    const firstYmd = `${y}-${String(m).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const lastYmd = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    const s = firstYmd > startYmd ? firstYmd : startYmd;
    const e = lastYmd < endYmd ? lastYmd : endYmd;
    out.push([s, e]);
    if (m === 12) {
      y += 1;
      m = 1;
    } else {
      m += 1;
    }
  }
  return out;
}

async function sgePage(
  instId: string,
  s: string,
  e: string,
  page: number
): Promise<{ rows: [string, number][]; pages: number[] }> {
  // 与 Python quote(safe='') 一致：必须编码 (、)、+
  const instQ = encodeURIComponent(instId).replace(/\(/g, '%28').replace(/\)/g, '%29');
  const url = `https://www.sge.com.cn/sjzx/quotation_daily_new?start_date=${s}&end_date=${e}&inst_ids=${instQ}&p=${page}`;
  const t = await httpGetText(
    url,
    { 'User-Agent': DESKTOP_UA, Referer: 'https://www.sge.com.cn/sjzx/quotation_daily_new' },
    25000
  );
  const rows: [string, number][] = [];
  for (const cells of extractTableRows(t)) {
    if (cells.length >= 7 && /^20\d{2}-\d{2}-\d{2}$/.test(cells[1]) && cells[2] === instId) {
      const close = Number(cells[6].replace(/,/g, ''));
      if (Number.isFinite(close) && close > 100) rows.push([cells[1], Math.round(close * 100) / 100]);
    }
  }
  const pages: number[] = [];
  const pRe = /gotoPage\('[^']*p=','(\d+)'\)/g;
  let pm: RegExpExecArray | null;
  while ((pm = pRe.exec(t)) !== null) pages.push(Number(pm[1]));
  return { rows, pages };
}

export async function fetchSgeOfficialCloses(instId: string, startYmd = '2024-01-01'): Promise<[string, number][]> {
  const windows = monthWindows(startYmd, bjTodayYmd());
  const byDay: Record<string, number> = {};
  let cursor = 0;

  async function worker() {
    while (cursor < windows.length) {
      const idx = cursor++;
      const [s, e] = windows[idx];
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        try {
          const r1 = await sgePage(instId, s, e, 1);
          let all = r1.rows;
          const extra = Array.from(new Set(r1.pages)).filter((p) => p > 1).sort((a, b) => a - b);
          for (const p of extra) {
            const r2 = await sgePage(instId, s, e, p);
            all = all.concat(r2.rows);
          }
          for (const [d, price] of all) byDay[d] = price;
          ok = true;
        } catch {
          if (attempt < 2) await sleep(800 * (attempt + 1));
        }
      }
    }
  }

  const workers = Array.from({ length: 5 }, () => worker());
  await Promise.all(workers);

  const out = Object.entries(byDay).sort((a, b) => (a[0] < b[0] ? -1 : 1)) as [string, number][];
  if (!out.length) throw new Error(`上金所官网未返回 ${instId} 历史每日行情（请检查手机网络后重试）`);
  return out;
}

// ======================== 4. 新浪贵金属实时行情 ========================

export async function fetchSinaGold(): Promise<Record<string, number>> {
  const url = 'https://hq.sinajs.cn/list=gds_AU9999,gds_AUTD,hf_XAU,fx_susdcny';
  const text = await httpGetText(
    url,
    { Referer: 'https://finance.sina.com.cn', 'User-Agent': 'Mozilla/5.0' },
    12000
  );

  const parseCode = (code: string): string[] => {
    const m = new RegExp(`hq_str_${code}="([^"]*)"`).exec(text);
    return m && m[1] ? m[1].split(',') : [];
  };
  const num = (s: string | undefined) => (s !== undefined ? Number(s) : NaN);

  const au9999 = parseCode('gds_AU9999');
  const autd = parseCode('gds_AUTD');
  const xau = parseCode('hf_XAU');
  const fx = parseCode('fx_susdcny');
  const out: Record<string, number> = {};
  if (num(au9999[0]) > 0) out.au9999 = num(au9999[0]);
  if (num(autd[0]) > 0) out.autd = num(autd[0]);
  if (num(xau[0]) > 0) out.xau_usd = num(xau[0]);
  for (const idx of [8, 1]) {
    const v = num(fx[idx]);
    if (Number.isFinite(v) && v > 5 && v < 10) {
      out.usdcny = v;
      break;
    }
  }
  if (out.xau_usd && out.usdcny) {
    out.xau_cny = Math.round(((out.xau_usd * out.usdcny) / 31.1034768) * 100) / 100;
  }
  if (!Object.keys(out).length) throw new Error('新浪贵金属行情返回为空');
  return out;
}

// ======================== 4b. 上海黄金交易所现货（Au99.99 / Au(T+D)）分时与日K ========================

export const GOLD_SPOT_QUOTE_CODES: Record<string, string> = {
  au9999: 'JO_71',
  autd: 'JO_9753',
};

const GOLD_QUOTE_HEADERS = {
  'User-Agent': MOBILE_UA,
  Referer: 'https://m.cngold.org/quote/gjs/jjs_hj9999.html',
};

function extractJsonPayload(text: string): any {
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first < 0 || last <= first) throw new Error('行情接口返回格式异常');
  return JSON.parse(text.slice(first, last + 1));
}

/** 带指数退避重试的文本请求（行情接口偶发限流/超时） */
async function httpGetTextWithRetry(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 15000,
  attempts = 3
): Promise<string> {
  let lastErr: any = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await httpGetText(url, headers, timeoutMs);
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) await sleep(350 * Math.pow(2, i));
    }
  }
  throw lastErr || new Error('网络请求失败');
}

function parseGoldQuoteJson(quoteText: string, code: string): GoldQuote | null {
  try {
    const qj = extractJsonPayload(quoteText);
    const q = qj?.[code];
    if (!q) return null;
    const price = Number(q.q6 ?? q.q63);
    const prevClose = Number(q.q2 ?? q.q64);
    const open = Number(q.q1);
    const high = Number(q.q3);
    const low = Number(q.q4);
    if (!(price > 0) || !(prevClose > 0)) return null;
    const change = price - prevClose;
    return {
      price: Math.round(price * 100) / 100,
      open: open > 0 ? Math.round(open * 100) / 100 : Math.round(price * 100) / 100,
      high: high > 0 ? Math.round(high * 100) / 100 : Math.round(price * 100) / 100,
      low: low > 0 ? Math.round(low * 100) / 100 : Math.round(price * 100) / 100,
      prevClose: Math.round(prevClose * 100) / 100,
      change: Math.round(change * 100) / 100,
      changePct: Math.round((change / prevClose) * 100 * 100) / 100,
      volume: Number(q.q60) > 0 ? Number(q.q60) : 0,
      time: Number(q.time) > 0 ? Number(q.time) : Date.now(),
    };
  } catch {
    return null;
  }
}

/** 单个实时报价（轻量，仅一次请求），用于 30 分钟自动刷新落库 */
export async function fetchGoldRealtimeQuote(ref: string): Promise<GoldQuote | null> {
  const code = GOLD_SPOT_QUOTE_CODES[ref];
  if (!code) return null;
  const text = await httpGetTextWithRetry(
    `https://api.jijinhao.com/quoteCenter/realTime.htm?codes=${code}`,
    GOLD_QUOTE_HEADERS,
    12000,
    3
  );
  return parseGoldQuoteJson(text, code);
}

/** 上海黄金交易所现货交易时段判断（北京时间，含夜盘；用于动态调整分时刷新频率） */
export function isGoldMarketOpen(ts: number = Date.now()): boolean {
  const bj = new Date(ts + 8 * 3600 * 1000);
  const day = bj.getUTCDay(); // 0=周日 ... 6=周六
  const mins = bj.getUTCHours() * 60 + bj.getUTCMinutes();
  // 日盘：周一至周五 09:00-11:30、13:30-15:30
  const daySession =
    day >= 1 && day <= 5 && ((mins >= 9 * 60 && mins <= 11 * 60 + 30) || (mins >= 13 * 60 + 30 && mins <= 15 * 60 + 30));
  // 夜盘：周一至周五 20:00-24:00，以及周二至周六 00:00-02:30
  const nightEvening = day >= 1 && day <= 5 && mins >= 20 * 60;
  const nightEarly = day >= 2 && day <= 6 && mins <= 2 * 60 + 30;
  return daySession || nightEvening || nightEarly;
}

/**
 * 当日分时实时行情（金投网/同花顺公开接口，含夜盘）：
 * - todayMin.htm 返回当日整个交易时段每分钟价格/均价/成交量（未发生时段为 -1，已过滤）
 * - quoteCenter/realTime.htm 返回最新价、开/高/低/昨收、涨跌额/幅
 */
export async function fetchGoldIntraday(ref: string): Promise<GoldIntradayResponse> {
  const code = GOLD_SPOT_QUOTE_CODES[ref];
  if (!code) throw new Error(`暂不支持该金价品种的分时行情：${ref}`);
  const [minText, quoteText] = await Promise.all([
    httpGetTextWithRetry(
      `https://api.jijinhao.com/sQuoteCenter/todayMin.htm?code=${code}`,
      GOLD_QUOTE_HEADERS,
      15000,
      3
    ),
    httpGetTextWithRetry(
      `https://api.jijinhao.com/quoteCenter/realTime.htm?codes=${code}`,
      GOLD_QUOTE_HEADERS,
      12000,
      2
    ).catch(() => ''),
  ]);

  const minJson = extractJsonPayload(minText);
  const rawPts = Array.isArray(minJson?.data) ? minJson.data : [];
  const parsedPts: GoldIntradayPoint[] = [];
  for (const row of rawPts) {
    const price = Number(row?.price);
    const avg = Number(row?.avg_price);
    const tsMs = Number(row?.date);
    if (!(price > 0) || !Number.isFinite(tsMs) || tsMs <= 0) continue;
    parsedPts.push({
      ts: Math.floor(tsMs / 1000),
      time: String(row?.time || ''),
      price: Math.round(price * 100) / 100,
      avg: avg > 0 ? Math.round(avg * 100) / 100 : Math.round(price * 100) / 100,
      volume: Number(row?.volume) > 0 ? Number(row.volume) : 0,
    });
  }
  // 休市/节假日时行情源会用昨收价填满整个交易时段模板且成交量全为 0，此类伪分时不展示
  const hasTradedVolume = parsedPts.some((p) => p.volume > 0);
  const points: GoldIntradayPoint[] = hasTradedVolume ? parsedPts : [];

  let quote: GoldIntradayResponse['quote'] = null;
  try {
    quote = parseGoldQuoteJson(quoteText, code);
  } catch {}

  if (!points.length && !quote) {
    throw new Error('当日分时行情暂未开盘或无数据');
  }

  // 用最新实时价补一个点，让分时曲线末端与最新报价一致
  if (quote && quote.time && points.length) {
    const last = points[points.length - 1];
    if (quote.time / 1000 > last.ts + 5) {
      const d = new Date(quote.time + 8 * 3600 * 1000);
      const hh = String(d.getUTCHours()).padStart(2, '0');
      const mm = String(d.getUTCMinutes()).padStart(2, '0');
      points.push({
        ts: Math.floor(quote.time / 1000),
        time: `${hh}:${mm}`,
        price: quote.price,
        avg: last.avg,
        volume: last.volume,
      });
    } else if (quote.price > 0) {
      points[points.length - 1] = { ...last, price: quote.price };
    }
  }

  return { ref, code, points, quote };
}

const goldCandleCache = new Map<string, { at: number; data: CandlePoint[] }>();

/** 现货黄金日K（真实开/高/低/收），Au99.99 可回溯至 2006 年；页面会话内缓存 10 分钟 */
export async function fetchGoldDailyCandles(ref: string): Promise<CandlePoint[]> {
  const code = GOLD_SPOT_QUOTE_CODES[ref];
  if (!code) throw new Error(`暂不支持该金价品种的日K：${ref}`);
  const cached = goldCandleCache.get(code);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.data;
  const text = await httpGetTextWithRetry(
    `https://api.jijinhao.com/sQuoteCenter/kDataList.htm?code=${code}&pageSize=100`,
    GOLD_QUOTE_HEADERS,
    25000,
    2
  );
  const j = extractJsonPayload(text);
  // data 可能分为多个周期分片，首片即完整日K序列（约 5000 个交易日）；其余分片为聚合/重叠数据，忽略
  const chunks = Array.isArray(j?.data) ? j.data : [];
  const flat: any[] = Array.isArray(chunks[0]) ? chunks[0] : chunks;
  const byTs = new Map<number, CandlePoint>();
  const now = Math.floor(Date.now() / 1000);
  for (const r of flat) {
    const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(String(r?.day || ''));
    const open = Number(r?.open);
    const high = Number(r?.high);
    const low = Number(r?.low);
    const close = Number(r?.close);
    if (!m || !(open > 0) || !(high > 0) || !(low > 0) || !(close > 0)) continue;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    let ts = Math.floor(Date.UTC(y, mo - 1, d, 7, 0, 0) / 1000); // 北京时间 15:00
    if (ts > now) ts = now; // 当日尚未收盘的夜盘/盘中 K 线固定在当前时间
    byTs.set(ts, {
      ts,
      open: Math.round(open * 100) / 100,
      high: Math.round(high * 100) / 100,
      low: Math.round(low * 100) / 100,
      close: Math.round(close * 100) / 100,
    });
  }
  const out = Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
  if (!out.length) throw new Error('未获取到黄金日K数据');
  goldCandleCache.set(code, { at: Date.now(), data: out });
  return out;
}

// ======================== 5. 分享文案清洗 / 京东 / 淘宝 ========================

export interface FetchDetail {
  finalUrl: string;
  text: string;
  status: number;
}

async function httpGetDetailed(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 20000
): Promise<FetchDetail> {
  const impl = customFetchImpl || (fetch as unknown as FetchImpl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await impl(url, { headers, redirect: 'follow', signal: controller.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { finalUrl: (res as any).url || url, text, status: res.status };
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('网络请求超时，请检查手机网络后重试');
    throw new Error(e?.message || '网络请求失败');
  } finally {
    clearTimeout(timer);
  }
}

/** 清洗整段平台分享文案：去掉 <br/>、HTML 标签、多余空白 */
export function cleanShareText(input: string): string {
  return decodeHtmlEntities((input || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** 提取文本中的 http(s) URL，去掉末尾夹杂的标点/括号 */
function extractUrls(cleaned: string): string[] {
  const matches = cleaned.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g) || [];
  return matches.map((u) => u.replace(/[.,;:!?)\]}'"’”】]+$/, '')).filter(Boolean);
}

/** 提取分享文案「...」内的商品标题提示 */
function extractBracketHint(cleaned: string): string {
  const m = /「([^」]{2,90})」/.exec(cleaned);
  return m ? m[1].trim() : '';
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function paramFromUrl(u: string, key: string): string {
  const m = new RegExp(`[?&]${key}=([^&#\\s]+)`).exec(u || '');
  return m ? safeDecode(m[1]) : '';
}

function extractItemIdFromText(s: string): string {
  const m = /[?&](?:id|itemId|item_id)=(\d{6,20})/.exec(s || '');
  if (m) return m[1];
  const m2 = /"(?:itemId|item_id|itemid)"\s*:\s*"?(\d{6,20})"?/.exec(s || '');
  return m2 ? m2[1] : '';
}

export type ShopPlatformKey =
  | 'jd'
  | 'taobao'
  | 'pdd'
  | 'douyin'
  | 'suning'
  | 'vip'
  | 'dewu'
  | '1688'
  | 'other';

export interface ShopPlatformInfo {
  key: ShopPlatformKey;
  label: string;
  color: string;
  /** 是否支持免登录自动抓取现价（京东/淘宝走手动点击刷新） */
  autoFetch: boolean;
}

export const SHOP_PLATFORMS: Record<ShopPlatformKey, ShopPlatformInfo> = {
  jd: { key: 'jd', label: '京东', color: '#E1251B', autoFetch: true },
  taobao: { key: 'taobao', label: '淘宝/天猫', color: '#FF5000', autoFetch: true },
  pdd: { key: 'pdd', label: '拼多多', color: '#D92E2E', autoFetch: false },
  douyin: { key: 'douyin', label: '抖音', color: '#1F1F2E', autoFetch: false },
  suning: { key: 'suning', label: '苏宁', color: '#F5A400', autoFetch: false },
  vip: { key: 'vip', label: '唯品会', color: '#D91F4C', autoFetch: false },
  dewu: { key: 'dewu', label: '得物', color: '#00A79D', autoFetch: false },
  '1688': { key: '1688', label: '1688', color: '#FF6A00', autoFetch: false },
  other: { key: 'other', label: '其他平台', color: '#64748B', autoFetch: false },
};

/** 识别任意电商平台链接/分享文案所属平台（用于同一商品的多链接比价） */
export function detectShopPlatform(input: string): ShopPlatformInfo {
  const t = cleanShareText(input || '');
  const urls = extractUrls(t).join(' ');
  const all = `${urls} ${t.slice(0, 120)}`;
  if (/jd\.com|3\.cn|jd\.cn|jd\.hk/i.test(all) || /【京东】/.test(t)) return SHOP_PLATFORMS.jd;
  if (/taobao\.com|tmall\.com|tb\.cn/i.test(all) || /【淘宝】|【天猫】/.test(t)) return SHOP_PLATFORMS.taobao;
  if (/yangkeduo\.com|pinduoduo\.com|pddpic\.com|拼多多/i.test(all)) return SHOP_PLATFORMS.pdd;
  if (/jinritemai\.com|douyin\.com|iesdouyin\.com|抖音/i.test(all)) return SHOP_PLATFORMS.douyin;
  if (/suning\.com|苏宁/i.test(all)) return SHOP_PLATFORMS.suning;
  if (/vip\.com|唯品会/i.test(all)) return SHOP_PLATFORMS.vip;
  if (/dewu\.com|得物/i.test(all)) return SHOP_PLATFORMS.dewu;
  if (/1688\.com/i.test(all)) return SHOP_PLATFORMS['1688'];
  return SHOP_PLATFORMS.other;
}

/** 从分享文案中提取第一个 http(s) 链接（用于保存与打开原链接） */
export function extractFirstUrl(input: string): string {
  return extractUrls(cleanShareText(input || ''))[0] || '';
}

/** 纯文本判断分享文案属于京东还是淘宝/天猫 */
export function detectEcommercePlatform(input: string): 'taobao' | 'jd' | null {
  const t = cleanShareText(input);
  const joined = extractUrls(t).join(' ') + ' ' + t.slice(0, 50);
  if (/taobao\.com|tmall\.com|tb\.cn/i.test(joined) || /【淘宝】|【天猫】/.test(t)) return 'taobao';
  if (/jd\.com|3\.cn|jd\.cn|jd\.hk/i.test(joined) || /【京东】/.test(t)) return 'jd';
  return null;
}

export function extractSku(text: string): string {
  const t = cleanShareText(text);
  if (/^\d{6,20}$/.test(t)) return t;
  for (const pat of [
    /item(?:\.m)?\.jd\.com\/(?:product\/)?(\d{6,20})/,
    /item\.m\.jd\.com\/ware\/view\.action[^#\s]*?[?&]wareId=(\d{6,20})/,
    /item\.jd\.hk\/(\d{6,20})/,
    /[?&](?:sku|wareId|skuId|ware_id)=(\d{6,20})(?:\D|$)/,
    /skuIds?=J?_(\d{6,20})/,
  ]) {
    const m = pat.exec(t);
    if (m) return m[1];
  }
  throw new Error('未能直接识别京东 SKU，短链需联网解析');
}

function findSkuInHtml(html: string): string | null {
  for (const p of [
    /item\.jd\.com\/(\d{6,20})\.html/,
    /item\.m\.jd\.com\/product\/(\d{6,20})\.html/,
    /[?&](?:sku|wareId|skuId)=(\d{6,20})/,
    /"(?:skuId|wareId|sku)"\s*:\s*"?(\d{6,20})"?/,
    /(?:skuId|wareId)\s*=\s*["']?(\d{6,20})/,
  ]) {
    const m = p.exec(html);
    if (m) return m[1];
  }
  return null;
}

/** 支持纯 SKU、商品链接、京东短链（3.cn 等）以及整段京东分享文案 */
export async function resolveJdTarget(
  input: string
): Promise<{ sku: string; hintTitle: string; canonicalUrl: string }> {
  const cleaned = cleanShareText(input);
  const hintTitle = extractBracketHint(cleaned);
  try {
    const sku = extractSku(input);
    return { sku, hintTitle, canonicalUrl: `https://item.jd.com/${sku}.html` };
  } catch {
    // 短链走联网解析
  }

  const urls = extractUrls(cleaned).filter((u) => /jd\.com|3\.cn|jd\.cn|jd\.hk/i.test(u));
  if (!urls.length) throw new Error('未识别到京东链接，请粘贴京东链接/SKU 或完整京东分享文案');

  // 3.cn 短链附带 ?jkl=@... 等参数时会被错误重定向到首页，优先使用纯路径短链
  const bareShort = urls
    .filter((u) => /https?:\/\/(?:www\.)?3\.cn\//i.test(u) || /https?:\/\/u\.jd\.com\//i.test(u))
    .map((u) => {
      const m = /^(https?:\/\/[^/\s]+\/[^?#\s]+)/.exec(u);
      return m ? m[1] : u;
    });
  const tryList = Array.from(new Set([...bareShort, ...urls]));

  let lastErr = '';
  for (const u of tryList) {
    try {
      const r = await httpGetDetailed(u, { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }, 20000);
      let sku: string | null = null;
      try {
        sku = extractSku(r.finalUrl);
      } catch {
        sku = null;
      }
      if (!sku) sku = findSkuInHtml(r.text);
      if (sku) return { sku, hintTitle, canonicalUrl: `https://item.jd.com/${sku}.html` };
      lastErr = '短链跳转后未找到商品 SKU（链接可能已失效或跳转首页）';
    } catch (e: any) {
      lastErr = e?.message || '短链访问失败';
    }
  }
  throw new Error(`京东短链解析失败：${lastErr}`);
}

export function parseMobilePage(text: string): { price: number | null; title: string; masked: boolean } {
  const tm = /<title>([\s\S]*?)<\/title>/.exec(text);
  let title = tm ? decodeHtmlEntities(tm[1]).trim() : '';
  title = title
    .replace(/[-_ ]*京东.*$/, '')
    .replace(/【[^】]*】/g, '')
    .replace(/(\.\.\.|…)+$/g, '')
    .trim();

  const masked = /"jdPrice"\s*:\s*"[^"]*\?[^"]*"/.test(text);
  const cRe = /"jdPrice"\s*:\s*"(\d{2,7}\.\d{1,2})"/g;
  let cm: RegExpExecArray | null;
  let price: number | null = null;
  while ((cm = cRe.exec(text)) !== null) {
    const v = Number(cm[1]);
    if (v >= 2.0 && v < 10000000) {
      price = v;
      break;
    }
  }
  return { price, title, masked };
}

/**
 * 抓取京东移动页价格。
 * 京东会在「明文 jdPrice（如 8979.00）」与「打码 jdPrice（如 8??9）」之间随机轮换风控策略，
 * 因此只接受干净的十进制数字价格并在遇到打码时有限重试（实测约 6 成单次命中率，6 次命中率 >99%）。
 */
export async function fetchJdPrice(sku: string, maxAttempts = 6): Promise<{ price: number; title: string }> {
  const url = `https://item.m.jd.com/product/${sku}.html`;
  let lastErr = '京东价格抓取失败';
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const text = await httpGetText(url, { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }, 15000);
      const r = parseMobilePage(text);
      if (r.price !== null) return { price: r.price, title: r.title || `京东商品 ${sku}` };
      lastErr = r.masked
        ? `京东多次请求均返回打码价格（商品 ${sku} 当前风控限制），请点击「手动录入价格」记录实际到手价。`
        : `京东商品 ${sku} 未解析到价格，可能已下架或触发验证，可改用手动录入。`;
    } catch (e: any) {
      lastErr = e?.message || lastErr;
    }
    if (i < maxAttempts - 1) await sleep(250 + i * 150);
  }
  throw new Error(lastErr);
}

// ======================== 5b. 淘宝 / 天猫链接解析 ========================

/**
 * 尝试从淘宝移动详情页 HTML 提取内嵌明文价格。
 * 注意：淘宝对非登录请求通常只返回通用壳子页（<title>商品详情页</title>）或跳转登录，
 * 返回 null 表示实时页面未提供明文价格。
 */
export async function fetchTaobaoLivePrice(
  itemId: string
): Promise<{ price: number; title: string; note: string } | null> {
  const url = `https://h5.m.taobao.com/awp/core/detail.htm?id=${itemId}`;
  const r = await httpGetDetailed(url, { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }, 12000);
  if (/login\.taobao\.com/.test(r.finalUrl)) return null;
  const html = r.text;
  for (const key of ['promotionPrice', 'reserve_price', 'priceText', 'price']) {
    const m = new RegExp(`"${key}"\\s*:\\s*"(\\d+(?:\\.\\d{1,2})?)"`).exec(html);
    if (m) {
      const v = Number(m[1]);
      if (Number.isFinite(v) && v >= 2 && v < 10000000) {
        const tm = /<title>([^<]+)<\/title>/.exec(html);
        const title = tm ? decodeHtmlEntities(tm[1]).replace(/[-_ ]*淘宝.*$/, '').trim() : '';
        return { price: Math.round(v * 100) / 100, title, note: `淘宝详情页内嵌报价字段 ${key}` };
      }
    }
  }
  return null;
}

/**
 * 解析淘宝分享链接/短链。
 * 1) e.tb.cn 等短链返回的落地 HTML 内联脚本包含 var url = 'https://item.taobao.com/item.htm?id=...&price=...'；
 * 2) 优先尝试实时详情页价格；受风控拿不到时，退回淘宝生成分享链接时写入的真实标价参数 price（明确标注非实时）；
 * 3) 若都没有，price 为 null，由前端引导手动录入，绝不编造价格。
 */
export async function resolveTaobaoTarget(input: string): Promise<{
  itemId: string;
  price: number | null;
  priceKind: 'live' | 'share' | 'none';
  title: string;
  shareUrl: string;
  canonicalUrl: string;
  note: string;
}> {
  const cleaned = cleanShareText(input);
  const hintTitle = extractBracketHint(cleaned);

  const buildResult = (
    itemId: string,
    sharePrice: number | null,
    shareUrl: string,
    live?: { price: number; title: string; note: string } | null
  ) => {
    const canonicalUrl = `https://item.taobao.com/item.htm?id=${itemId}`;
    if (live) {
      return {
        itemId,
        price: live.price,
        priceKind: 'live' as const,
        title: live.title || hintTitle || `淘宝商品 ${itemId}`,
        shareUrl,
        canonicalUrl,
        note: live.note,
      };
    }
    return {
      itemId,
      price: sharePrice,
      priceKind: sharePrice !== null ? ('share' as const) : ('none' as const),
      title: hintTitle || `淘宝商品 ${itemId}`,
      shareUrl,
      canonicalUrl,
      note:
        sharePrice !== null
          ? '淘宝分享链接附带标价（创建分享时标价，非实时接口价）'
          : '淘宝未返回免登录实时价格，请手动录入实际到手价',
    };
  };

  if (/^\d{6,20}$/.test(cleaned.trim())) {
    const id = cleaned.trim();
    const live = await fetchTaobaoLivePrice(id).catch(() => null);
    return buildResult(id, null, `https://item.taobao.com/item.htm?id=${id}`, live);
  }

  const urls = extractUrls(cleaned);
  const tbUrls = urls.filter((u) => /taobao\.com|tmall\.com|tb\.cn/i.test(u));
  if (!tbUrls.length) {
    throw new Error('未识别到淘宝/天猫链接，请粘贴 e.tb.cn 分享文案、商品链接或纯数字商品 ID');
  }

  // 完整链接里已带 id 时，若短链无必要可直接解析
  for (const u of tbUrls) {
    const id = extractItemIdFromText(u);
    if (id) {
      const ps = paramFromUrl(u, 'price');
      const sp = ps && /^\d+(?:\.\d+)?$/.test(ps) && Number(ps) > 0 ? Number(ps) : null;
      const live = await fetchTaobaoLivePrice(id).catch(() => null);
      return buildResult(id, sp, u, live);
    }
  }

  // 短链：跟随跳转或解析落地页内联 var url
  let lastErr = '';
  for (const u of tbUrls) {
    try {
      const r = await httpGetDetailed(u, { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }, 20000);
      const mVar = /var\s+url\s*=\s*['"]([^'"]+)['"]/.exec(r.text);
      const targetUrl = mVar ? decodeHtmlEntities(mVar[1]) : r.finalUrl || u;
      const itemId =
        extractItemIdFromText(targetUrl) ||
        extractItemIdFromText(r.finalUrl) ||
        extractItemIdFromText(r.text);
      if (itemId) {
        const ps = paramFromUrl(targetUrl, 'price');
        const sp = ps && /^\d+(?:\.\d+)?$/.test(ps) && Number(ps) > 0 ? Number(ps) : null;
        const live = await fetchTaobaoLivePrice(itemId).catch(() => null);
        return buildResult(itemId, sp, u, live);
      }
      lastErr = '短链落地页未包含商品 ID';
    } catch (e: any) {
      lastErr = e?.message || '短链访问失败';
    }
  }
  throw new Error(`淘宝短链解析失败：${lastErr}`);
}

export async function fetchTaobaoPrice(item: any): Promise<{ price: number; note: string; live: boolean }> {
  const params = item.params || {};
  const ref = item.source_ref || '';
  const itemId =
    String(params.taobao_item_id || '') ||
    extractItemIdFromText(ref) ||
    (/^\d{6,20}$/.test(ref) ? ref : '');
  if (!itemId) throw new Error('缺少淘宝商品 ID，请重新粘贴淘宝分享链接识别');

  try {
    const live = await fetchTaobaoLivePrice(itemId);
    if (live) return { price: live.price, note: `淘宝详情页报价：${live.note}`, live: true };
  } catch {}

  const sp = Number(params.share_price);
  if (Number.isFinite(sp) && sp > 0) {
    return {
      price: sp,
      note: `淘宝分享链接附带标价（ID:${itemId}，非实时接口价）`,
      live: false,
    };
  }
  throw new Error('淘宝详情页未返回免登录明文价格（平台登录风控限制），请点击「手动录入价格」记录实际价格');
}

// ======================== 6. 通用 URL 正则 / 自建闲鱼接口 ========================

export async function fetchUrlPrice(item: any): Promise<{ price: number; note: string }> {
  const params = item.params || {};
  const url = item.source_ref || params.url || '';
  const pattern = params.pattern || '"price"\\s*:\\s*"?(\\d+(?:\\.\\d+)?)';
  if (!url) throw new Error('未配置抓取 URL');
  const text = await httpGetText(url, { 'User-Agent': DESKTOP_UA }, 15000);
  const m = new RegExp(pattern).exec(text);
  if (!m) throw new Error('网页正则未匹配到价格，可调整正则表达式或改用手动录入');
  const price = Number(m[1] !== undefined ? m[1] : m[0]);
  if (!Number.isFinite(price) || price <= 0) throw new Error('正则提取到的价格无效');
  return { price, note: `网页抓取：${url.slice(0, 60)}` };
}

export async function fetchXianyuCustomApi(item: any): Promise<{ price: number; note: string }> {
  const params = item.params || {};
  const apiUrl = params.xianyu_api_url;
  if (!apiUrl) throw new Error('闲鱼无公开免登录接口，请手动录入实际挂牌/成交价，或批量导入历史记录');
  const kw = encodeURIComponent(params.keyword || item.name);
  const sep = apiUrl.includes('?') ? '&' : '?';
  const text = await httpGetText(`${apiUrl}${sep}keyword=${kw}`, { 'User-Agent': DESKTOP_UA }, 15000);
  const data = JSON.parse(text);
  const price = Number(data.avg_price);
  if (!Number.isFinite(price) || price <= 0) throw new Error('自建闲鱼接口未返回有效 avg_price');
  return { price, note: `自建闲鱼接口均价（样本 ${data.count ?? '?'} 条）` };
}

export const BANK_BAR_PRESETS = [
  { section: 'bank-cmb', name: '招商银行投资金条', short: '招行投资', color: '#B7791F', cngoldCode: 'JO_346445' },
  { section: 'ccb-longding', name: '建设银行龙鼎金条', short: '建行龙鼎', color: '#2B6CB0', cngoldCode: 'JO_78648' },
  { section: 'bank-icbc', name: '工商银行如意金条', short: '工行如意', color: '#C53030', cngoldCode: 'JO_78650' },
  { section: 'bank-boc', name: '中国银行投资金条', short: '中行金条', color: '#2F855A', cngoldCode: 'JO_78649' },
];

/**
 * 金投网/同花顺「国内实物黄金行情」银行金条历史日报价（免登录公开接口）。
 * 建行/工行/中行可回溯到 2016-04 起约 2600+ 个报价日，招行可回溯到 2025-06 起约 460+ 个报价日；
 * 与 t-goldream 最近 365 天逐日核对基本一致（仅个别日期源站自身有跳点）。
 */
export async function fetchCngoldBankBarHistory(code: string): Promise<[string, number][]> {
  const byDay: Record<string, number> = {};
  let totalPages = 1;
  for (let page = 1; page <= totalPages && page <= 12; page++) {
    const url = `https://api.jijinhao.com/history/quote.htm?code=${encodeURIComponent(code)}&pageSize=500&currentPage=${page}`;
    const text = await httpGetTextWithRetry(
      url,
      {
        'User-Agent': MOBILE_UA,
        Referer: 'https://m.cngold.org/datacenter/futures/gjs/gjsjt.html',
        Accept: 'application/json',
      },
      20000,
      2
    );
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('金投网历史行情返回格式异常');
    }
    const root = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!root || !Array.isArray(root.data)) throw new Error('金投网历史行情返回为空');
    const pages = Number(root.totalPage);
    if (Number.isFinite(pages) && pages > 1) totalPages = Math.min(pages, 12);
    for (const row of root.data) {
      const q = row?.quote;
      const day = String(q?.q59 || '').slice(0, 10);
      const price = Number(q?.q1);
      if (/^20\d{2}-\d{2}-\d{2}$/.test(day) && Number.isFinite(price) && price > 100) {
        byDay[day] = Math.round(price * 100) / 100;
      }
    }
    if (page < totalPages) await sleep(180);
  }
  const out = Object.entries(byDay).sort((a, b) => (a[0] < b[0] ? -1 : 1)) as [string, number][];
  if (out.length < 30) throw new Error(`金投网未返回足够的银行金条历史报价（${code}）`);
  return out;
}

export const JEWELRY_BRAND_PRESETS = [
  { section: 'zhoudafu', slug: 'chowtaifook', brand: '周大福', name: '周大福首饰金', color: '#C05621' },
  { section: 'zhoushengsheng', slug: 'chowsangsang', brand: '周生生', name: '周生生首饰金', color: '#B7791F' },
  { section: 'laofengxiang', slug: 'laofengxiang', brand: '老凤祥', name: '老凤祥首饰金', color: '#DD6B20' },
  { section: 'laomiao', slug: 'laomiao', brand: '老庙', name: '老庙首饰金', color: '#9C4221' },
];
