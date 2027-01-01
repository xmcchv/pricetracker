import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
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
import { Item, OverviewSummary, ProductDetailResponse } from '../types';
import { formatDateTime, formatPrice, formatSigned, trendColor } from '../utils';
import { useStore } from '../store';
import DetailScreen from './DetailScreen';
import {
  SHOP_PLATFORMS,
  ShopPlatformInfo,
  ShopPlatformKey,
  detectShopPlatform,
  extractFirstUrl,
} from '../local/collectors';

interface TabDef {
  key: string;
  label: string;
}

interface ResolvedLink {
  platform: ShopPlatformKey;
  sourceType: 'jd' | 'taobao' | 'manual';
  sourceRef: string;
  url: string;
  price: number | null;
  title: string;
  note: string;
  taobaoItemId?: string;
  sharePrice?: number;
  shareUrl?: string;
  sku?: string;
}

const LINK_PLATFORM_OPTIONS: { key: 'auto' | ShopPlatformKey; label: string }[] = [
  { key: 'auto', label: '自动识别' },
  { key: 'jd', label: '京东' },
  { key: 'taobao', label: '淘宝/天猫' },
  { key: 'pdd', label: '拼多多' },
  { key: 'douyin', label: '抖音' },
  { key: 'other', label: '其他' },
];

async function resolveLink(input: string, override?: 'auto' | ShopPlatformKey): Promise<ResolvedLink> {
  const detected = detectShopPlatform(input);
  const platform: ShopPlatformKey = override && override !== 'auto' ? override : detected.key;
  if (platform === 'jd') {
    const r = await api.resolveJd(input);
    return {
      platform: 'jd',
      sourceType: 'jd',
      sourceRef: r.sku,
      url: `https://item.jd.com/${r.sku}.html`,
      price: r.price,
      title: r.title || '',
      note: r.note || '京东移动页实时报价',
      sku: r.sku,
    };
  }
  if (platform === 'taobao') {
    const r = await api.resolveTaobao(input);
    const url = r.sourceRef || `https://item.taobao.com/item.htm?id=${r.itemId}`;
    return {
      platform: 'taobao',
      sourceType: 'taobao',
      sourceRef: url,
      url,
      price: r.price != null && r.price > 0 ? r.price : null,
      title: r.title || '',
      note: r.note || '淘宝链接附带标价',
      taobaoItemId: r.itemId,
      sharePrice: r.priceKind === 'share' && r.price ? r.price : undefined,
      shareUrl: r.shareUrl,
    };
  }
  const url = extractFirstUrl(input) || input;
  return {
    platform,
    sourceType: 'manual',
    sourceRef: url,
    url,
    price: null,
    title: '',
    note: `${SHOP_PLATFORMS[platform].label}链接已记录（该平台暂不支持免登录自动抓价，请手动填写当前价，后续可在详情页更新）`,
  };
}

function platformOfItem(item: Item): ShopPlatformInfo {
  const p = item.params?.platform as ShopPlatformKey | undefined;
  if (p && SHOP_PLATFORMS[p]) return SHOP_PLATFORMS[p];
  if (item.source_type === 'jd') return SHOP_PLATFORMS.jd;
  if (item.source_type === 'taobao') return SHOP_PLATFORMS.taobao;
  if (item.source_type === 'url') return { ...SHOP_PLATFORMS.other, label: '网页抓取' };
  if (item.source_type === 'xianyu') return { ...SHOP_PLATFORMS.other, label: '闲鱼' };
  return { ...SHOP_PLATFORMS.other, label: '手动记录' };
}

function itemUrl(item: Item): string {
  if (item.params?.url) return String(item.params.url);
  if (item.source_type === 'jd') {
    const sku =
      item.params?.sku || (/^\d{6,20}$/.test(item.source_ref || '') ? item.source_ref : '');
    if (sku) return `https://item.jd.com/${sku}.html`;
  }
  if (item.source_type === 'taobao') {
    const itemId =
      item.params?.taobao_item_id ||
      (/[?&]id=(\d{6,20})/.exec(item.source_ref || '') || [])[1] ||
      '';
    if (itemId) return `https://item.taobao.com/item.htm?id=${itemId}`;
    return item.params?.share_url || item.source_ref || '';
  }
  if (item.source_type === 'url') return item.source_ref || '';
  return '';
}

function sourceDescOfItem(item: Item): string {
  if (item.params?.url) {
    const m = /^https?:\/\/([^/]+)/.exec(String(item.params.url));
    if (m) return m[1].replace(/^www\./, '');
  }
  if (item.source_type === 'jd') return `京东 SKU ${item.params?.sku || item.source_ref}`;
  if (item.source_type === 'taobao') return `淘宝 ID ${item.params?.taobao_item_id || ''}`;
  if (item.source_type === 'manual') return item.params?.note || '手动记录';
  return item.source_type;
}

