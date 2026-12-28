import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../api';
import { theme } from '../theme';
import { OverviewSummary, ProductDetailResponse } from '../types';
import { formatPrice } from '../utils';
import { useStore } from '../store';
import DetailScreen from './DetailScreen';

interface TabDef {
  key: string;
  label: string;
}

export default function ProductScreen({ id, initialRole }: { id: number; initialRole?: string }) {
  const { goBack, navigate, dataVersion, bumpDataVersion } = useStore();
  const [data, setData] = useState<ProductDetailResponse | null>(null);
  const [activeRole, setActiveRole] = useState<string>(initialRole || '');
  const [selectedByRole, setSelectedByRole] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [syncingReal, setSyncingReal] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const handleSyncRealGold = async () => {
    if (syncingReal) return;
    setSyncingReal(true);
    setSyncMsg('正在从上金所、金价网等公开源同步真实历史行情…');
    try {
      const res = await api.backfillRealGold();
      const total = res.items.reduce((s, x) => s + (x.count || 0), 0);
      setSyncMsg(res.ok ? `已同步完成：${res.items.length} 个品种、共 ${total} 个真实价格点（0 演示）` : `部分源同步异常：${res.errors.join('; ')}`);
      bumpDataVersion();
    } catch (e: any) {
      setSyncMsg(`同步失败：${e.message || '请检查手机网络连接'}`);
    } finally {
      setSyncingReal(false);
    }
  };

  const load = useCallback(async () => {
    try {
      const res = await api.productDetail(id);
      setData(res);
      setActiveRole((cur) => cur || initialRole || res.default_role);
      setRenameText(res.product.name);
      setErr(null);
    } catch (e: any) {
      setErr(e.message || '加载商品失败');
    } finally {
      setLoading(false);
    }
  }, [id, initialRole]);

  useEffect(() => {
    load();
  }, [load, dataVersion]);

  // 若指定了 initialRole，首次加载后同步一次
  useEffect(() => {
    if (initialRole) setActiveRole(initialRole);
  }, [initialRole]);

  const tabs: TabDef[] = useMemo(() => {
    if (!data) return [];
    const kind = data.product.kind;
    const rolesPresent = new Set(data.summaries.map((s) => s.item.role || 'default'));
    if (kind === 'gold') {
      return [
        { key: 'bar', label: '金条价格' },
        { key: 'jewelry', label: '首饰金价格' },
        { key: 'base', label: '基础金价' },
      ];
    }
    if (kind === 'phone') {
      return [
        { key: 'new', label: '全新价格' },
        { key: 'used', label: '二手价格' },
      ];
    }
    const list: TabDef[] = [{ key: 'default', label: '价格走势' }];
    if (rolesPresent.has('new')) list.push({ key: 'new', label: '全新价格' });
    if (rolesPresent.has('used')) list.push({ key: 'used', label: '二手价格' });
    return list.filter((t, idx, arr) => arr.findIndex((x) => x.key === t.key) === idx);
  }, [data]);

  const summariesByRole: Record<string, OverviewSummary[]> = useMemo(() => {
    const map: Record<string, OverviewSummary[]> = {};
    if (!data) return map;
    for (const s of data.summaries) {
      const r = s.item.role || 'default';
      if (!map[r]) map[r] = [];
      map[r].push(s);
    }
    return map;
  }, [data]);

  const currentRoleList = summariesByRole[activeRole] || [];
  const activeItemId =
    selectedByRole[activeRole] && currentRoleList.some((s) => s.item.id === selectedByRole[activeRole])
      ? selectedByRole[activeRole]
      : currentRoleList[0]?.item.id;

  const handleDeleteProduct = () => {
    if (!data) return;
    Alert.alert(
      '删除整个商品',
      `将删除「${data.product.name}」下的全部全新/二手/价格项及所有历史记录，确定删除？`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '全部删除',
          style: 'destructive',
          onPress: async () => {
            await api.deleteProduct(id);
            bumpDataVersion();
            goBack();
          },
        },
      ],
    );
  };

  const handleRename = async () => {
    if (!renameText.trim()) return;
    await api.updateProduct(id, { name: renameText.trim() });
    setRenameOpen(false);
    bumpDataVersion();
  };

  if (loading || (!data && !err)) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.topBar}>
          <TouchableOpacity onPress={goBack}>
            <Text style={styles.backText}>‹ 返回</Text>
          </TouchableOpacity>
        </View>
        <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 80 }} />
      </SafeAreaView>
    );
  }

  if (!data) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.topBar}>
          <TouchableOpacity onPress={goBack}>
            <Text style={styles.backText}>‹ 返回</Text>
          </TouchableOpacity>
        </View>
        <Text style={styles.errText}>{err || '商品不存在'}</Text>
      </SafeAreaView>
    );
  }

  const { product } = data;
  const isGold = product.kind === 'gold';
  const isPhone = product.kind === 'phone';

  const renderJumpBanner = () => {
    // 手机：全新页 -> 跳转二手价格；二手页 -> 返回全新
    if (isPhone && activeRole === 'new') {
      const usedList = summariesByRole['used'] || [];
      const prices = usedList.map((s) => s.latest?.price).filter((p): p is number => p != null);
      const minUsed = prices.length ? Math.min(...prices) : null;
      return (
        <TouchableOpacity
          style={styles.jumpCardUsed}
          activeOpacity={0.85}
          onPress={() => (usedList.length ? setActiveRole('used') : openAddForRole('used'))}
        >
          <View style={{ flex: 1 }}>
            <Text style={styles.jumpTitle}>二手价格（闲鱼行情/成交价）</Text>
            <Text style={styles.jumpSub}>
              {minUsed != null
                ? `${usedList.length} 个二手报价 · 最低约 ¥${formatPrice(minUsed)} 起`
                : '暂未添加二手价格，点击添加二手跟踪'}
            </Text>
          </View>
          <View style={[styles.jumpBtn, { backgroundColor: '#15803D' }]}>
            <Text style={styles.jumpBtnText}>{usedList.length ? '跳转二手 ›' : '+ 去添加'}</Text>
          </View>
        </TouchableOpacity>
      );
    }
    if (isPhone && activeRole === 'used') {
      const newList = summariesByRole['new'] || [];
      const prices = newList.map((s) => s.latest?.price).filter((p): p is number => p != null);
      return (
        <View style={styles.jumpRowBetween}>
          <TouchableOpacity onPress={() => setActiveRole('new')} style={styles.backRoleChip}>
            <Text style={styles.backRoleText}>‹ 返回全新价格{prices.length ? `（¥${formatPrice(prices[0])}）` : ''}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => openAddForRole('used')} style={styles.addSmallBtn}>
            <Text style={styles.addSmallText}>+ 二手渠道/成色</Text>
          </TouchableOpacity>
        </View>
      );
    }
    // 黄金：金条页 -> 跳转首饰金价格；首饰金页 -> 返回金条
    if (isGold && activeRole === 'bar') {
      const jewList = summariesByRole['jewelry'] || [];
      const prices = jewList.map((s) => s.latest?.price).filter((p): p is number => p != null);
      const minJew = prices.length ? Math.min(...prices) : null;
      const maxJew = prices.length ? Math.max(...prices) : null;
      return (
        <View>
          <TouchableOpacity
            style={styles.jumpCardGold}
            activeOpacity={0.85}
            onPress={() => (jewList.length ? setActiveRole('jewelry') : openAddForRole('jewelry'))}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.jumpTitle, { color: '#8A5A08' }]}>首饰金价格（品牌金饰）</Text>
              <Text style={[styles.jumpSub, { color: '#9C6F1A' }]}>
                {minJew != null
                  ? `${jewList.length} 个品牌 · 约 ¥${formatPrice(minJew)} ~ ${formatPrice(maxJew || minJew)}/克`
                  : '暂未添加首饰金品牌，点击添加'}
              </Text>
            </View>
            <View style={[styles.jumpBtn, { backgroundColor: '#B7791F' }]}>
              <Text style={styles.jumpBtnText}>{jewList.length ? '跳转首饰金 ›' : '+ 去添加'}</Text>
            </View>
          </TouchableOpacity>
          <View style={styles.jumpRowBetween}>
            <TouchableOpacity onPress={() => openAddForRole('bar')}>
              <Text style={styles.linkText}>+ 添加金条规格/银行渠道</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setActiveRole('base')}>
              <Text style={styles.linkText}>查看基础金价 ›</Text>
            </TouchableOpacity>
          </View>
        </View>
      );
    }
    if (isGold && activeRole === 'jewelry') {
      return (
        <View style={styles.jumpRowBetween}>
          <TouchableOpacity onPress={() => setActiveRole('bar')} style={styles.backRoleChip}>
            <Text style={styles.backRoleText}>‹ 返回金条价格</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => openAddForRole('jewelry')} style={styles.addSmallBtn}>
            <Text style={styles.addSmallText}>+ 添加首饰金品牌</Text>
          </TouchableOpacity>
        </View>
      );
    }
    if (isGold && activeRole === 'base') {
      return (
        <View style={styles.jumpRowBetween}>
          <TouchableOpacity onPress={() => setActiveRole('bar')} style={styles.backRoleChip}>
            <Text style={styles.backRoleText}>‹ 返回金条价格</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => openAddForRole('base')} style={styles.addSmallBtn}>
            <Text style={styles.addSmallText}>+ 金价品种</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return null;
  };

  function openAddForRole(role: string) {
    navigate({ name: 'addToProduct', productId: product.id, kind: product.kind, role, productName: product.name });
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      {/* 商品顶栏 */}
      <View style={styles.topBar}>
        <TouchableOpacity onPress={goBack} style={{ paddingRight: 10 }}>
          <Text style={styles.backText}>‹ 返回</Text>
        </TouchableOpacity>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          {isGold && <Ionicons name="medal" size={16} color="#C8962B" />}
          <Text style={styles.topTitle} numberOfLines={1}>{product.name}</Text>
        </View>
        <TouchableOpacity onPress={() => setRenameOpen(true)} style={{ paddingHorizontal: 8 }}>
          <Text style={styles.topActionText}>重命名</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={handleDeleteProduct} style={{ paddingHorizontal: 4 }}>
          <Text style={[styles.topActionText, { color: theme.up }]}>删除</Text>
        </TouchableOpacity>
      </View>

      {/* 角色切换主 Tab：手机=全新/二手，黄金=金条/首饰金/基础金价 */}
      <View style={styles.tabsWrap}>
        {tabs.map((t) => {
          const on = activeRole === t.key;
          const count = (summariesByRole[t.key] || []).length;
          return (
            <TouchableOpacity key={t.key} onPress={() => setActiveRole(t.key)} style={[styles.tabBtn, on && styles.tabBtnActive]}>
              <Text style={[styles.tabText, on && styles.tabTextActive]}>
                {t.label}{t.key !== 'base' && count > 0 ? ` (${count})` : ''}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* 跳转条与多品牌/多渠道横向胶囊 */}
      <View style={styles.middleArea}>
        {isGold && (
          <View style={styles.realBar}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.realBarTitle}>✓ 全部为真实公开行情（不含演示/估算数据）</Text>
              <Text style={styles.realBarSub} numberOfLines={2}>
                {syncMsg || '基础金价：上金所官方收盘；金条：银行挂牌；首饰金：品牌挂牌（工费另计）'}
              </Text>
            </View>
            <TouchableOpacity onPress={handleSyncRealGold} disabled={syncingReal} style={[styles.realSyncBtn, syncingReal && { opacity: 0.5 }]}>
              <Text style={styles.realSyncText}>{syncingReal ? '同步中…' : '同步历史'}</Text>
            </TouchableOpacity>
          </View>
        )}
        {renderJumpBanner()}
        {currentRoleList.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 44 }} contentContainerStyle={{ paddingVertical: 6, alignItems: 'center' }}>
            {currentRoleList.map((s) => {
              const on = s.item.id === activeItemId;
              const label = shortLabel(s.item.name, s.item.params);
              return (
                <TouchableOpacity
                  key={s.item.id}
                  onPress={() => setSelectedByRole((prev) => ({ ...prev, [activeRole]: s.item.id }))}
                  style={[styles.subChip, on && styles.subChipActive]}
                >
                  <Text style={[styles.subChipText, on && { color: '#fff' }]} numberOfLines={1}>
                    {label}{s.latest ? ` ¥${formatPrice(s.latest.price, s.latest.price < 1000 ? 1 : 0)}` : ''}
                  </Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity onPress={() => openAddForRole(activeRole)} style={[styles.subChip, { backgroundColor: '#F4F6FA' }]}>
              <Text style={styles.subChipAdd}>+</Text>
            </TouchableOpacity>
          </ScrollView>
        )}
        {currentRoleList.length === 0 && activeRole !== 'used' && (
          <View style={styles.emptyRoleBox}>
            <Text style={styles.mutedText}>该分类下还没有价格项</Text>
            <TouchableOpacity style={[styles.jumpBtn, { marginTop: 8, backgroundColor: theme.primary }]} onPress={() => openAddForRole(activeRole)}>
              <Text style={styles.jumpBtnText}>+ 立即添加</Text>
            </TouchableOpacity>
          </View>
        )}
      </View>

      {/* 当前价格项完整图表与统计（复用详情组件） */}
      {activeItemId != null && currentRoleList.length > 0 ? (
        <DetailScreen
          key={activeItemId}
          id={activeItemId}
          embedded
          onDeleted={() => {
            bumpDataVersion();
          }}
        />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', paddingTop: 60, paddingHorizontal: 32 }}>
          <Text style={styles.mutedText}>暂无该类型的价格记录，点击下方按钮添加</Text>
          <TouchableOpacity
            style={[styles.jumpBtn, { marginTop: 16, backgroundColor: isGold ? '#B7791F' : theme.primary, paddingHorizontal: 24, paddingVertical: 12 }]}
            onPress={() => openAddForRole(activeRole)}
          >
            <Text style={styles.jumpBtnText}>+ 添加价格</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* 重命名弹窗 */}
      <Modal visible={renameOpen} transparent animationType="fade">
        <View style={styles.modalMask}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>重命名商品</Text>
            <TextInput value={renameText} onChangeText={setRenameText} style={styles.input} placeholder="商品名称" />
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 }}>
              <TouchableOpacity style={styles.modalBtn} onPress={() => setRenameOpen(false)}>
                <Text style={styles.modalTitle2}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalBtn, { backgroundColor: theme.primary }]} onPress={handleRename}>
                <Text style={[styles.modalTitle2, { color: '#fff' }]}>保存</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function shortLabel(name: string, params: Record<string, any>) {
  if (params?.brand) return params.brand;
  if (params?.condition && !name.includes('·')) return `${params.condition}`;
  return name.replace(/（.*?）/g, '').slice(0, 12);
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  topBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  backText: { fontSize: 16, color: theme.primary, fontWeight: '700' },
  topTitle: { flexShrink: 1, fontSize: 18, fontWeight: '800', color: theme.text },
  topActionText: { fontSize: 13, color: theme.primary, fontWeight: '600' },
  tabsWrap: { flexDirection: 'row', backgroundColor: '#E8ECF4', marginHorizontal: 14, borderRadius: 12, padding: 4 },
  tabBtn: { flex: 1, paddingVertical: 10, alignItems: 'center', borderRadius: 9 },
  tabBtnActive: { backgroundColor: '#fff', elevation: 2, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  tabText: { fontSize: 14, fontWeight: '600', color: theme.subtext },
  tabTextActive: { color: theme.primary, fontWeight: '800' },
  middleArea: { paddingHorizontal: 14, paddingTop: 8 },
  jumpCardUsed: {
    backgroundColor: '#F0FBF4',
    borderWidth: 1,
    borderColor: '#B7E4C7',
    borderRadius: 14,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  jumpCardGold: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#EED698',
    borderRadius: 14,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  jumpTitle: { fontSize: 14, fontWeight: '800', color: '#15803D' },
  jumpSub: { fontSize: 12, color: '#3F7D5C', marginTop: 4 },
  jumpBtn: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10 },
  jumpBtnText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  jumpRowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, marginBottom: 2, minHeight: 30 },
  backRoleChip: { paddingVertical: 5, paddingRight: 8 },
  backRoleText: { fontSize: 12, fontWeight: '700', color: theme.primary },
  addSmallBtn: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#E9EDF5' },
  addSmallText: { fontSize: 12, color: theme.primary, fontWeight: '600' },
  linkText: { fontSize: 12, color: theme.primary, fontWeight: '600' },
  realBar: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#F0FBF4', borderWidth: 1, borderColor: '#B7E4C7', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 6 },
  realBarTitle: { fontSize: 11.5, fontWeight: '700', color: '#15803D' },
  realBarSub: { fontSize: 10.5, color: '#3F7D5C', marginTop: 2 },
  realSyncBtn: { backgroundColor: '#15803D', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7 },
  realSyncText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  subChip: { paddingHorizontal: 12, height: 32, borderRadius: 16, backgroundColor: '#E9EDF5', marginRight: 8, alignItems: 'center', justifyContent: 'center' },
  subChipActive: { backgroundColor: theme.primary },
  subChipText: { fontSize: 12, color: theme.text, fontWeight: '600' },
  subChipAdd: { fontSize: 15, fontWeight: '700', color: theme.primary },
  emptyRoleBox: { alignItems: 'center', paddingVertical: 16 },
  mutedText: { fontSize: 13, color: theme.subtext, textAlign: 'center', lineHeight: 20 },
  errText: { textAlign: 'center', marginTop: 80, color: theme.subtext, fontSize: 14 },
  modalMask: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 },
  modalCard: { backgroundColor: '#fff', borderRadius: 16, padding: 20 },
  modalTitle: { fontSize: 17, fontWeight: '700', color: theme.text, marginBottom: 12 },
  modalTitle2: { fontSize: 13, fontWeight: '700', color: theme.text },
  input: { borderWidth: 1, borderColor: theme.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: theme.text },
  modalBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: '#F0F2F7' },
});
