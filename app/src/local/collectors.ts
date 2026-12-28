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
