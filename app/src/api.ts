import { Platform } from 'react-native';
import { initLocalEngine, localApi } from './local/engine';

/**
 * 纯手机应用架构：
 * - Android / iOS：100% 使用本机引擎 localApi（手机本地存储历史，手机直接抓取公开行情），无需任何电脑服务器。
 * - Web 浏览器预览：仅开发辅助用。默认连本机后端（若已启动），加 ?engine=local 可直接体验纯本地引擎。
 */
function isForceLocalOnWeb(): boolean {
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      return window.location.search.indexOf('engine=local') !== -1;
    }
  } catch {}
  return false;
}

const USE_LOCAL_ENGINE = Platform.OS !== 'web' || isForceLocalOnWeb();
const DEV_WEB_BASE = 'http://127.0.0.1:8765';

async function request<T>(path: string, options?: RequestInit, timeoutMs = 60000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${DEV_WEB_BASE}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
      signal: controller.signal,
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        detail = j.detail || detail;
      } catch {}
      throw new Error(detail);
    }
    return await res.json();
  } catch (e: any) {
    if (e?.name === 'AbortError') throw new Error('请求超时，请稍后重试');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const remoteApi = {
  overview: (rangeDays = 30) => request<import('./types').OverviewResponse>(`/api/overview?range_days=${rangeDays}`),
  products: (rangeDays = 30) =>
    request<import('./types').ProductListResponse>(`/api/products?range_days=${rangeDays}`),
  productDetail: (id: number, rangeDays = 30) =>
    request<import('./types').ProductDetailResponse>(`/api/products/${id}?range_days=${rangeDays}`),
  createProduct: (body: Record<string, any>) =>
    request<{ product: import('./types').Product; items: import('./types').Item[] }>('/api/products', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateProduct: (id: number, body: Record<string, any>) =>
    request<import('./types').Product>(`/api/products/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteProduct: (id: number) => request(`/api/products/${id}`, { method: 'DELETE' }),
  refreshAll: () => request<{ ok_count: number; total: number; results: any[] }>('/api/refresh', { method: 'POST' }, 40000),
  history: (id: number, days = 0) =>
    request<import('./types').HistoryResponse>(`/api/items/${id}/history?days=${days}`),
  createItem: (body: Record<string, any>) =>
    request<import('./types').Item>('/api/items', { method: 'POST', body: JSON.stringify(body) }),
  updateItem: (id: number, body: Record<string, any>) =>
    request<import('./types').Item>(`/api/items/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteItem: (id: number) => request(`/api/items/${id}`, { method: 'DELETE' }),
  refreshOne: (id: number) =>
    request<{ ok: boolean; price?: number; error?: string; message?: string; toast?: string }>(
      `/api/items/${id}/refresh`,
      { method: 'POST' }
    ),
  addPrice: (id: number, body: { price: number; ts?: number; note?: string }) =>
    request(`/api/items/${id}/prices`, { method: 'POST', body: JSON.stringify(body) }),
  batchPrices: (id: number, text: string) =>
    request<{ count: number; errors: string[] }>(`/api/items/${id}/batch-prices`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  backfillRealGold: () =>
    request<{ ok: boolean; items: any[]; errors: string[] }>('/api/gold/backfill-real', { method: 'POST' }, 150000),
  compare: (ids: number[], days: number) =>
    request<{ series: import('./types').CompareSeries[] }>(`/api/compare?ids=${ids.join(',')}&days=${days}`),
  resolveJd: (input: string) =>
    request<{
      ok: boolean;
      platform?: string;
      sku: string;
      sourceRef?: string;
      price: number;
      title: string;
      pageTitle?: string;
      note?: string;
    }>('/api/resolve-jd', {
      method: 'POST',
      body: JSON.stringify({ input }),
    }),
  resolveTaobao: (input: string) =>
    request<{
      ok: boolean;
      platform?: string;
      itemId: string;
      sku: string;
      sourceRef?: string;
      price: number | null;
      priceKind?: 'live' | 'share' | 'none';
      title: string;
      shareUrl?: string;
      sharePrice?: number;
      note?: string;
    }>('/api/resolve-taobao', {
      method: 'POST',
      body: JSON.stringify({ input }),
    }),
  presets: () => request<any>('/api/presets'),
  goldIntraday: (id: number) =>
    request<import('./types').GoldIntradayResponse>(`/api/items/${id}/gold-intraday`),
  goldCandles: (id: number) =>
    request<{ candles: import('./types').CandlePoint[] }>(`/api/items/${id}/gold-candles`),
  storageStats: () =>
    request<{
      total_points: number;
      total_bytes: number;
      header_bytes?: number;
      items: { id: number; name: string; count: number; bytes: number }[];
    }>('/api/storage-stats'),
};

export function isLocalEngineEnabled() {
  return USE_LOCAL_ENGINE;
}

export const api: typeof remoteApi = USE_LOCAL_ENGINE ? localApi : remoteApi;

export async function initApiConfig(): Promise<string> {
  if (USE_LOCAL_ENGINE) {
    await initLocalEngine();
    return '本机独立模式（数据保存在本设备）';
  }
  return DEV_WEB_BASE;
}
