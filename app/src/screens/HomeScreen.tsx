import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../api';
import Sparkline from '../components/Sparkline';
import { theme } from '../theme';
import { ProductListEntry } from '../types';
import { formatPrice } from '../utils';
import { useStore } from '../store';

const FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'phone', label: '手机' },
  { key: 'gold', label: '黄金' },
  { key: 'general', label: '其他商品' },
];

const KIND_LABELS: Record<string, string> = { phone: '手机', gold: '黄金', general: '商品' };

function fmtBriefPrice(b?: { min_price: number | null; max_price: number | null }) {
  if (!b || b.min_price == null) return '待录入';
  if (b.max_price != null && b.max_price !== b.min_price) {
    return `¥${formatPrice(b.min_price, b.min_price < 1000 ? 1 : 0)}~${formatPrice(b.max_price, b.max_price < 1000 ? 1 : 0)}`;
  }
  return `¥${formatPrice(b.min_price, b.min_price < 1000 ? 1 : 0)}`;
}

export default function HomeScreen() {
  const { navigate, compareIds, toggleCompare, setCompareIds, setTab, dataVersion } = useStore();
  const [filter, setFilter] = useState('all');
  const [rangeDays] = useState(30);
  const [entries, setEntries] = useState<ProductListEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [storageStat, setStorageStat] = useState<{ total_points: number; total_bytes: number } | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const load = useCallback(async () => {
    try {
      const res = await api.products(rangeDays);
      setEntries(res.products);
      setError(null);
    } catch (e: any) {
      setError(e.message || '本地数据读取失败');
    } finally {
      setLoading(false);
    }
  }, [rangeDays]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load, dataVersion]);

  useEffect(() => {
    api
      .storageStats()
      .then((r) => setStorageStat({ total_points: r.total_points, total_bytes: r.total_bytes }))
      .catch(() => {});
  }, [dataVersion]);

  const onPullRefresh = async () => {
    setRefreshing(true);
    try {
      const r = await api.refreshAll();
      await load();
      showToast(
        r.total > 0
          ? `实时抓取完成：${r.ok_count}/${r.total} 项更新成功（京东/淘宝需进详情页手动刷新）`
          : '列表已刷新（京东/淘宝仅支持进详情页手动点击抓取）'
      );
    } catch (e: any) {
      showToast(e.message || '抓取失败');
    } finally {
      setRefreshing(false);
    }
  };

  const goldEntry = entries.find((e) => e.product.kind === 'gold');
  const normalEntries = entries.filter((e) => {
    if (e.product.kind === 'gold') return filter === 'gold' && false; // 黄金只在专区展示
    if (filter === 'all') return true;
    return e.product.kind === filter;
  });
  const showGoldSection = goldEntry && (filter === 'all' || filter === 'gold');

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      {/* 顶栏 */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>价格跟踪</Text>
          <Text style={styles.subtitle}>
            本机独立运行 · 数据仅存本机 · 红涨绿跌 · 下拉刷新行情
            {storageStat
              ? ` · ${storageStat.total_points}条/${(storageStat.total_bytes / 1024 / 1024).toFixed(2)}MB`
              : ''}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.headerBtn, selectMode && { backgroundColor: theme.primary }]}
          onPress={() => {
            setSelectMode(!selectMode);
            if (selectMode) setCompareIds([]);
          }}
        >
          <Text style={[styles.headerBtnText, selectMode && { color: '#fff' }]}>{selectMode ? '退出' : '对比'}</Text>
        </TouchableOpacity>
      </View>

      {/* 类型筛选 */}
      <ScrollView horizontal style={styles.catScroll} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.catBar}>
        {FILTERS.map((c) => {
          const active = filter === c.key;
          return (
            <TouchableOpacity key={c.key} onPress={() => setFilter(c.key)} style={[styles.catChip, active && styles.catChipActive]}>
              <Text style={[styles.catText, active && styles.catTextActive]}>{c.label}</Text>
            </TouchableOpacity>
          );
        })}
        <View style={{ flex: 1 }} />
        <TouchableOpacity style={styles.topAddChip} onPress={() => setTab('add')}>
          <Text style={styles.topAddText}>+ 添加商品</Text>
        </TouchableOpacity>
      </ScrollView>

      <ScrollView
        contentContainerStyle={{ padding: 14, paddingBottom: 130 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} colors={[theme.primary]} />}
      >
        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorTitle}>数据读取失败</Text>
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity style={{ marginTop: 10 }} onPress={load}>
              <Text style={styles.linkText}>重试</Text>
            </TouchableOpacity>
          </View>
        )}

        {loading && !entries.length && !error && <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 40 }} />}

        {/* 黄金独立专区 */}
        {showGoldSection && goldEntry && (
          <View style={styles.goldZoneCard}>
            <TouchableOpacity activeOpacity={0.85} onPress={() => navigate({ name: 'product', id: goldEntry.product.id, role: 'base' })}>
              <View style={styles.goldZoneHeader}>
                <View style={styles.goldIconWrap}>
                  <Text style={{ color: '#fff', fontSize: 13, fontWeight: '800' }}>金</Text>
                </View>
                <Text style={styles.goldZoneTitle}>{goldEntry.product.name}（独立专区）</Text>
                <Text style={styles.goldZoneHint}>默认进入基础金价 ›</Text>
              </View>

              {(() => {
                const baseBrief = goldEntry.roles['base'];
                const p = goldEntry.primary;
                const change = p?.change_7d_pct ?? null;
                const tc = change != null && change > 0 ? theme.up : change != null && change < 0 ? theme.down : theme.subtext;
                return (
                  <>
                    <View style={styles.goldMainRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.goldSubLabel}>基础金价（{baseBrief?.count || 0} 个品种）</Text>
                        <Text style={styles.goldBigPrice}>
                          {p?.latest ? `¥${formatPrice(p.latest.price, 2)}` : '待采集'}
                          <Text style={styles.goldUnit}> 元/克</Text>
                        </Text>
                        {change != null && (
                          <Text style={[styles.goldChange, { color: tc }]}>
                            7日 {change > 0 ? '+' : ''}{change.toFixed(2)}%
                          </Text>
                        )}
                      </View>
                      {p && <Sparkline data={p.spark} color="#B7791F" width={104} height={48} />}
                    </View>
                    <View style={styles.goldSubGrid}>
                      <TouchableOpacity
                        style={styles.goldSubCell}
                        onPress={() => navigate({ name: 'product', id: goldEntry.product.id, role: 'jewelry' })}
                      >
                        <Text style={styles.goldCellLabel}>首饰金价格</Text>
                        <Text style={styles.goldCellVal}>{fmtBriefPrice(goldEntry.roles['jewelry'])}</Text>
                        <Text style={styles.goldCellLink}>跳转品牌金饰 ›</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.goldSubCell, { borderLeftWidth: 1, borderLeftColor: '#EDD9A3' }]}
                        onPress={() => navigate({ name: 'product', id: goldEntry.product.id, role: 'bar' })}
                      >
                        <Text style={styles.goldCellLabel}>金条价格</Text>
                        <Text style={styles.goldCellVal}>{fmtBriefPrice(goldEntry.roles['bar'])}</Text>
                        <Text style={styles.goldCellLink}>查看银行金条 ›</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                );
              })()}
            </TouchableOpacity>
          </View>
        )}

        {/* 商品列表标题 */}
        {filter !== 'gold' && (
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>商品列表</Text>
            <Text style={styles.sectionCount}>{normalEntries.length} 个商品</Text>
          </View>
        )}

        {!loading && !error && filter !== 'gold' && normalEntries.length === 0 && (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>还没有跟踪的商品</Text>
            <TouchableOpacity style={styles.primaryBtn} onPress={() => setTab('add')}>
              <Text style={styles.primaryBtnText}>+ 添加商品</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* 商品列表卡片 */}
        {filter !== 'gold' && normalEntries.map((e) => {
          const p = e.primary;
          const price = p?.latest?.price ?? null;
          const change = p?.change_7d_pct ?? null;
          const tc = change != null && change > 0 ? theme.up : change != null && change < 0 ? theme.down : theme.flat;
          const sparkColor = change != null && change > 0 ? theme.up : change != null && change < 0 ? theme.down : theme.primary;
          const isPhone = e.product.kind === 'phone';
          const targetItem = p?.item || null;
          const selected = targetItem ? compareIds.includes(targetItem.id) : false;

          return (
            <TouchableOpacity
              key={e.product.id}
              activeOpacity={0.85}
              style={[styles.card, selected && { borderColor: theme.accent, borderWidth: 2 }]}
              onPress={() => {
                if (selectMode && targetItem) toggleCompare(targetItem.id);
                else navigate({ name: 'product', id: e.product.id });
              }}
              onLongPress={() => targetItem && toggleCompare(targetItem.id)}
            >
              <View style={styles.cardBody}>
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <View style={styles.badgeRow}>
                    <View style={styles.kindBadge}>
                      <Text style={styles.kindBadgeText}>{KIND_LABELS[e.product.kind] || '商品'}</Text>
                    </View>
                    {isPhone && (
                      <Text style={styles.roleLabel}>
                        {(p?.item.role === 'used' ? '二手' : '全新')}价格
                      </Text>
                    )}
                    {p?.stats_range?.target_hit && (
                      <View style={[styles.sourceBadge, { backgroundColor: theme.upBg }]}>
                        <Text style={[styles.sourceBadgeText, { color: theme.up, fontWeight: '700' }]}>已触发目标价</Text>
                      </View>
                    )}
                  </View>
                  <Text style={styles.itemName} numberOfLines={1}>{e.product.name}</Text>
                  <View style={styles.priceRow}>
                    <Text style={styles.price}>
                      {price != null ? formatPrice(price) : '待录入'}
                      {price != null && <Text style={styles.unit}> {p?.item.unit || '元'}</Text>}
                    </Text>
                    {change != null && (
                      <View style={[styles.changePill, { backgroundColor: change > 0 ? theme.upBg : change < 0 ? theme.downBg : theme.flatBg }]}>
                        <Text style={[styles.changePillText, { color: tc }]}>
                          7日 {change > 0 ? '+' : ''}{change.toFixed(2)}%
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
                <View style={{ alignItems: 'flex-end', justifyContent: 'center' }}>
                  {selectMode && (
                    <View style={[styles.checkbox, selected && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
                      {selected && <Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>✓</Text>}
                    </View>
                  )}
                  {p && <Sparkline data={p.spark} color={sparkColor} width={96} height={44} />}
                  <Text style={styles.sparkLabel}>{rangeDays}日走势</Text>
                </View>
              </View>

              {/* 底部快捷跳转条 */}
              {isPhone ? (
                <View style={styles.quickBar}>
                  <TouchableOpacity
                    style={styles.quickCell}
                    onPress={() => navigate({ name: 'product', id: e.product.id, role: 'new' })}
                  >
                    <Text style={styles.quickLabel}>
                      全新价格{e.roles['new']?.count ? ` · ${e.roles['new'].count}个链接` : ''}
                    </Text>
                    <Text style={styles.quickVal}>{fmtBriefPrice(e.roles['new'])}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.quickCell, styles.quickCellBorder]}
                    onPress={() => navigate({ name: 'product', id: e.product.id, role: 'used' })}
                  >
                    <Text style={[styles.quickLabel, { color: '#15803D' }]}>二手价格</Text>
                    <Text style={[styles.quickVal, { color: '#15803D' }]}>{fmtBriefPrice(e.roles['used'])} ›</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.generalFoot}>
                  <Text style={styles.subInfo}>
                    {(() => {
                      const brief = e.roles['default'] || e.roles['new'];
                      if (brief && brief.count > 1) return `${brief.count} 个链接比价 · ${fmtBriefPrice(brief)}`;
                      if (p?.stats_range?.low_percentile != null) return `当前低于历史 ${p.stats_range.low_percentile}% 的价格`;
                      return '点击查看走势详情';
                    })()}
                  </Text>
                  <Text style={styles.linkText}>比价详情 ›</Text>
                </View>
              )}
            </TouchableOpacity>
          );
        })}

        <TouchableOpacity style={styles.bottomAddBtn} onPress={() => setTab('add')}>
          <Text style={styles.bottomAddText}>+ 添加新商品</Text>
        </TouchableOpacity>
      </ScrollView>

      {selectMode && (
        <View style={styles.bottomCompareBar}>
          <Text style={styles.bottomCompareText}>已选 {compareIds.length} 个价格项（至少选2个）</Text>
          <TouchableOpacity
            disabled={compareIds.length < 2}
            style={[styles.primaryBtn, { marginTop: 0, opacity: compareIds.length >= 2 ? 1 : 0.4 }]}
            onPress={() => {
              setSelectMode(false);
              setTab('compare');
            }}
          >
            <Text style={styles.primaryBtnText}>开始多维对比 →</Text>
          </TouchableOpacity>
        </View>
      )}

      {toast && (
        <View style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10, gap: 8 },
  title: { fontSize: 24, fontWeight: '800', color: theme.text, letterSpacing: 0.5 },
  subtitle: { fontSize: 11, color: theme.subtext, marginTop: 3 },
  headerBtn: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, backgroundColor: '#E9EDF5' },
  headerBtnText: { fontSize: 12, fontWeight: '600', color: theme.text },
  catScroll: { height: 46, marginBottom: 4 },
  catBar: { paddingHorizontal: 14, alignItems: 'center', flexDirection: 'row' },
  catChip: { paddingHorizontal: 13, height: 34, borderRadius: 17, backgroundColor: '#E8ECF4', marginRight: 8, alignItems: 'center', justifyContent: 'center' },
  catChipActive: { backgroundColor: theme.primary },
  catText: { fontSize: 12, lineHeight: 20, color: theme.subtext, fontWeight: '600' },
  catTextActive: { color: '#fff' },
  topAddChip: { height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: theme.primary, alignItems: 'center', justifyContent: 'center' },
  topAddText: { fontSize: 12, color: '#fff', fontWeight: '700' },
  infoBanner: { backgroundColor: theme.goldBg, borderRadius: 12, padding: 11, marginBottom: 12, borderWidth: 1, borderColor: '#F0E0B8' },
  infoBannerText: { fontSize: 11, color: '#7A5814', lineHeight: 17 },
  linkText: { fontSize: 12, color: theme.accent, fontWeight: '700' },
  goldZoneCard: {
    backgroundColor: '#FFF9E8',
    borderRadius: 18,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1.5,
    borderColor: '#E7C66A',
    elevation: 3,
    shadowColor: '#B7791F',
    shadowOpacity: 0.12,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
  },
  goldZoneHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  goldIconWrap: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#C8962B', alignItems: 'center', justifyContent: 'center' },
  goldZoneTitle: { flex: 1, fontSize: 17, fontWeight: '800', color: '#6E4A07' },
  goldZoneHint: { fontSize: 11, color: '#9A7222', fontWeight: '600' },
  goldMainRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 },
  goldSubLabel: { fontSize: 12, fontWeight: '700', color: '#8A6216' },
  goldBigPrice: { fontSize: 28, fontWeight: '800', color: '#5C3D05', marginTop: 4, fontVariant: ['tabular-nums'] },
  goldUnit: { fontSize: 12, fontWeight: '600', color: '#9A7222' },
  goldChange: { fontSize: 12, fontWeight: '700', marginTop: 4 },
  goldSubGrid: { flexDirection: 'row', backgroundColor: '#FFFDF7', borderRadius: 12, borderWidth: 1, borderColor: '#F1DFAC', paddingVertical: 10 },
  goldSubCell: { flex: 1, paddingHorizontal: 12 },
  goldCellLabel: { fontSize: 11, color: '#8A6216', fontWeight: '600' },
  goldCellVal: { fontSize: 15, fontWeight: '800', color: '#5C3D05', marginTop: 4 },
  goldCellLink: { fontSize: 11, color: '#B7791F', fontWeight: '700', marginTop: 4 },
  sectionHeader: { flexDirection: 'row', alignItems: 'baseline', paddingHorizontal: 2, marginBottom: 10, gap: 8 },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: theme.text },
  sectionCount: { fontSize: 12, color: theme.subtext },
  card: {
    backgroundColor: theme.card,
    borderRadius: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: theme.border,
    overflow: 'hidden',
    elevation: 1,
  },
  cardBody: { flexDirection: 'row', alignItems: 'center', padding: 14 },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  kindBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5, backgroundColor: '#E8F0FE' },
  kindBadgeText: { fontSize: 10, fontWeight: '700', color: '#2B6CB0' },
  roleLabel: { fontSize: 11, color: theme.subtext, fontWeight: '600' },
  sourceBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 },
  sourceBadgeText: { fontSize: 10, color: theme.subtext },
  itemName: { fontSize: 16, fontWeight: '800', color: theme.text, marginBottom: 8 },
  priceRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  price: { fontSize: 24, fontWeight: '800', color: theme.text, fontVariant: ['tabular-nums'] },
  unit: { fontSize: 12, fontWeight: '500', color: theme.subtext },
  changePill: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6 },
  changePillText: { fontSize: 11, fontWeight: '700' },
  sparkLabel: { fontSize: 10, fontWeight: '600', color: theme.subtext, marginTop: 4 },
  quickBar: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: '#FAFBFD' },
  quickCell: { flex: 1, paddingVertical: 10, paddingHorizontal: 14 },
  quickCellBorder: { borderLeftWidth: 1, borderLeftColor: theme.border },
  quickLabel: { fontSize: 11, color: theme.subtext, fontWeight: '600' },
  quickVal: { fontSize: 14, fontWeight: '800', color: theme.text, marginTop: 3 },
  generalFoot: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: theme.border, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: '#FAFBFD' },
  subInfo: { fontSize: 11, color: theme.subtext },
  checkbox: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: theme.muted, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  bottomAddBtn: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: theme.primary,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
    backgroundColor: '#FFFFFF',
  },
  bottomAddText: { fontSize: 14, fontWeight: '700', color: theme.primary },
  errorBox: { backgroundColor: '#FFF', padding: 18, borderRadius: 14, marginTop: 12, alignItems: 'center', borderWidth: 1, borderColor: '#F8C5C5' },
  errorTitle: { fontSize: 16, fontWeight: '700', color: theme.up, marginBottom: 8 },
  errorText: { fontSize: 12, color: theme.subtext, textAlign: 'center', marginBottom: 4 },
  emptyBox: { alignItems: 'center', marginTop: 40, padding: 20 },
  emptyText: { color: theme.subtext, marginBottom: 14 },
  primaryBtn: { backgroundColor: theme.primary, paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, marginTop: 8 },
  primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  bottomCompareBar: {
    position: 'absolute',
    bottom: 68,
    left: 12,
    right: 12,
    backgroundColor: theme.primary,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    elevation: 6,
  },
  bottomCompareText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  toast: {
    position: 'absolute',
    top: 100,
    left: 30,
    right: 30,
    backgroundColor: 'rgba(27,42,74,0.94)',
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
  },
  toastText: { color: '#fff', fontSize: 12, textAlign: 'center' },
  modalMask: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  modalCard: { backgroundColor: '#fff', borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 17, fontWeight: '700', color: theme.text, marginBottom: 8 },
  modalDesc: { fontSize: 12, color: theme.subtext, lineHeight: 19, marginBottom: 12 },
  input: { borderWidth: 1, borderColor: theme.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: theme.text },
  modalBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: '#F0F2F7' },
  modalBtnText: { fontSize: 13, fontWeight: '600', color: theme.text },
});
