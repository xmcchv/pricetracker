export interface Item {
  id: number;
  name: string;
  category: string;
  unit: string;
  source_type: string;
  source_ref: string;
  params: Record<string, any>;
  target_price: number | null;
  target_direction: string;
  enabled: boolean;
  product_id?: number | null;
  role?: string;
  created_at: number;
}

export interface PricePoint {
  id?: number;
  price: number;
  ts: number;
  source: 'real' | 'manual' | string;
  note?: string;
}

export interface Stats {
  count: number;
  current: number | null;
  high: number | null;
  low: number | null;
  avg: number | null;
  change: number | null;
  change_pct: number | null;
  volatility_pct: number | null;
  low_percentile: number | null;
  last_ts?: number;
  target_hit: boolean;
}

export interface OverviewSummary {
  item: Item;
  latest: PricePoint | null;
  change_7d_pct: number | null;
  change_7d: number | null;
  stats_range: Stats;
  spark: { ts: number; price: number }[];
}

export interface OverviewResponse {
  server_time: number;
  interval_min: number;
  summaries: OverviewSummary[];
}

export interface HistoryResponse {
  item: Item;
  stats: Stats;
  premium_ratio: number | null;
  series: PricePoint[];
  recent: PricePoint[];
  /** 未降采样的日K（本地引擎提供；后端兼容可选） */
  candles?: CandlePoint[];
  /** 全量数据覆盖区间（不受当前所选周期影响） */
  coverage?: { first_ts: number; last_ts: number; count: number };
}

export interface CompareSeries {
  item: Item;
  stats: Stats;
  daily: { day: string; price: number; ts: number; source: string }[];
}

export type ProductKind = 'phone' | 'gold' | 'general';

export interface Product {
  id: number;
  name: string;
  kind: ProductKind;
  created_at: number;
}

export interface RoleBrief {
  count: number;
  min_price: number | null;
  max_price: number | null;
  avg_price: number | null;
  unit: string;
}

export interface ProductListEntry {
  product: Product;
  default_role: string;
  default_item_id: number | null;
  primary: OverviewSummary | null;
  roles: Record<string, RoleBrief>;
}

export interface ProductListResponse {
  server_time: number;
  interval_min: number;
  products: ProductListEntry[];
}

export interface ProductDetailResponse {
  product: Product;
  default_role: string;
  summaries: OverviewSummary[];
}

export interface CandlePoint {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface GoldIntradayPoint {
  ts: number;
  time: string;
  price: number;
  avg: number;
  volume: number;
}

export interface GoldQuote {
  price: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  change: number;
  changePct: number;
  volume: number;
  /** 毫秒时间戳 */
  time: number;
}

export interface GoldIntradayResponse {
  ref: string;
  code: string;
  points: GoldIntradayPoint[];
  quote: GoldQuote | null;
}
