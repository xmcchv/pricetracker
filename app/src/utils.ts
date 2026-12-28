export function formatPrice(v: number | null | undefined, decimals?: number): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '--';
  const d = decimals !== undefined ? decimals : v >= 1000 ? (v % 1 === 0 ? 0 : 2) : 2;
  return v.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function formatSigned(v: number | null | undefined, suffix = ''): string {
  if (v === null || v === undefined) return '--';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(2)}${suffix}`;
}

export function trendColor(v: number | null | undefined, up: string, down: string, flat: string): string {
  if (v === null || v === undefined || Math.abs(v) < 0.0001) return flat;
  return v > 0 ? up : down;
}

export function formatDateShort(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatDateFull(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatTimeOnly(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function sourceLabel(source?: string, itemSourceType?: string): string {
  if (source === 'manual') return '手动';
  if (itemSourceType === 'jd') return '京东';
  if (itemSourceType === 'taobao') return '淘宝';
  return '真实';
}
