import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '../api';
import PriceChart from '../components/PriceChart';
import { CATEGORY_BADGE_COLORS, CATEGORY_LABELS, theme } from '../theme';
import { CandlePoint, GoldIntradayResponse, HistoryResponse } from '../types';
import { formatDateFull, formatDateTime, formatPrice, formatSigned, formatTimeOnly, sourceLabel, trendColor } from '../utils';
import { isGoldMarketOpen } from '../local/collectors';
import { useStore } from '../store';

const RANGE_STORAGE_KEY = 'pricetracker_chart_range_v1';
const CHART_MODE_STORAGE_KEY = 'pricetracker_chart_mode_v1';

const RANGES = [
  { label: '7天', days: 7 },
  { label: '30天', days: 30 },
  { label: '90天', days: 90 },
  { label: '半年', days: 180 },
  { label: '一年', days: 365 },
  { label: '3年', days: 1095 },
  { label: '5年', days: 1825 },
  { label: '全部', days: 0 },
];

export default function DetailScreen({
  id,
  embedded = false,
  onDeleted,
}: {
  id: number;
  embedded?: boolean;
  onDeleted?: () => void;
}) {
  const { goBack, navigate, dataVersion, bumpDataVersion } = useStore();
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [days, setDays] = useState(365);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  const [entryOpen, setEntryOpen] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [priceInput, setPriceInput] = useState('');
  const [dateInput, setDateInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [targetDir, setTargetDir] = useState('below');
  const [editingTarget, setEditingTarget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chartMode, setChartMode] = useState<'line' | 'kline'>('line');
  const [goldCandles, setGoldCandles] = useState<CandlePoint[] | null>(null);
  const [candlesLoading, setCandlesLoading] = useState(false);
  const [intraday, setIntraday] = useState<GoldIntradayResponse | null>(null);
  const [intradayErr, setIntradayErr] = useState<string | null>(null);
  const [rangeReady, setRangeReady] = useState(false);
  const [hasSavedRange, setHasSavedRange] = useState(false);
  const defaultRangeApplied = useRef(false);
  const isGoldSpot = data?.item.source_type === 'gold_spot';

  const showToast = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 3500);
  };

  // 恢复上次选择的区间与折线/K线偏好
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      AsyncStorage.getItem(RANGE_STORAGE_KEY).catch(() => null),
      AsyncStorage.getItem(CHART_MODE_STORAGE_KEY).catch(() => null),
    ]).then(([r, m]) => {
      if (cancelled) return;
      if (r != null && RANGES.some((x) => String(x.days) === r)) {
        setDays(Number(r));
        setHasSavedRange(true);
      }
      if (m === 'kline' || m === 'line') setChartMode(m);
      setRangeReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectRange = (d: number) => {
    setDays(d);
    setHasSavedRange(true);
    defaultRangeApplied.current = true;
    AsyncStorage.setItem(RANGE_STORAGE_KEY, String(d)).catch(() => {});
  };

  const selectChartMode = (m: 'line' | 'kline') => {
    setChartMode(m);
    AsyncStorage.setItem(CHART_MODE_STORAGE_KEY, m).catch(() => {});
  };

  useEffect(() => {
    setGoldCandles(null);
    setIntraday(null);
    setIntradayErr(null);
  }, [id]);

  // 首次查看金条页且没有历史偏好时，默认展示 5 年长区间
  useEffect(() => {
    if (!rangeReady || hasSavedRange || defaultRangeApplied.current || !data) return;
    defaultRangeApplied.current = true;
    if (data.item.category === 'gold_bar') setDays(1825);
  }, [rangeReady, hasSavedRange, data]);

  // 基础金价：当日分时实时行情；盘中每 30 秒刷新，休市降频到 5 分钟，后台暂停
  useEffect(() => {
    if (!isGoldSpot) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let foreground = true;
    try {
      foreground = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    } catch {}
    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const run = async () => {
      try {
        const r = await api.goldIntraday(id);
        if (!cancelled) {
          setIntraday(r);
          setIntradayErr(null);
        }
      } catch (e: any) {
        if (!cancelled) setIntradayErr(e?.message || '实时分时行情获取失败');
      }
    };
    const schedule = () => {
      clearTimer();
      if (cancelled || !foreground) return;
      const delay = isGoldMarketOpen() ? 30000 : 300000;
      timer = setTimeout(async () => {
        await run();
        if (!cancelled) schedule();
      }, delay);
    };
    run().then(() => schedule());
    let sub: any = null;
    try {
      sub = AppState.addEventListener('change', (st) => {
        const active = st === 'active';
        if (active && !foreground) {
          foreground = true;
          run().then(() => schedule());
        } else if (!active && foreground) {
          foreground = false;
          clearTimer();
        }
      });
    } catch {}
    return () => {
      cancelled = true;
      clearTimer();
      try {
        sub?.remove?.();
      } catch {}
    };
  }, [id, isGoldSpot]);

  // 基础金价 K 线模式：按需加载真实日K OHLC
  useEffect(() => {
    if (!isGoldSpot || chartMode !== 'kline' || goldCandles) return;
    let cancelled = false;
    setCandlesLoading(true);
    api
      .goldCandles(id)
      .then((r) => {
        if (!cancelled) setGoldCandles(r.candles);
      })
      .catch((e: any) => {
        if (!cancelled) showToast(e.message || '日K数据获取失败');
      })
      .finally(() => {
        if (!cancelled) setCandlesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, isGoldSpot, chartMode, goldCandles]);

  const visibleCandles = useMemo(() => {
    if (!goldCandles || !goldCandles.length) return undefined;
    if (!days) return goldCandles;
    const cutoff = Math.floor(Date.now() / 1000) - days * 86400;
    const filtered = goldCandles.filter((c) => c.ts >= cutoff);
    return filtered.length ? filtered : goldCandles.slice(-Math.min(30, goldCandles.length));
  }, [goldCandles, days]);

  const load = useCallback(async () => {
    try {
      const res = await api.history(id, days);
      setData(res);
      setTargetInput(res.item.target_price ? String(res.item.target_price) : '');
      setTargetDir(res.item.target_direction || 'below');
    } catch (e: any) {
      showToast(e.message || '加载失败');
    } finally {
      setLoading(false);
    }
  }, [id, days]);

  useEffect(() => {
    if (!rangeReady) return;
    setLoading(true);
    load();
  }, [load, dataVersion, rangeReady]);

  const handleRefreshPrice = async () => {
    setBusy(true);
    try {
      const r = await api.refreshOne(id);
      if (r.ok) showToast(r.toast || `抓取成功：当前价 ¥${r.price}`);
      else showToast(r.message || r.error || '抓取失败');
      await load();
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleAddPrice = async () => {
    if (batchMode) {
      if (!priceInput.trim()) return showToast('请输入价格内容');
      setBusy(true);
      try {
        const r = await api.batchPrices(id, priceInput.trim());
        showToast(`成功导入 ${r.count} 条记录` + (r.errors.length ? `，${r.errors.length} 行失败` : ''));
        setPriceInput('');
        setEntryOpen(false);
        await load();
      } catch (e: any) {
        showToast(e.message);
      } finally {
        setBusy(false);
      }
      return;
    }
    const p = parseFloat(priceInput);
    if (!(p > 0)) return showToast('请输入有效的价格数字');
    let ts: number | undefined;
    if (dateInput.trim()) {
      const d = new Date(dateInput.trim().replace(/-/g, '/'));
      if (Number.isNaN(d.getTime())) return showToast('日期格式请使用 2026-12-28');
      ts = Math.floor(d.getTime() / 1000);
    }
    setBusy(true);
    try {
      await api.addPrice(id, { price: p, ts, note: noteInput.trim() || undefined });
      setPriceInput('');
      setNoteInput('');
      setDateInput('');
      setEntryOpen(false);
      showToast('价格记录已添加');
      bumpDataVersion();
      await load();
    } catch (e: any) {
      showToast(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTarget = async () => {
    const t = targetInput.trim() ? parseFloat(targetInput) : null;
    if (targetInput.trim() && !(t && t > 0)) return showToast('目标价需为正数，留空则不提醒');
    try {
      await api.updateItem(id, { target_price: t, target_direction: targetDir });
      setEditingTarget(false);
      showToast(t ? `已设置目标价 ${t}，达到条件时首页提示` : '已清除目标价提醒');
      bumpDataVersion();
      await load();
    } catch (e: any) {
      showToast(e.message);
    }
  };

  const handleDelete = () => {
    Alert.alert('删除跟踪物品', '将同时删除该物品的全部历史价格记录，确定删除？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          await api.deleteItem(id);
          bumpDataVersion();
          if (onDeleted) onDeleted();
          else goBack();
        },
      },
    ]);
  };

  if (loading || !data) {
    if (embedded) {
      return (
        <View style={{ flex: 1, backgroundColor: theme.bg, paddingTop: 60, alignItems: 'center' }}>
          <ActivityIndicator size="large" color={theme.primary} />
        </View>
      );
    }
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.topBar}>
          <TouchableOpacity onPress={goBack}>
            <Text style={styles.backText}>‹ 返回</Text>
          </TouchableOpacity>
        </View>
        <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 60 }} />
      </SafeAreaView>
    );
  }

  const { item, stats, series, recent, premium_ratio } = data;
  const badge = CATEGORY_BADGE_COLORS[item.category] || CATEGORY_BADGE_COLORS.other;
  const tc = trendColor(stats.change_pct, theme.up, theme.down, theme.flat);
  const isGoldCategory = item.category.startsWith('gold');
  const dec = stats.current != null && stats.current < 1000 ? 2 : stats.current != null && stats.current % 1 !== 0 ? 2 : 0;
  const gq = intraday?.quote || null;
  const intradayColor = gq ? (gq.change > 0 ? theme.up : gq.change < 0 ? theme.down : theme.flat) : theme.flat;
  const intradaySeries =
    intraday && intraday.points.length
      ? [
          {
            label: '实时价',
            color: intradayColor === theme.flat ? theme.primary : intradayColor,
            points: intraday.points.map((p) => ({ ts: p.ts, value: p.price })),
          },
          {
            label: '均价',
            color: '#94A3B8',
            points: intraday.points.map((p) => ({ ts: p.ts, value: p.avg })),
            dashed: true,
          },
        ]
      : [];

  const body = (
    <>
      {!embedded && (
        <View style={styles.topBar}>
          <TouchableOpacity onPress={goBack} style={{ paddingRight: 12 }}>
            <Text style={styles.backText}>‹ 返回</Text>
          </TouchableOpacity>
          <Text style={styles.topTitle} numberOfLines={1}>
            {item.name}
          </Text>
          <TouchableOpacity onPress={() => navigate({ name: 'edit', id: item.id })} style={styles.topAction}>
            <Text style={styles.topActionText}>编辑</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={handleDelete} style={styles.topAction}>
            <Text style={[styles.topActionText, { color: theme.up }]}>删除</Text>
          </TouchableOpacity>
        </View>
      )}

      <ScrollView contentContainerStyle={{ padding: embedded ? 12 : 14, paddingBottom: 40, flexGrow: 1 }}>
        {embedded && (
          <View style={styles.embedBar}>
            <Text style={styles.embedTitle} numberOfLines={1}>{item.name}</Text>
            <TouchableOpacity onPress={() => navigate({ name: 'edit', id: item.id })}>
              <Text style={styles.topActionText}>编辑</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={handleDelete}>
              <Text style={[styles.topActionText, { color: theme.up }]}>删除</Text>
            </TouchableOpacity>
          </View>
        )}
        {/* 现价与关键信息卡 */}
        <View style={styles.card}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
            <View style={[styles.badge, { backgroundColor: badge.bg }]}>
              <Text style={[styles.badgeText, { color: badge.fg }]}>{CATEGORY_LABELS[item.category]}</Text>
            </View>
            <View style={styles.badgeGray}>
              <Text style={styles.badgeGrayText}>
                {item.source_type === 'gold_quote'
                  ? '数据源：真实挂牌价'
                  : item.source_type === 'gold_spot'
                    ? '数据源：上金所/金投网实时行情'
                    : `数据源：${item.source_type}`}
              </Text>
            </View>
            {item.params?.color && <Text style={styles.badgeGrayText}>单位：{item.unit}</Text>}
          </View>
          <View style={styles.heroPriceRow}>
            <View>
              <Text style={styles.heroPrice}>
                {(() => {
                  const hp = isGoldSpot && gq ? gq.price : stats.current;
                  return hp != null ? `¥ ${formatPrice(hp, isGoldSpot && gq ? 2 : dec)}` : '暂无价格';
                })()}
                <Text style={styles.heroUnit}> {item.unit}</Text>
              </Text>
              <Text style={styles.heroSub}>
                {isGoldSpot && gq
                  ? `今日 ${gq.change >= 0 ? '+' : ''}${gq.change.toFixed(2)}（${gq.changePct >= 0 ? '+' : ''}${gq.changePct.toFixed(2)}%） · 区间涨跌：${
                      stats.change != null ? formatSigned(stats.change) : '--'
                    }（${stats.change_pct != null ? formatSigned(stats.change_pct, '%') : '--'}）`
                  : `区间涨跌：${stats.change != null ? formatSigned(stats.change) : '--'}（${
                      stats.change_pct != null ? formatSigned(stats.change_pct, '%') : '--'
                    }）`}
              </Text>
            </View>
            <View style={[styles.bigTrendPill, { backgroundColor: stats.change_pct! > 0 ? theme.upBg : stats.change_pct! < 0 ? theme.downBg : theme.flatBg }]}>
              <Text style={[styles.bigTrendText, { color: tc }]}>
                {stats.change_pct != null ? `${stats.change_pct > 0 ? '▲ +' : stats.change_pct < 0 ? '▼ ' : ''}${stats.change_pct.toFixed(2)}%` : '--'}
              </Text>
            </View>
          </View>

          <View style={styles.infoStrip}>
            {premium_ratio != null && (
              <View style={styles.goldPill}>
                <Text style={styles.goldPillText}>相对基础金价溢价 +{premium_ratio}%</Text>
              </View>
            )}
            {stats.low_percentile != null && (
              <View style={[styles.goldPill, { backgroundColor: '#EDF5FF' }]}>
                <Text style={[styles.goldPillText, { color: '#2B6CB0' }]}>
                  当前低于历史 {stats.low_percentile}% 的价格
                </Text>
              </View>
            )}
            {stats.target_hit && (
              <View style={[styles.goldPill, { backgroundColor: theme.upBg }]}>
                <Text style={[styles.goldPillText, { color: theme.up }]}>已触发目标价提醒！</Text>
              </View>
            )}
          </View>
        </View>

        {/* 基础金价：当日实时分时行情 */}
        {isGoldSpot && (
          <View style={styles.card}>
            <View style={styles.chartHeader}>
              <Text style={styles.cardTitle}>今日实时行情（分时）</Text>
              <Text style={styles.mutedText}>
                {gq?.time ? `更新 ${formatTimeOnly(Math.floor(gq.time / 1000))} · ${isGoldMarketOpen() ? '盘中每30秒刷新' : '休市每5分钟刷新'}` : '盘中每30秒刷新'}
              </Text>
            </View>
            {gq ? (
              <>
                <View style={styles.quoteMainRow}>
                  <Text style={[styles.quotePrice, { color: intradayColor }]}>¥{formatPrice(gq.price, 2)}</Text>
                  <Text style={[styles.quoteChange, { color: intradayColor }]}>
                    {gq.change >= 0 ? '+' : ''}
                    {gq.change.toFixed(2)} ({gq.changePct >= 0 ? '+' : ''}
                    {gq.changePct.toFixed(2)}%)
                  </Text>
                </View>
                <View style={styles.quoteGrid}>
                  <QuoteCell label="今开" value={formatPrice(gq.open, 2)} />
                  <QuoteCell label="最高" value={formatPrice(gq.high, 2)} color={theme.up} />
                  <QuoteCell label="最低" value={formatPrice(gq.low, 2)} color={theme.down} />
                  <QuoteCell label="昨收" value={formatPrice(gq.prevClose, 2)} />
                </View>
                {intradaySeries.length > 0 ? (
                  <PriceChart
                    series={intradaySeries}
                    height={190}
                    unit="元/克"
                    targetPrice={null}
                    avgPrice={null}
                    decimals={2}
                    volumes={(intraday?.points || []).map((p) => ({ ts: p.ts, value: p.volume }))}
                  />
                ) : (
                  <Text style={styles.noIntradayText}>当前休市或尚未开盘，暂无当日分时曲线（已展示最近报价）</Text>
                )}
                <Text style={styles.intradayNote}>
                  分时图含夜盘交易时段；交易时段每30秒刷新、休市自动降频、后台暂停 · 公开行情源：金投网/同花顺
                  {intradayErr ? ` · 最近一次刷新失败：${intradayErr}` : ''}
                </Text>
              </>
            ) : (
              <View style={{ paddingVertical: 18, alignItems: 'center' }}>
                <ActivityIndicator color={theme.primary} />
                {!!intradayErr && <Text style={[styles.mutedText, { marginTop: 6 }]}>{intradayErr}</Text>}
              </View>
            )}
          </View>
        )}

        {/* 图表卡 */}
        <View style={styles.card}>
          <View style={styles.chartHeader}>
            <Text style={styles.cardTitle}>历史价格走势</Text>
            <View style={styles.modeSwitch}>
              {(['line', 'kline'] as const).map((m) => (
                <TouchableOpacity
                  key={m}
                  onPress={() => selectChartMode(m)}
                  style={[styles.modeBtn, chartMode === m && styles.modeBtnActive]}
                >
                  <Text style={[styles.modeText, chartMode === m && styles.modeTextActive]}>
                    {m === 'line' ? '折线' : 'K线'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
          <View style={styles.rangeRow}>
            {RANGES.map((r) => {
              const active = days === r.days;
              return (
                <TouchableOpacity key={r.label} onPress={() => selectRange(r.days)} style={[styles.rangeBtn, active && styles.rangeBtnActive]}>
                  <Text style={[styles.rangeText, active && styles.rangeTextActive]}>{r.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <PriceChart
            series={[{ label: item.name, color: '#1B2A4A', points: series.map((p) => ({ ts: p.ts, value: p.price })) }]}
            targetPrice={item.target_price}
            avgPrice={stats.avg}
            unit={item.unit}
            decimals={dec}
            height={240}
            chartMode={chartMode}
            candles={isGoldSpot ? visibleCandles || data.candles : data.candles}
          />
          {chartMode === 'kline' && isGoldSpot && candlesLoading && !visibleCandles && (
            <Text style={styles.klineNote}>正在加载真实日K数据…</Text>
          )}
          <Text style={styles.klineNote}>
            {chartMode === 'kline'
              ? isGoldSpot
                ? '日K线：真实开盘/最高/最低/收盘价（红涨绿跌）；K线过多时自动合并为周/月'
                : '日K线：按每日真实记录推算（开盘=前收，高低=当日记录极值，红涨绿跌）；K线过多时自动合并为周/月'
              : '真实记录'}
          </Text>
          <View style={styles.minMaxRow}>
            <Text style={styles.minMaxText}>最低：{formatPrice(stats.low, dec)}</Text>
            <Text style={styles.minMaxText}>平均：{formatPrice(stats.avg, dec)}（虚线）</Text>
            <Text style={styles.minMaxText}>最高：{formatPrice(stats.high, dec)}</Text>
          </View>
          {item.category.startsWith('gold') && data.coverage && data.coverage.count > 0 && (
            <View style={styles.coverageBox}>
              <Text style={styles.coverageTitle}>
                数据覆盖：{formatDateFull(data.coverage.first_ts)} ~ {formatDateFull(data.coverage.last_ts)}（共 {data.coverage.count} 条真实记录）
              </Text>
              {item.category === 'gold_bar' && (
                <Text style={styles.coverageText}>
                  建行/工行/中行可回溯至 2016-04；招行公开历史源从 2025-06 开始。2020-01-03 ~ 2020-04-02 源站无报价，曲线在此处断层属正常。
                </Text>
              )}
            </View>
          )}
        </View>

        {/* 多维统计 */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>区间多维统计</Text>
          <View style={styles.statGrid}>
            <StatCell label="区间最高价" value={formatPrice(stats.high, dec)} color={theme.up} />
            <StatCell label="区间最低价" value={formatPrice(stats.low, dec)} color={theme.down} />
            <StatCell label="区间均价" value={formatPrice(stats.avg, dec)} />
            <StatCell label="区间涨跌幅" value={stats.change_pct != null ? formatSigned(stats.change_pct, '%') : '--'} color={tc} />
            <StatCell label="波动率(标准差)" value={stats.volatility_pct != null ? `${stats.volatility_pct.toFixed(2)}%` : '--'} />
            <StatCell label="历史低位分位" value={stats.low_percentile != null ? `${stats.low_percentile}%` : '--'} sub="越大越接近区间低位" />
            <StatCell label="有效数据点" value={String(stats.count)} sub="真实/手动" />
            <StatCell label="溢价率" value={premium_ratio != null ? `+${premium_ratio}%` : '--'} sub={isGoldCategory ? '相对Au99.99' : '非黄金品类'} />
          </View>
        </View>

        {/* 操作区 */}
        <View style={styles.actionRow}>
          {item.source_type !== 'manual' && (
            <TouchableOpacity style={[styles.actionBtn, { backgroundColor: theme.primary }]} onPress={handleRefreshPrice} disabled={busy}>
              <Text style={styles.actionBtnPrimaryText}>{busy ? '处理中…' : '立即抓取现价'}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.actionBtnOutline} onPress={() => { setBatchMode(false); setEntryOpen(true); }}>
            <Text style={styles.actionBtnText}>手动录入价格</Text>
          </TouchableOpacity>
        </View>
        {(item.source_type === 'jd' || item.source_type === 'taobao') && (
          <Text style={styles.manualOnlyHint}>仅手动刷新：不会在后台定时或自动抓取，只有点击「立即抓取现价」才会请求</Text>
        )}
        <TouchableOpacity style={styles.linkRow} onPress={() => { setBatchMode(true); setEntryOpen(true); }}>
          <Text style={styles.linkText}>批量导入历史价格（适合闲鱼成交价/门店牌价补录）→</Text>
        </TouchableOpacity>

        {/* 目标价提醒设置 */}
        <View style={styles.card}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={styles.cardTitle}>目标价提醒</Text>
            <TouchableOpacity onPress={() => setEditingTarget(!editingTarget)}>
              <Text style={styles.linkText}>{editingTarget ? '收起' : item.target_price ? '修改' : '设置'}</Text>
            </TouchableOpacity>
          </View>
          {editingTarget ? (
            <View style={{ marginTop: 10 }}>
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                <TouchableOpacity
                  style={[styles.dirBtn, targetDir === 'below' && styles.dirBtnActive]}
                  onPress={() => setTargetDir('below')}
                >
                  <Text style={[styles.dirText, targetDir === 'below' && { color: '#fff' }]}>跌破目标价提醒（低于）</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.dirBtn, targetDir === 'above' && styles.dirBtnActive]}
                  onPress={() => setTargetDir('above')}
                >
                  <Text style={[styles.dirText, targetDir === 'above' && { color: '#fff' }]}>涨破目标价提醒（高于）</Text>
                </TouchableOpacity>
              </View>
              <TextInput
                value={targetInput}
                onChangeText={setTargetInput}
                keyboardType="numeric"
                placeholder={`目标价格（${item.unit}），留空取消提醒`}
                style={styles.input}
              />
              <TouchableOpacity style={[styles.actionBtn, { backgroundColor: theme.primary }]} onPress={handleSaveTarget}>
                <Text style={styles.actionBtnPrimaryText}>保存提醒</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <Text style={styles.mutedText}>
              {item.target_price
                ? `当价格${item.target_direction === 'below' ? '低于或等于' : '高于或等于'} ¥${item.target_price} 时，在首页标记提醒`
                : '未设置目标价提醒'}
            </Text>
          )}
        </View>

        {/* 最近记录明细 */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>最近价格记录（{recent.length}）</Text>
          {recent.length === 0 ? (
            <Text style={styles.mutedText}>暂无记录，可点击上方“手动录入价格”添加</Text>
          ) : (
            recent.slice(0, 30).map((p, idx) => (
              <View key={`${p.id || p.ts}-${idx}`} style={styles.recordRow}>
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text style={styles.recordPrice}>{formatPrice(p.price, dec)} {item.unit}</Text>
                  {p.note ? <Text style={styles.recordNote} numberOfLines={2}>{p.note}</Text> : null}
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <View style={[styles.sourceTag, p.source === 'manual' && { backgroundColor: '#E6F6EE' }]}>
                    <Text style={styles.sourceTagText}>{sourceLabel(p.source, item.source_type)}</Text>
                  </View>
                  <Text style={styles.recordTime}>{formatDateTime(p.ts)}</Text>
                </View>
              </View>
            ))
          )}
        </View>
      </ScrollView>

      {/* 录入弹窗 */}
      <Modal visible={entryOpen} transparent animationType="slide">
        <View style={styles.modalMask}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{batchMode ? '批量导入价格记录' : '手动录入价格'}</Text>
            <Text style={styles.mutedText}>
              {batchMode
                ? '每行一条，支持两种格式：\n1) 2026-12-01 765.5 备注(如:95新闲鱼成交价)\n2) 765.5 备注（按录入先后顺序排列）'
                : '适合记录闲鱼实际成交/挂牌价、线下金店当日牌价等。'}
            </Text>
            <TextInput
              value={priceInput}
              onChangeText={setPriceInput}
              keyboardType={batchMode ? 'default' : 'numeric'}
              multiline={batchMode}
              numberOfLines={batchMode ? 5 : 1}
              placeholder={batchMode ? '2026-12-01 7680 95新箱说全\n2026-12-10 7599 95新仅裸机' : `输入价格（${item.unit}）`}
              style={[styles.input, { marginTop: 12 }, batchMode && { height: 110, textAlignVertical: 'top' }]}
            />
            {!batchMode && (
              <>
                <TextInput
                  value={dateInput}
                  onChangeText={setDateInput}
                  placeholder="日期（可选，默认现在）格式：2026-12-20"
                  style={[styles.input, { marginTop: 10 }]}
                />
                <TextInput
                  value={noteInput}
                  onChangeText={setNoteInput}
                  placeholder="备注（可选，如：闲鱼个人卖家 95新 箱说全）"
                  style={[styles.input, { marginTop: 10 }]}
                />
              </>
            )}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
              <TouchableOpacity style={styles.modalBtn} onPress={() => setEntryOpen(false)}>
                <Text style={styles.modalBtnText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalBtn, { backgroundColor: theme.primary }]} onPress={handleAddPrice} disabled={busy}>
                <Text style={[styles.modalBtnText, { color: '#fff' }]}>确认录入</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {toast && (
        <View style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      )}
    </>
  );
  if (embedded) {
    return <View style={{ flex: 1, backgroundColor: theme.bg }}>{body}</View>;
  }
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      {body}
    </SafeAreaView>
  );
}

function StatCell({ label, value, color, sub }: { label: string; value: string; color?: string; sub?: string }) {
  return (
    <View style={styles.statCell}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={[styles.statValue, color ? { color } : null]}>{value}</Text>
      {sub ? <Text style={styles.statSub}>{sub}</Text> : null}
    </View>
  );
}

function QuoteCell({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={styles.quoteCell}>
      <Text style={styles.quoteCellLabel}>{label}</Text>
      <Text style={[styles.quoteCellVal, color ? { color } : null]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  topBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  backText: { fontSize: 16, color: theme.primary, fontWeight: '700' },
  topTitle: { flex: 1, fontSize: 15, fontWeight: '700', color: theme.text },
  topAction: { paddingHorizontal: 8, paddingVertical: 4 },
  topActionText: { fontSize: 13, color: theme.primary, fontWeight: '600' },
  embedBar: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 8, paddingHorizontal: 2 },
  embedTitle: { flex: 1, fontSize: 13, fontWeight: '700', color: theme.text },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: theme.border },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 5 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  badgeGray: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 5, backgroundColor: '#F1F3F8' },
  badgeGrayText: { fontSize: 10, color: theme.subtext },
  heroPriceRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  heroPrice: { fontSize: 32, fontWeight: '800', color: theme.text, fontVariant: ['tabular-nums'] },
  heroUnit: { fontSize: 13, fontWeight: '500', color: theme.subtext },
  heroSub: { fontSize: 12, color: theme.subtext, marginTop: 6 },
  bigTrendPill: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  bigTrendText: { fontSize: 14, fontWeight: '800' },
  infoStrip: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  goldPill: { backgroundColor: theme.goldBg, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
  goldPillText: { fontSize: 11, fontWeight: '700', color: '#92600A' },
  chartHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  cardTitle: { fontSize: 15, fontWeight: '700', color: theme.text, marginBottom: 6 },
  modeSwitch: { flexDirection: 'row', backgroundColor: '#EEF1F6', borderRadius: 8, padding: 2 },
  modeBtn: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6 },
  modeBtnActive: { backgroundColor: '#fff', elevation: 1 },
  modeText: { fontSize: 11, fontWeight: '600', color: theme.subtext },
  modeTextActive: { color: theme.primary, fontWeight: '800' },
  quoteMainRow: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 10, marginBottom: 8 },
  quotePrice: { fontSize: 26, fontWeight: '800', fontVariant: ['tabular-nums'] },
  quoteChange: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  quoteGrid: { flexDirection: 'row', backgroundColor: '#F8FAFF', borderRadius: 10, paddingVertical: 8, marginBottom: 6, borderWidth: 1, borderColor: '#E3EAFB' },
  quoteCell: { flex: 1, alignItems: 'center' },
  quoteCellLabel: { fontSize: 10, color: theme.subtext, marginBottom: 2 },
  quoteCellVal: { fontSize: 13, fontWeight: '700', color: theme.text, fontVariant: ['tabular-nums'] },
  intradayNote: { fontSize: 10, color: theme.muted, textAlign: 'center', lineHeight: 15, marginTop: 6 },
  noIntradayText: { fontSize: 12, color: theme.subtext, textAlign: 'center', paddingVertical: 18 },
  klineNote: { fontSize: 10, color: theme.muted, marginTop: 6, lineHeight: 15 },
  toggleChip: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 12, backgroundColor: '#F1F3F8' },
  toggleChipText: { fontSize: 11, color: theme.subtext, fontWeight: '600' },
  rangeRow: { flexDirection: 'row', backgroundColor: '#F1F3F8', borderRadius: 10, padding: 3, marginBottom: 10 },
  rangeBtn: { flex: 1, paddingVertical: 6, alignItems: 'center', borderRadius: 8 },
  rangeBtnActive: { backgroundColor: '#fff', elevation: 1 },
  rangeText: { fontSize: 12, color: theme.subtext, fontWeight: '600' },
  rangeTextActive: { color: theme.primary, fontWeight: '700' },
  minMaxRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.border },
  coverageBox: { marginTop: 8, backgroundColor: '#F8FAFF', borderRadius: 8, padding: 8, borderWidth: 1, borderColor: '#E3EAFB' },
  coverageTitle: { fontSize: 10.5, fontWeight: '700', color: '#334E7A', lineHeight: 16 },
  coverageText: { fontSize: 10, color: theme.subtext, lineHeight: 15, marginTop: 3 },
  minMaxText: { fontSize: 11, color: theme.subtext },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 },
  statCell: { width: '25%', paddingVertical: 10, paddingRight: 6 },
  statLabel: { fontSize: 11, color: theme.subtext, marginBottom: 4 },
  statValue: { fontSize: 14, fontWeight: '700', color: theme.text, fontVariant: ['tabular-nums'] },
  statSub: { fontSize: 9, color: theme.muted, marginTop: 2 },
  actionRow: { flexDirection: 'row', gap: 10, marginBottom: 6 },
  actionBtn: { flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center', marginTop: 8 },
  actionBtnPrimaryText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  actionBtnOutline: { flex: 1, paddingVertical: 12, borderRadius: 12, alignItems: 'center', marginTop: 8, backgroundColor: '#fff', borderWidth: 1, borderColor: theme.primary },
  actionBtnText: { color: theme.primary, fontWeight: '700', fontSize: 14 },
  manualOnlyHint: { fontSize: 11, color: theme.subtext, marginTop: 2, marginBottom: 4, lineHeight: 16 },
  linkRow: { alignSelf: 'flex-start', marginBottom: 12, paddingVertical: 4 },
  linkText: { fontSize: 12, color: theme.primary, fontWeight: '600' },
  dirBtn: { flex: 1, paddingVertical: 9, borderRadius: 8, backgroundColor: '#F1F3F8', alignItems: 'center' },
  dirBtnActive: { backgroundColor: theme.primary },
  dirText: { fontSize: 11, color: theme.subtext, fontWeight: '600' },
  input: { borderWidth: 1, borderColor: theme.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: theme.text },
  mutedText: { fontSize: 12, color: theme.subtext, lineHeight: 18, marginTop: 4 },
  recordRow: { flexDirection: 'row', paddingVertical: 10, borderTopWidth: 1, borderTopColor: theme.border, alignItems: 'center' },
  recordPrice: { fontSize: 15, fontWeight: '700', color: theme.text },
  recordNote: { fontSize: 11, color: theme.subtext, marginTop: 3 },
  sourceTag: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: '#EDF2FF', marginBottom: 3 },
  sourceTagText: { fontSize: 10, color: theme.subtext, fontWeight: '600' },
  recordTime: { fontSize: 10, color: theme.muted },
  modalMask: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalCard: { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, paddingBottom: 36 },
  modalTitle: { fontSize: 17, fontWeight: '700', color: theme.text, marginBottom: 8 },
  modalBtn: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: '#F0F2F7' },
  modalBtnText: { fontSize: 14, fontWeight: '600', color: theme.text },
  toast: { position: 'absolute', top: 70, left: 24, right: 24, backgroundColor: 'rgba(27,42,74,0.94)', padding: 11, borderRadius: 10, alignItems: 'center' },
  toastText: { color: '#fff', fontSize: 12, textAlign: 'center' },
});
