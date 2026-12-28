import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../api';
import PriceChart, { ChartSeries } from '../components/PriceChart';
import { CATEGORY_LABELS, theme } from '../theme';
import { CompareSeries, OverviewSummary } from '../types';
import { formatPrice, formatSigned } from '../utils';
import { useStore } from '../store';

const RANGES = [
  { label: '30天', days: 30 },
  { label: '90天', days: 90 },
  { label: '180天', days: 180 },
  { label: '全部', days: 0 },
];

export default function CompareScreen() {
  const { compareIds, setCompareIds, navigate, setTab } = useStore();
  const [allItems, setAllItems] = useState<OverviewSummary[]>([]);
  const [days, setDays] = useState(90);
  const [mode, setMode] = useState<'price' | 'percent'>('price');
  const [data, setData] = useState<CompareSeries[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api.overview(30).then((r) => setAllItems(r.summaries)).catch(() => {});
  }, []);

  useEffect(() => {
    if (compareIds.length === 0) {
      setData([]);
      return;
    }
    setLoading(true);
    api
      .compare(compareIds, days)
      .then((r) => setData(r.series))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [compareIds, days]);

  // 按品类配色，增强辨识度
  const colorOf = (itemId: number, idx: number) => {
    const s = data.find((d) => d.item.id === itemId);
    return s?.item.params?.color || theme.palette[idx % theme.palette.length];
  };

  const chartSeries: ChartSeries[] = useMemo(() => {
    return data.map((s, idx) => {
      const base = s.daily.length > 0 ? s.daily[0].price : 1;
      return {
        label: s.item.name,
        color: colorOf(s.item.id, idx),
        points: s.daily.map((d) => ({
          ts: d.ts,
          value: mode === 'price' ? d.price : ((d.price - base) / base) * 100,
        })),
      };
    });
  }, [data, mode]);

  // 快捷组合
  const applyPreset = (type: string) => {
    const byCat = (c: string) => allItems.filter((x) => x.item.category === c).map((x) => x.item.id);
    if (type === 'phone') {
      const ids = [...byCat('phone_new'), ...byCat('phone_used')];
      setCompareIds(ids.slice(0, 6));
    } else if (type === 'gold') {
      const ids = [...byCat('gold_spot'), ...byCat('gold_bar'), ...byCat('gold_jewelry')];
      setCompareIds(ids.slice(0, 6));
    }
  };

  const toggleId = (id: number) => {
    setCompareIds(compareIds.includes(id) ? compareIds.filter((x) => x !== id) : [...compareIds, id]);
  };

  // 交叉维度洞察：保值率和金饰溢价
  const insights = useMemo(() => {
    const out: string[] = [];
    if (data.length < 2) return out;
    const phoneNew = data.filter((d) => d.item.category === 'phone_new');
    const phoneUsed = data.filter((d) => d.item.category === 'phone_used');
    for (const n of phoneNew) {
      for (const u of phoneUsed) {
        const np = n.stats.current;
        const up = u.stats.current;
        if (np && up && np > 0) {
          const ratio = (up / np) * 100;
          out.push(`【保值率】「${u.item.name}」现价是「${n.item.name}」的 ${ratio.toFixed(1)}%，二手比新机便宜 ¥${formatPrice(np - up)}。`);
        }
      }
    }
    const spots = data.filter((d) => d.item.category === 'gold_spot');
    const bars = data.filter((d) => d.item.category === 'gold_bar');
    const jewels = data.filter((d) => d.item.category === 'gold_jewelry');
    const spotP = spots[0]?.stats.current;
    for (const j of jewels) {
      const jp = j.stats.current;
      if (jp) {
        const ref = spotP || bars[0]?.stats.current;
        if (ref) {
          const diff = jp - ref;
          out.push(`【金价溢价】「${j.item.name}」比${spotP ? '基础金价' : '金条'}贵 ${diff.toFixed(2)} 元/克（+${((diff / ref) * 100).toFixed(2)}%）。按 30g 手镯算多花约 ¥${formatPrice(diff * 30, 0)}。`);
        }
      }
    }
    for (const b of bars) {
      const bp = b.stats.current;
      if (bp && spotP) {
        const diff = bp - spotP;
        out.push(`【金条溢价】「${b.item.name}」较基础金价每克高 ${diff.toFixed(2)} 元（+${((diff / spotP) * 100).toFixed(2)}%）。`);
      }
    }
    return out;
  }, [data]);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.title}>多维价格对比</Text>
        <Text style={styles.subtitle}>同价位看绝对值，跨品类切换“涨跌幅”归一化对比</Text>
      </View>

      <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 110 }}>
        {/* 快捷组合与已选标签 */}
        <View style={styles.card}>
          <Text style={styles.sectionLabel}>快捷对比组合</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <TouchableOpacity style={styles.presetChip} onPress={() => applyPreset('phone')}>
              <Text style={styles.presetText}>手机 新机 vs 二手</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.presetChip} onPress={() => applyPreset('gold')}>
              <Text style={styles.presetText}>基础金价 vs 金条 vs 首饰金</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.sectionLabel}>选择要对比的物品（已选 {compareIds.length}/10）</Text>
          <View style={styles.itemPickWrap}>
            {allItems.map((s) => {
              const selected = compareIds.includes(s.item.id);
              return (
                <TouchableOpacity
                  key={s.item.id}
                  onPress={() => toggleId(s.item.id)}
                  style={[styles.pickChip, selected && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                >
                  <Text style={[styles.pickChipText, selected && { color: '#fff' }]} numberOfLines={1}>
                    {s.item.name}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {compareIds.length < 2 && (
          <View style={styles.card}>
            <Text style={styles.emptyText}>请至少选择 2 个物品进行对比。也可以先去首页点击右上角“对比”批量勾选。</Text>
            <TouchableOpacity onPress={() => setTab('home')}>
              <Text style={styles.linkText}>去首页挑选物品 →</Text>
            </TouchableOpacity>
          </View>
        )}

        {compareIds.length >= 2 && (
          <>
            <View style={styles.card}>
              <View style={styles.controlsRow}>
                <View style={styles.segment}>
                  <TouchableOpacity onPress={() => setMode('price')} style={[styles.segBtn, mode === 'price' && styles.segBtnActive]}>
                    <Text style={[styles.segText, mode === 'price' && styles.segTextActive]}>绝对价格</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setMode('percent')} style={[styles.segBtn, mode === 'percent' && styles.segBtnActive]}>
                    <Text style={[styles.segText, mode === 'percent' && styles.segTextActive]}>归一化涨跌幅</Text>
                  </TouchableOpacity>
                </View>
                <View style={styles.rangeGroup}>
                  {RANGES.map((r) => (
                    <TouchableOpacity key={r.days} onPress={() => setDays(r.days)} style={[styles.rBtn, days === r.days && styles.rBtnActive]}>
                      <Text style={[styles.rText, days === r.days && { color: theme.primary }]}>{r.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {mode === 'price' && data.length > 1 && new Set(data.map((d) => d.item.unit)).size > 1 && (
                <View style={styles.warnBox}>
                  <Text style={styles.warnText}>当前选中物品单位不同，绝对价格仅供参考形状，建议切换“归一化涨跌幅”对比走势强弱。</Text>
                </View>
              )}

              {loading ? (
                <ActivityIndicator style={{ marginVertical: 50 }} color={theme.primary} />
              ) : (
                <PriceChart
                  series={chartSeries}
                  height={260}
                  unit=""
                  suffix={mode === 'percent' ? '%' : ''}
                  showGradient={false}
                  decimals={mode === 'price' ? undefined : 2}
                />
              )}
            </View>

            {/* 交叉维度结论 */}
            {insights.length > 0 && (
              <View style={[styles.card, { backgroundColor: theme.goldBg, borderColor: '#F0E0B8' }]}>
                <Text style={[styles.cardTitle, { color: '#7A5814' }]}>交叉维度洞察</Text>
                {insights.map((txt, i) => (
                  <Text key={i} style={styles.insightText}>
                    {txt}
                  </Text>
                ))}
              </View>
            )}

            {/* 多维指标对比表 */}
            <View style={styles.card}>
              <Text style={styles.cardTitle}>关键指标横向对比</Text>
              <View style={styles.tableHeader}>
                <Text style={[styles.th, { flex: 2.2 }]}>物品</Text>
                <Text style={[styles.th, styles.num]}>现价</Text>
                <Text style={[styles.th, styles.num]}>涨跌%</Text>
                <Text style={[styles.th, styles.num]}>均价</Text>
                <Text style={[styles.th, styles.num]}>波动率</Text>
              </View>
              {data.map((s, idx) => {
                const c = colorOf(s.item.id, idx);
                const minP = s.daily.length ? Math.min(...s.daily.map((d) => d.price)) : 0;
                const maxP = s.daily.length ? Math.max(...s.daily.map((d) => d.price)) : 0;
                return (
                  <TouchableOpacity
                    key={s.item.id}
                    onPress={() => navigate({ name: 'detail', id: s.item.id })}
                    style={styles.tableRow}
                  >
                    <View style={{ flex: 2.2, flexDirection: 'row', alignItems: 'center', gap: 5, paddingRight: 4 }}>
                      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c }} />
                      <Text style={styles.tdName} numberOfLines={2}>
                        {s.item.name}
                      </Text>
                    </View>
                    <Text style={[styles.td, styles.num]}>{formatPrice(s.stats.current)}</Text>
                    <Text
                      style={[
                        styles.td,
                        styles.num,
                        { color: (s.stats.change_pct ?? 0) > 0 ? theme.up : (s.stats.change_pct ?? 0) < 0 ? theme.down : theme.flat, fontWeight: '700' },
                      ]}
                    >
                      {formatSigned(s.stats.change_pct, '%')}
                    </Text>
                    <Text style={[styles.td, styles.num]}>{formatPrice(s.stats.avg)}</Text>
                    <Text style={[styles.td, styles.num]}>{s.stats.volatility_pct != null ? `${s.stats.volatility_pct}%` : '--'}</Text>
                  </TouchableOpacity>
                );
              })}
              <Text style={styles.footNote}>点任意一行可进入该物品详情。当前表头中「涨跌%」与「均价」均按所选时间区间统计。</Text>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6 },
  title: { fontSize: 24, fontWeight: '800', color: theme.text },
  subtitle: { fontSize: 12, color: theme.subtext, marginTop: 3 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: theme.border },
  cardTitle: { fontSize: 15, fontWeight: '700', color: theme.text, marginBottom: 10 },
  sectionLabel: { fontSize: 12, color: theme.subtext, fontWeight: '600', marginBottom: 6 },
  presetChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8, backgroundColor: theme.goldBg, borderWidth: 1, borderColor: '#F0E0B8' },
  presetText: { fontSize: 12, color: '#92600A', fontWeight: '700' },
  itemPickWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pickChip: { maxWidth: '47%', paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, backgroundColor: '#F1F3F8', borderWidth: 1, borderColor: 'transparent' },
  pickChipText: { fontSize: 11, color: theme.text, fontWeight: '600' },
  emptyText: { fontSize: 13, color: theme.subtext, lineHeight: 20 },
  linkText: { fontSize: 13, color: theme.primary, fontWeight: '700', marginTop: 10 },
  controlsRow: { gap: 8, marginBottom: 8 },
  segment: { flexDirection: 'row', backgroundColor: '#F1F3F8', borderRadius: 10, padding: 3 },
  segBtn: { flex: 1, paddingVertical: 7, alignItems: 'center', borderRadius: 8 },
  segBtnActive: { backgroundColor: '#fff' },
  segText: { fontSize: 13, color: theme.subtext, fontWeight: '600' },
  segTextActive: { color: theme.primary, fontWeight: '700' },
  rangeGroup: { flexDirection: 'row', justifyContent: 'space-between', backgroundColor: '#F1F3F8', borderRadius: 10, padding: 3 },
  rBtn: { flex: 1, paddingVertical: 6, alignItems: 'center', borderRadius: 8 },
  rBtnActive: { backgroundColor: '#fff' },
  rText: { fontSize: 12, color: theme.subtext, fontWeight: '600' },
  warnBox: { backgroundColor: '#FDECEC', borderRadius: 8, padding: 8, marginBottom: 6 },
  warnText: { fontSize: 11, color: theme.up },
  insightText: { fontSize: 12, color: '#6B4B10', lineHeight: 20, marginBottom: 6 },
  tableHeader: { flexDirection: 'row', paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: theme.border },
  th: { fontSize: 11, color: theme.muted, fontWeight: '700' },
  tableRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F3F5F9' },
  tdName: { fontSize: 11, color: theme.text, fontWeight: '600' },
  td: { fontSize: 11, color: theme.text, fontVariant: ['tabular-nums'] },
  num: { flex: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  footNote: { fontSize: 10, color: theme.muted, marginTop: 8, lineHeight: 15 },
});