function adjustOfItem(item: Item): number {
  const n = Number(item.params?.adjust);
  return Number.isFinite(n) ? n : 0;
}

function effectivePriceOf(item: Item, rawPrice: number | null | undefined): number | null {
  if (rawPrice == null) return null;
  return Math.round((rawPrice + adjustOfItem(item)) * 100) / 100;
}

export default function ProductScreen({ id, initialRole }: { id: number; initialRole?: string }) {
  const { goBack, navigate, setTab, setCompareIds, dataVersion, bumpDataVersion } = useStore();
  const [data, setData] = useState<ProductDetailResponse | null>(null);
  const [activeRole, setActiveRole] = useState<string>(initialRole || '');
  const [selectedByRole, setSelectedByRole] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [syncingReal, setSyncingReal] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  // 多链接比价
  const [busyItemId, setBusyItemId] = useState<number | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [refreshProgress, setRefreshProgress] = useState<{ done: number; total: number } | null>(null);
  const [linkSort, setLinkSort] = useState<'price' | 'change' | 'updated'>('price');
  const [toast, setToast] = useState<string | null>(null);
  const [linkSheetOpen, setLinkSheetOpen] = useState(false);
  const [linkInput, setLinkInput] = useState('');
  const [linkPlatform, setLinkPlatform] = useState<'auto' | ShopPlatformKey>('auto');
  const [linkShop, setLinkShop] = useState('');
  const [linkPrice, setLinkPrice] = useState('');
  const [linkAdjust, setLinkAdjust] = useState('');
  const [linkNote, setLinkNote] = useState('');
  const [linkMsg, setLinkMsg] = useState<string | null>(null);
  const [linkResolving, setLinkResolving] = useState(false);
  const [linkSaving, setLinkSaving] = useState(false);
  const [linkResolved, setLinkResolved] = useState<ResolvedLink | null>(null);

  const showToast = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(null), 3600);
  };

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
        { key: 'base', label: '基础金价' },
        { key: 'bar', label: '金条价格' },
        { key: 'jewelry', label: '首饰金价格' },
      ];
    }
    if (kind === 'phone') {
      return [
        { key: 'new', label: '全新价格' },
        { key: 'used', label: '二手价格' },
      ];
    }
    const list: TabDef[] = [{ key: 'default', label: '多链接比价' }];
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

  // ---------- 多链接比价操作 ----------

  const resetLinkForm = () => {
    setLinkInput('');
    setLinkPlatform('auto');
    setLinkShop('');
    setLinkPrice('');
    setLinkAdjust('');
    setLinkNote('');
    setLinkMsg(null);
    setLinkResolved(null);
  };

  const openLinkSheet = () => {
    resetLinkForm();
    setLinkSheetOpen(true);
  };

  const handleResolveLink = async () => {
    const input = linkInput.trim();
    if (!input) return setLinkMsg('请先粘贴商品链接或整段分享文案');
    setLinkResolving(true);
    setLinkMsg(null);
    try {
      const r = await resolveLink(input, linkPlatform);
      setLinkResolved(r);
      if (linkPlatform === 'auto') setLinkPlatform(r.platform);
      if (r.price != null) setLinkPrice(String(r.price));
      setLinkMsg(
        r.sourceType === 'manual'
          ? r.note
          : `已识别：${SHOP_PLATFORMS[r.platform].label}${r.price != null ? ` · 当前价 ¥${r.price}` : ''}${
              r.title ? ` · ${r.title.slice(0, 32)}` : ''
            }${r.note ? `（${r.note}）` : ''}`
      );
      if (!linkShop.trim()) {
        const name = r.title ? r.title.replace(/^【[^】]*】/, '').trim() : '';
        if (name) setLinkShop(`${SHOP_PLATFORMS[r.platform].label} · ${name.slice(0, 16)}`);
      }
    } catch (e: any) {
      setLinkResolved(null);
      setLinkMsg(e.message || '链接识别失败，可直接手动填写当前价格后保存');
    } finally {
      setLinkResolving(false);
    }
  };

  const handleSaveLink = async () => {
    if (!data) return;
    setLinkSaving(true);
    setLinkMsg(null);
    try {
      const input = linkInput.trim();
      const detected = detectShopPlatform(input);
      const wantPlatform: ShopPlatformKey = linkPlatform === 'auto' ? detected.key : linkPlatform;
      let r = linkResolved;
      if (!r || r.platform !== wantPlatform) {
        if (!input) throw new Error('请粘贴商品链接或整段分享文案');
        if (wantPlatform === 'jd' || wantPlatform === 'taobao') {
          try {
            r = await resolveLink(input, wantPlatform);
          } catch (resolveErr: any) {
            // 自动识别失败时仍允许保存为手动跟踪链接（保留原链接与用户填写的价格）
            if (linkPrice.trim() && parseFloat(linkPrice) > 0) {
              const url = extractFirstUrl(input) || input;
              r = {
                platform: wantPlatform,
                sourceType: 'manual',
                sourceRef: url,
                url,
                price: null,
                title: '',
                note: resolveErr?.message || '自动识别失败，已按手动记录保存',
              };
            } else {
              throw resolveErr;
            }
          }
        } else {
          const url = extractFirstUrl(input) || input;
          r = {
            platform: wantPlatform,
            sourceType: 'manual',
            sourceRef: url,
            url,
            price: null,
            title: '',
            note: '',
          };
        }
      }
      const priceNum = parseFloat(linkPrice);
      if (!(priceNum > 0)) throw new Error('请填写当前价格（横向比价需要现价）');
      const platformInfo = SHOP_PLATFORMS[r.platform];
      const shop = linkShop.trim() || `${platformInfo.label}店铺`;
      let sourceType = r.sourceType;
      if (sourceType === 'taobao' && !r.taobaoItemId) sourceType = 'manual';
      // 重复链接检测：同一 URL / 京东 SKU / 淘宝商品 ID / 自动源标识只允许添加一次
      const dup = currentRoleList.find((s) => {
        const p = s.item.params || {};
        if (r.url && p.url && String(p.url) === r.url) return true;
        if (r.sku && p.sku && String(p.sku) === r.sku) return true;
        if (r.taobaoItemId && p.taobao_item_id && String(p.taobao_item_id) === String(r.taobaoItemId)) return true;
        if (sourceType !== 'manual' && s.item.source_ref && s.item.source_ref === r.sourceRef) return true;
        return false;
      });
      if (dup) {
        throw new Error(`该链接已在比价列表中（${dup.item.params?.shop || dup.item.name}），无需重复添加`);
      }
      const isPhoneNew = data.product.kind === 'phone' && activeRole === 'new';
      const category = isPhoneNew ? 'phone_new' : 'other';
      const unit = data.product.kind === 'phone' ? '元/台' : '元';
      const params: Record<string, any> = {
        platform: r.platform,
        shop,
        url: r.url || r.sourceRef,
      };
      if (r.sku) params.sku = r.sku;
      if (r.taobaoItemId) params.taobao_item_id = r.taobaoItemId;
      if (r.sharePrice) params.share_price = r.sharePrice;
      if (r.shareUrl) params.share_url = r.shareUrl;
      if (linkNote.trim()) params.note = linkNote.trim();
      const adjustValue = parseFloat(linkAdjust);
      if (Number.isFinite(adjustValue) && adjustValue !== 0) params.adjust = Math.round(adjustValue * 100) / 100;
      const initialFromReal =
        r.sourceType !== 'manual' && r.price != null && Math.abs(r.price - priceNum) < 0.005;
      await api.createItem({
        product_id: data.product.id,
        role: activeRole,
        name: shop,
        category,
        unit,
        source_type: sourceType,
        source_ref: r.sourceRef || r.url,
        params,
        initial_price: priceNum,
        initial_source: initialFromReal ? 'real' : undefined,
        initial_note: initialFromReal ? r.note : linkNote.trim() || '添加链接时录入当前价',
      });
      setLinkSheetOpen(false);
      resetLinkForm();
      bumpDataVersion();
      showToast(`已把「${shop}」加入比价列表`);
    } catch (e: any) {
      setLinkMsg(e.message || '保存失败');
    } finally {
      setLinkSaving(false);
    }
  };

  const handleRefreshLink = async (item: Item) => {
    if (busyItemId != null) return;
    setBusyItemId(item.id);
    try {
      const r = await api.refreshOne(item.id);
      showToast(
        r.ok
          ? r.toast || `已更新「${item.params?.shop || item.name}」：¥${r.price}`
          : r.message || r.error || '抓取失败'
      );
      bumpDataVersion();
    } catch (e: any) {
      showToast(e.message || '抓取失败');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleRefreshAllLinks = async () => {
    if (refreshingAll) return;
    const targets = currentRoleList.filter((s) => s.item.source_type !== 'manual');
    if (!targets.length) {
      showToast('当前链接都为手动记录，点击链接进入详情可更新价格');
      return;
    }
    setRefreshingAll(true);
    const total = targets.length;
    let done = 0;
    let ok = 0;
    setRefreshProgress({ done: 0, total });
    try {
      let cursor = 0;
      const worker = async () => {
        while (cursor < targets.length) {
          const s = targets[cursor++];
          try {
            const r = await api.refreshOne(s.item.id);
            if (r.ok) ok++;
          } catch {}
          done++;
          setRefreshProgress({ done, total });
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, total) }, () => worker()));
      bumpDataVersion();
      showToast(`刷新完成：${ok}/${total} 个链接获取到最新价`);
    } catch (e: any) {
      showToast(e.message || '刷新失败');
    } finally {
      setRefreshingAll(false);
      setRefreshProgress(null);
    }
  };

  const handleOpenLink = async (item: Item) => {
    const url = itemUrl(item);
    if (!url) return showToast('该价格项没有保存商品链接');
    try {
      await Linking.openURL(url);
    } catch {
      showToast('无法打开链接');
    }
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
  const isCompareMode = !isGold && (activeRole === 'new' || activeRole === 'default');

  const renderJumpBanner = () => {
    // 手机：二手页 -> 返回全新
    if (isPhone && activeRole === 'used') {
      const newList = summariesByRole['new'] || [];
      const prices = newList.map((s) => s.latest?.price).filter((p): p is number => p != null);
      return (
        <View style={styles.jumpRowBetween}>
          <TouchableOpacity onPress={() => setActiveRole('new')} style={styles.backRoleChip}>
            <Text style={styles.backRoleText}>‹ 返回全新比价{prices.length ? `（最低 ¥${formatPrice(Math.min(...prices))}）` : ''}</Text>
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
          <TouchableOpacity onPress={() => setActiveRole('base')} style={styles.backRoleChip}>
            <Text style={styles.backRoleText}>‹ 返回基础金价</Text>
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
          <TouchableOpacity onPress={() => openAddForRole('base')}>
            <Text style={styles.linkText}>+ 金价品种</Text>
          </TouchableOpacity>
          <View style={{ flexDirection: 'row', gap: 14 }}>
            <TouchableOpacity onPress={() => setActiveRole('bar')}>
              <Text style={styles.linkText}>查看金条价格 ›</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setActiveRole('jewelry')}>
              <Text style={styles.linkText}>首饰金 ›</Text>
            </TouchableOpacity>
          </View>
        </View>
      );
    }
    return null;
  };

  function openAddForRole(role: string) {
    navigate({ name: 'addToProduct', productId: product.id, kind: product.kind, role, productName: product.name });
  }

  // ---------- 多链接横向比价列表 ----------
  const renderCompareList = () => {
    const enriched = currentRoleList.map((s) => ({
      s,
      adj: adjustOfItem(s.item),
      eff: effectivePriceOf(s.item, s.latest?.price),
    }));
    const sorted = [...enriched].sort((a, b) => {
      if (linkSort === 'change') {
        const ca = a.s.change_7d_pct;
        const cb = b.s.change_7d_pct;
        if (ca == null && cb == null) return 0;
        if (ca == null) return 1;
        if (cb == null) return -1;
        return ca - cb;
      }
      if (linkSort === 'updated') {
        const ta = a.s.latest?.ts || 0;
        const tb = b.s.latest?.ts || 0;
        if (ta !== tb) return tb - ta;
      }
      const pa = a.eff ?? Number.POSITIVE_INFINITY;
      const pb = b.eff ?? Number.POSITIVE_INFINITY;
      if (pa !== pb) return pa - pb;
      return a.s.item.id - b.s.item.id;
    });
    const pricedList = sorted.filter((x) => x.eff != null);
    const best = pricedList[0] || null;
    const bestPrice = best?.eff ?? null;
    const maxPrice = pricedList.length ? Math.max(...pricedList.map((x) => x.eff as number)) : null;
    const unit = sorted[0]?.s.item.unit || (isPhone ? '元/台' : '元');
    const bestTitle = best ? best.s.item.params?.shop || best.s.item.name : '';
    const bestPlatform = best ? platformOfItem(best.s.item) : null;
    const spread = bestPrice != null && maxPrice != null ? maxPrice - bestPrice : null;
    const spreadPct = spread != null && bestPrice ? (spread / bestPrice) * 100 : null;
    const dec = (v: number) => (v < 1000 ? 2 : 0);

    const usedList = summariesByRole['used'] || [];
    const usedPrices = usedList.map((s) => s.latest?.price).filter((p): p is number => p != null);
    const minUsed = usedPrices.length ? Math.min(...usedPrices) : null;

    return (
      <ScrollView contentContainerStyle={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 60 }}>
        {/* 比价概览 */}
        <View style={styles.compareCard}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.compareLabel}>
                多平台多店铺横向比价 · {sorted.length} 个链接
              </Text>
              {bestPrice != null ? (
                <Text style={styles.compareBest}>
                  ¥{formatPrice(bestPrice, dec(bestPrice))}
                  <Text style={styles.compareUnit}> {unit}</Text>
                </Text>
              ) : (
                <Text style={styles.compareEmptyPrice}>暂无报价</Text>
              )}
              {best && (
                <Text style={styles.compareBestFrom} numberOfLines={1}>
                  当前最低：{bestPlatform?.label} · {bestTitle}
                </Text>
              )}
            </View>
            {spread != null && spread > 0 && (
              <View style={styles.spreadBox}>
                <Text style={styles.spreadLabel}>最高 ¥{formatPrice(maxPrice!, dec(maxPrice!))}</Text>
                <Text style={styles.spreadVal}>价差 ¥{formatPrice(spread, spread < 1000 ? 1 : 0)}</Text>
                {spreadPct != null && <Text style={styles.spreadPct}>相差 {spreadPct.toFixed(1)}%</Text>}
              </View>
            )}
          </View>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
            <TouchableOpacity style={styles.compareAddBtn} onPress={openLinkSheet}>
              <Text style={styles.compareAddText}>＋ 添加链接</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.compareRefreshBtn, refreshingAll && { opacity: 0.5 }]}
              onPress={handleRefreshAllLinks}
              disabled={refreshingAll}
            >
              <Text style={styles.compareRefreshText}>
                {refreshingAll
                  ? `刷新中 ${refreshProgress?.done ?? 0}/${refreshProgress?.total ?? 0}`
                  : '刷新可抓取链接'}
              </Text>
            </TouchableOpacity>
          </View>
          {sorted.length >= 2 && (
            <TouchableOpacity
              style={styles.compareOverlayBtn}
              onPress={() => {
                setCompareIds(sorted.slice(0, 10).map((x) => x.s.item.id));
                setTab('compare');
              }}
            >
              <Ionicons name="analytics-outline" size={14} color={theme.primary} />
              <Text style={styles.compareOverlayText}>
                多链接同图走势对比（{Math.min(sorted.length, 10)} 条）
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {sorted.length > 1 && (
          <View style={styles.sortRow}>
            {[
              { k: 'price' as const, l: '价格 / 比最低贵' },
              { k: 'change' as const, l: '7日涨跌（跌得多在前）' },
              { k: 'updated' as const, l: '最近更新' },
            ].map((o) => (
              <TouchableOpacity
                key={o.k}
                style={[styles.sortChip, linkSort === o.k && styles.sortChipActive]}
                onPress={() => setLinkSort(o.k)}
              >
                <Text style={[styles.sortChipText, linkSort === o.k && styles.sortChipTextActive]}>{o.l}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        {sorted.length === 0 ? (
          <View style={styles.compareEmptyBox}>
            <Ionicons name="link-outline" size={30} color={theme.muted} />
            <Text style={styles.mutedText}>
              还没有链接。把京东、淘宝/天猫、拼多多、抖音等平台同一商品的链接加进来，就能在列表里横向比谁更便宜。
            </Text>
            <TouchableOpacity style={[styles.compareAddBtn, { marginTop: 12, paddingHorizontal: 20 }]} onPress={openLinkSheet}>
              <Text style={styles.compareAddText}>＋ 添加第一个链接</Text>
            </TouchableOpacity>
          </View>
        ) : (
          sorted.map(({ s, adj, eff }) => {
            const it = s.item;
            const info = platformOfItem(it);
            const price = eff;
            const isBest = best != null && it.id === best.s.item.id && price != null && pricedList.length > 1;
            const diff = price != null && bestPrice != null ? price - bestPrice : null;
            const change = s.change_7d_pct;
            const tc = trendColor(change, theme.up, theme.down, theme.flat);
            const refreshable = it.source_type !== 'manual';
            const url = itemUrl(it);
            const title = it.params?.shop || it.name;
            return (
              <View key={it.id} style={[styles.linkCard, isBest && styles.linkCardBest]}>
                <TouchableOpacity
                  style={{ flex: 1 }}
                  activeOpacity={0.8}
                  onPress={() => navigate({ name: 'detail', id: it.id })}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <View style={[styles.platformBadge, { backgroundColor: info.color }]}>
                      <Text style={styles.platformBadgeText}>{info.label}</Text>
                    </View>
                    <Text style={styles.linkTitle} numberOfLines={1}>
                      {title}
                    </Text>
                    {isBest && (
                      <View style={styles.bestBadge}>
                        <Text style={styles.bestBadgeText}>最低价</Text>
                      </View>
                    )}
                  </View>
                  <View style={styles.linkPriceRow}>
                    <Text style={styles.linkPrice}>
                      {price != null ? `¥${formatPrice(price, dec(price))}` : '待录入'}
                      {price != null && <Text style={styles.linkPriceUnit}> {it.unit}</Text>}
                    </Text>
                    {diff != null && diff > 0 && (
                      <Text style={styles.linkDiff}>比最低贵 ¥{formatPrice(diff, diff < 1000 ? 1 : 0)}</Text>
                    )}
                    {diff != null && diff === 0 && pricedList.length > 1 && (
                      <Text style={[styles.linkDiff, { color: theme.down }]}>当前最划算</Text>
                    )}
                    {change != null && s.stats_range.count > 1 && (
                      <Text style={[styles.linkChange, { color: tc }]}>
                        7日 {formatSigned(change, '%')}
                      </Text>
                    )}
                  </View>
                  {adj !== 0 && s.latest && (
                    <Text style={styles.linkAdjustNote}>
                      牌价 ¥{formatPrice(s.latest.price, dec(s.latest.price))} ·{' '}
                      {adj > 0 ? `运费/加价 +¥${formatPrice(adj, 1)}` : `券后/优惠 -¥${formatPrice(Math.abs(adj), 1)}`}
                    </Text>
                  )}
                  <View style={styles.linkMetaRow}>
                    <Text style={styles.linkMeta} numberOfLines={1}>
                      {sourceDescOfItem(it)}
                    </Text>
                    {s.latest?.ts ? (
                      <Text style={styles.linkMeta}>{formatDateTime(s.latest.ts)}</Text>
                    ) : (
                      <Text style={styles.linkMeta}>暂无记录</Text>
                    )}
                  </View>
                  {s.stats_range.low != null && s.stats_range.high != null && s.stats_range.count > 1 && (
                    <Text style={styles.linkRange}>
                      近30天区间 ¥{formatPrice(s.stats_range.low, dec(s.stats_range.low))} ~ ¥
                      {formatPrice(s.stats_range.high, dec(s.stats_range.high))}
                    </Text>
                  )}
                </TouchableOpacity>
                <View style={styles.linkActions}>
                  {refreshable && (
                    <TouchableOpacity
                      style={styles.linkActionBtn}
                      onPress={() => handleRefreshLink(it)}
                      disabled={busyItemId === it.id}
                    >
                      <Ionicons
                        name="refresh"
                        size={14}
                        color={busyItemId === it.id ? theme.muted : theme.primary}
                      />
                      <Text style={styles.linkActionText}>
                        {busyItemId === it.id ? '…' : '刷新'}
                      </Text>
                    </TouchableOpacity>
                  )}
                  {!!url && (
                    <TouchableOpacity style={styles.linkActionBtn} onPress={() => handleOpenLink(it)}>
                      <Ionicons name="open-outline" size={14} color={theme.primary} />
                      <Text style={styles.linkActionText}>打开</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            );
          })
        )}

        {sorted.length > 0 && (
          <Text style={styles.compareHint}>
            点击任意链接查看走势、历史记录，或在详情页编辑/删除、手动更新价格 · 价格按券后/运费调整后的到手价计算
          </Text>
        )}

        {/* 手机商品：保留二手价格入口 */}
        {isPhone && activeRole === 'new' && (
          <TouchableOpacity
            style={[styles.jumpCardUsed, { marginTop: 14 }]}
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
        )}
      </ScrollView>
    );
  };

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
                {t.label}{count > 0 ? ` (${count})` : ''}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {isCompareMode ? (
        renderCompareList()
      ) : (
        <>
          {/* 跳转条与多品牌/多渠道横向胶囊 */}
          <View style={styles.middleArea}>
            {isGold && (
              <View style={styles.realBar}>
                <View style={{ flex: 1, paddingRight: 8 }}>
                  <Text style={styles.realBarTitle}>✓ 全部为真实公开行情（不含演示/估算数据）</Text>
                  <Text style={styles.realBarSub} numberOfLines={2}>
                    {syncMsg || '基础金价：上金所官方收盘；金条：银行挂牌（建行/工行/中行约2016年至今，招行2025年6月至今）；首饰金：品牌挂牌（工费另计）'}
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
        </>
      )}

      {/* 添加比价链接弹窗 */}
      <Modal visible={linkSheetOpen} transparent animationType="slide" onRequestClose={() => setLinkSheetOpen(false)}>
        <View style={styles.modalMaskBottom}>
          <View style={styles.sheetCard}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <Text style={styles.modalTitle}>添加比价链接</Text>
              <TouchableOpacity onPress={() => setLinkSheetOpen(false)} style={{ padding: 4 }}>
                <Ionicons name="close" size={22} color={theme.subtext} />
              </TouchableOpacity>
            </View>
            <Text style={styles.sheetSub}>
              同一件商品在不同平台/店铺的链接都可以加进来，保存后按现价自动排序，方便横向比价。
            </Text>
            <ScrollView style={{ maxHeight: 480 }} keyboardShouldPersistTaps="handled">
              <Text style={styles.sheetLabel}>平台</Text>
              <View style={styles.chipRow}>
                {LINK_PLATFORM_OPTIONS.map((o) => (
                  <TouchableOpacity
                    key={o.key}
                    style={[styles.sheetChip, linkPlatform === o.key && styles.sheetChipActive]}
                    onPress={() => {
                      setLinkPlatform(o.key);
                      setLinkResolved(null);
                      setLinkMsg(null);
                    }}
                  >
                    <Text style={[styles.sheetChipText, linkPlatform === o.key && { color: '#fff' }]}>{o.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={styles.sheetLabel}>商品链接 / 整段分享文案</Text>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                <TextInput
                  value={linkInput}
                  onChangeText={(v) => {
                    setLinkInput(v);
                    setLinkResolved(null);
                  }}
                  autoCapitalize="none"
                  multiline
                  numberOfLines={2}
                  placeholder="粘贴京东/淘宝/拼多多/抖音等商品链接或分享文案"
                  style={[styles.input, { flex: 1, minHeight: 52, textAlignVertical: 'top' }]}
                />
                <TouchableOpacity style={styles.resolveBtn} onPress={handleResolveLink} disabled={linkResolving}>
                  <Text style={styles.resolveBtnText}>{linkResolving ? '识别中' : '识别'}</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.sheetLabel}>店铺 / 渠道名称</Text>
              <TextInput
                value={linkShop}
                onChangeText={setLinkShop}
                placeholder="如：京东自营 / 天猫官方旗舰店 / 拼多多百亿补贴"
                style={styles.input}
              />

              <Text style={styles.sheetLabel}>当前价格（必填）</Text>
              <TextInput
                value={linkPrice}
                onChangeText={setLinkPrice}
                keyboardType="numeric"
                placeholder="识别后自动填入，也可手动填写到手价"
                style={styles.input}
              />

              <Text style={styles.sheetLabel}>运费 / 券后调整（元，可选）</Text>
              <TextInput
                value={linkAdjust}
                onChangeText={setLinkAdjust}
                keyboardType="numeric"
                placeholder="如 +8 表示加运费，-20 表示券后优惠 20 元"
                style={styles.input}
              />

              <Text style={styles.sheetLabel}>备注（可选）</Text>
              <TextInput
                value={linkNote}
                onChangeText={setLinkNote}
                placeholder="如：国补价 / 需凑单 / 会员价"
                style={styles.input}
              />

              {!!linkMsg && (
                <View style={styles.sheetMsgBox}>
                  <Text style={styles.sheetMsgText}>{linkMsg}</Text>
                </View>
              )}
            </ScrollView>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 14 }}>
              <TouchableOpacity style={[styles.sheetBtn, { flex: 1 }]} onPress={() => setLinkSheetOpen(false)}>
                <Text style={styles.sheetBtnText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.sheetBtn, { flex: 2, backgroundColor: theme.primary }, linkSaving && { opacity: 0.6 }]}
                onPress={handleSaveLink}
                disabled={linkSaving}
              >
                <Text style={[styles.sheetBtnText, { color: '#fff' }]}>
                  {linkSaving ? '保存中…' : '保存并加入比价'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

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

      {toast && (
        <View style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      )}
    </SafeAreaView>
  );
}

function shortLabel(name: string, params: Record<string, any>) {
  if (params?.shop) return params.shop;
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
  modalTitle: { fontSize: 17, fontWeight: '700', color: theme.text, marginBottom: 8 },
  modalTitle2: { fontSize: 13, fontWeight: '700', color: theme.text },
  input: { borderWidth: 1, borderColor: theme.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: theme.text, backgroundColor: '#FBFCFE' },
  modalBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: '#F0F2F7' },

  // 多链接比价
  compareCard: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: theme.border,
    marginBottom: 12,
  },
  compareLabel: { fontSize: 12, fontWeight: '700', color: theme.subtext },
  compareBest: { fontSize: 30, fontWeight: '800', color: theme.text, marginTop: 4, fontVariant: ['tabular-nums'] },
  compareUnit: { fontSize: 12, fontWeight: '500', color: theme.subtext },
  compareEmptyPrice: { fontSize: 20, fontWeight: '800', color: theme.muted, marginTop: 8 },
  compareBestFrom: { fontSize: 12, color: theme.accent, fontWeight: '700', marginTop: 4 },
  spreadBox: { alignItems: 'flex-end', backgroundColor: '#F8FAFF', borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, borderWidth: 1, borderColor: '#E3EAFB' },
  spreadLabel: { fontSize: 11, color: theme.subtext },
  spreadVal: { fontSize: 13, fontWeight: '800', color: theme.text, marginTop: 2 },
  spreadPct: { fontSize: 10, color: theme.subtext, marginTop: 1 },
  compareAddBtn: { flex: 1.2, backgroundColor: theme.primary, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  compareAddText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  compareRefreshBtn: { flex: 1, borderRadius: 10, paddingVertical: 11, alignItems: 'center', borderWidth: 1, borderColor: theme.primary, backgroundColor: '#fff' },
  compareRefreshText: { color: theme.primary, fontSize: 13, fontWeight: '700' },
  compareOverlayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    marginTop: 8,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: '#F1F5FB',
    borderWidth: 1,
    borderColor: '#DCE6F7',
  },
  compareOverlayText: { fontSize: 12, fontWeight: '700', color: theme.primary },
  sortRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 },
  sortChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#EEF1F6' },
  sortChipActive: { backgroundColor: theme.primary },
  sortChipText: { fontSize: 11, fontWeight: '600', color: theme.subtext },
  sortChipTextActive: { color: '#fff', fontWeight: '700' },
  linkAdjustNote: { fontSize: 10.5, color: '#B45309', marginTop: 4, fontWeight: '600' },
  compareEmptyBox: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 22,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: theme.border,
    gap: 8,
  },
  linkCard: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.border,
    padding: 12,
    marginBottom: 10,
    alignItems: 'center',
  },
  linkCardBest: { borderColor: '#16A05D', borderWidth: 1.5, backgroundColor: '#F8FFFA' },
  platformBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5 },
  platformBadgeText: { fontSize: 10, fontWeight: '800', color: '#fff' },
  linkTitle: { flexShrink: 1, fontSize: 14, fontWeight: '800', color: theme.text },
  bestBadge: { backgroundColor: theme.downBg, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5 },
  bestBadgeText: { fontSize: 10, fontWeight: '800', color: theme.down },
  linkPriceRow: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  linkPrice: { fontSize: 20, fontWeight: '800', color: theme.text, fontVariant: ['tabular-nums'] },
  linkPriceUnit: { fontSize: 10, fontWeight: '500', color: theme.subtext },
  linkDiff: { fontSize: 11, fontWeight: '700', color: '#B45309' },
  linkChange: { fontSize: 11, fontWeight: '700' },
  linkMetaRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 5 },
  linkMeta: { fontSize: 10, color: theme.muted, flexShrink: 1 },
  linkRange: { fontSize: 10, color: theme.subtext, marginTop: 3 },
  linkActions: { alignItems: 'flex-end', justifyContent: 'center', gap: 6, marginLeft: 8 },
  linkActionBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8, backgroundColor: '#F1F4FA' },
  linkActionText: { fontSize: 11, fontWeight: '700', color: theme.primary },
  compareHint: { fontSize: 11, color: theme.muted, textAlign: 'center', lineHeight: 17, marginTop: 4, paddingHorizontal: 8 },

  // 添加链接底部弹层
  modalMaskBottom: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheetCard: { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, paddingBottom: 26, maxHeight: '88%' },
  sheetSub: { fontSize: 12, color: theme.subtext, lineHeight: 18, marginBottom: 4 },
  sheetLabel: { fontSize: 12, fontWeight: '700', color: theme.text, marginTop: 12, marginBottom: 6 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  sheetChip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 8, backgroundColor: '#F1F3F8' },
  sheetChipActive: { backgroundColor: theme.primary },
  sheetChipText: { fontSize: 12, color: theme.text, fontWeight: '600' },
  resolveBtn: { backgroundColor: theme.goldBg, borderWidth: 1, borderColor: '#E8D39E', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 12 },
  resolveBtnText: { fontSize: 12, fontWeight: '700', color: '#8A5A08' },
  sheetMsgBox: { backgroundColor: theme.goldBg, borderRadius: 8, padding: 10, marginTop: 10 },
  sheetMsgText: { fontSize: 12, color: '#7A5814', lineHeight: 18 },
  sheetBtn: { paddingVertical: 12, borderRadius: 10, alignItems: 'center', backgroundColor: '#F0F2F7' },
  sheetBtnText: { fontSize: 14, fontWeight: '700', color: theme.text },
  toast: { position: 'absolute', top: 70, left: 24, right: 24, backgroundColor: 'rgba(27,42,74,0.94)', padding: 11, borderRadius: 10, alignItems: 'center' },
  toastText: { color: '#fff', fontSize: 12, textAlign: 'center' },
});
