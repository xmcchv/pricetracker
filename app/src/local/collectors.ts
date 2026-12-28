/**
 * 手机端本地行情采集器：全部由手机直接发起 HTTPS 请求，不依赖任何电脑后端。
 * 支持：上海黄金交易所官方日收盘、t-goldream 挂牌序列、金价网首饰金挂牌价、
 *      新浪贵金属实时行情、京东移动页报价、通用 URL 正则、自建闲鱼均价接口。
 * 原则：只返回真实公开报价或手动记录，绝不生成演示/模型估算数据。
 */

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

// ======================== 5. 京东移动页报价 ========================

export function extractSku(text: string): string {
  const t = (text || '').trim();
  if (/^\d{6,20}$/.test(t)) return t;
  for (const pat of [
    /item\.jd\.com\/(\d+)\.html/,
    /item\.m\.jd\.com\/product\/(\d+)\.html/,
    /[?&](?:sku|wareId|skuId)=(\d+)/,
    /skuIds?=J?_(\d+)/,
  ]) {
    const m = pat.exec(t);
    if (m) return m[1];
  }
  throw new Error('未能从输入中识别京东 SKU，请输入商品链接或纯数字 SKU');
}

export function parseMobilePage(text: string): { price: number | null; title: string; masked: boolean } {
  const tm = /<title>([\s\S]*?)<\/title>/.exec(text);
  let title = tm ? decodeHtmlEntities(tm[1]).trim() : '';
  title = title.replace(/[-_ ]*京东.*$/, '').replace(/【[^】]*】/g, '').trim();

  const masked = /"jdPrice"\s*:\s*"([^"]*\?[^"]*)"/.test(text);
  const cRe = /"jdPrice"\s*:\s*"(\d{2,7}\.\d{1,2})"/g;
  let cm: RegExpExecArray | null;
  let price: number | null = null;
  while ((cm = cRe.exec(text)) !== null) {
    const v = Number(cm[1]);
    if (v >= 2.0) {
      price = v;
      break;
    }
  }
  return { price, title, masked };
}

export async function fetchJdPrice(sku: string): Promise<{ price: number; title: string }> {
  const url = `https://item.m.jd.com/product/${sku}.html`;
  let lastErr = '京东价格抓取失败';
  for (let i = 0; i < 2; i++) {
    const text = await httpGetText(url, { 'User-Agent': MOBILE_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' }, 15000);
    const r = parseMobilePage(text);
    if (r.price !== null) return { price: r.price, title: r.title || `京东商品 ${sku}` };
    lastErr = r.masked
      ? `京东当前对商品 ${sku} 返回打码价格（部分自营/补贴商品存在风控限制），请使用「录入价格」记录实际到手价。`
      : `京东商品 ${sku} 未解析到价格，可能已下架或触发验证，可改用手动录入。`;
  }
  throw new Error(lastErr);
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
  { section: 'bank-cmb', name: '招商银行投资金条', short: '招行投资', color: '#B7791F' },
  { section: 'ccb-longding', name: '建设银行龙鼎金条', short: '建行龙鼎', color: '#2B6CB0' },
  { section: 'bank-icbc', name: '工商银行如意金条', short: '工行如意', color: '#C53030' },
  { section: 'bank-boc', name: '中国银行投资金条', short: '中行金条', color: '#2F855A' },
];

export const JEWELRY_BRAND_PRESETS = [
  { section: 'zhoudafu', slug: 'chowtaifook', brand: '周大福', name: '周大福首饰金', color: '#C05621' },
  { section: 'zhoushengsheng', slug: 'chowsangsang', brand: '周生生', name: '周生生首饰金', color: '#B7791F' },
  { section: 'laofengxiang', slug: 'laofengxiang', brand: '老凤祥', name: '老凤祥首饰金', color: '#DD6B20' },
  { section: 'laomiao', slug: 'laomiao', brand: '老庙', name: '老庙首饰金', color: '#9C4221' },
];
