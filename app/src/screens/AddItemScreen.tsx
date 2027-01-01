import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api } from '../api';
import { theme } from '../theme';
import { useStore } from '../store';
import { detectEcommercePlatform } from '../local/collectors';

// 已验证支持真实每日挂牌价自动采集的品牌与银行金条
const REAL_JEWELRY_SOURCES: Record<string, { section: string; slug: string }> = {
  周大福: { section: 'zhoudafu', slug: 'chowtaifook' },
  周生生: { section: 'zhoushengsheng', slug: 'chowsangsang' },
  老凤祥: { section: 'laofengxiang', slug: 'laofengxiang' },
  老庙: { section: 'laomiao', slug: 'laomiao' },
};
const REAL_BAR_SOURCES = [
  { name: '招商银行投资金条', short: '招行投资', section: 'bank-cmb' },
  { name: '建设银行龙鼎金条', short: '建行龙鼎', section: 'ccb-longding' },
  { name: '工商银行如意金条', short: '工行如意', section: 'bank-icbc' },
  { name: '中国银行投资金条', short: '中行金条', section: 'bank-boc' },
];

const CONDITIONS = ['全新未拆', '99新', '95新', '9成新', '85新'];

interface AddToSpec {
  productId: number;
  kind: 'phone' | 'gold' | 'general';
  role: string;
  productName: string;
}

interface Props {
  editId?: number;
  addTo?: AddToSpec;
}

const ROLE_NAMES: Record<string, string> = {
  new: '全新价格',
  used: '二手价格',
  bar: '金条价格',
  jewelry: '首饰金价格',
  base: '基础金价',
  default: '价格项',
};

export default function AddItemScreen({ editId, addTo }: Props) {
  const { goBack, setTab, bumpDataVersion } = useStore();
  // 新商品模式
  const [productKind, setProductKind] = useState<'phone' | 'general'>('phone');
  const [productName, setProductName] = useState('');
  const [includeUsed, setIncludeUsed] = useState(true);

  // 通用/子项字段
  const [itemName, setItemName] = useState('');
  const [unit, setUnit] = useState('元/台');
  const [sourceType, setSourceType] = useState<'manual' | 'jd' | 'taobao' | 'xianyu' | 'url' | 'gold_spot'>('manual');
  const [sourceRef, setSourceRef] = useState('');
  const [initialPrice, setInitialPrice] = useState('');
  const [taobaoMeta, setTaobaoMeta] = useState<{
    itemId: string;
    sharePrice?: number;
    shareUrl?: string;
  } | null>(null);
  // 记录 initialPrice 是否来自刚识别出的真实报价（用户手动改价则恢复为手动录入来源）
  const [resolvedInitial, setResolvedInitial] = useState<{ note: string } | null>(null);
  const [usedInitPrice, setUsedInitPrice] = useState('');
  const [targetPrice, setTargetPrice] = useState('');
  const [note, setNote] = useState('');

  // 专属字段
  const [condition, setCondition] = useState('95新');
  const [brand, setBrand] = useState('周大福');
  const [baseGold, setBaseGold] = useState('au9999');
  const [pattern, setPattern] = useState('"price"\\s*:\\s*"?(\\d+(?:\\.\\d+)?)');
  const [xianyuApi, setXianyuApi] = useState('');
  const [goldManualMode, setGoldManualMode] = useState(false);
  const [barBankIdx, setBarBankIdx] = useState(0);

  const [loadingEdit, setLoadingEdit] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // 多链接比价价格项：编辑时同步店铺名与原链接
  const [editIsLink, setEditIsLink] = useState(false);
  const [editLinkShop, setEditLinkShop] = useState('');
  const [editLinkUrl, setEditLinkUrl] = useState('');
  const [editAdjust, setEditAdjust] = useState('');

  // 编辑模式初始化
  useEffect(() => {
    if (!editId) return;
    setLoadingEdit(true);
    api
      .history(editId, 0)
      .then((res) => {
        const it = res.item;
        setItemName(it.name);
        setUnit(it.unit);
        setSourceRef(it.source_ref || '');
        setSourceType(it.source_type as any);
        setTargetPrice(it.target_price ? String(it.target_price) : '');
        setNote(it.params?.note || '');
        setBrand(it.params?.brand || '周大福');
        setBaseGold(it.source_type === 'gold_spot' ? it.source_ref || 'au9999' : it.params?.base || 'au9999');
        setPattern(it.params?.pattern || pattern);
        setCondition(it.params?.condition || '95新');
        setXianyuApi(it.params?.xianyu_api_url || '');
        setGoldManualMode(it.source_type === 'manual' && (it.category === 'gold_bar' || it.category === 'gold_jewelry'));
        setEditIsLink(Boolean(it.params?.platform || it.params?.shop || it.params?.url));
        setEditLinkShop(it.params?.shop || '');
        setEditLinkUrl(it.params?.url || '');
        setEditAdjust(it.params?.adjust != null ? String(it.params.adjust) : '');
        setTaobaoMeta(
          it.source_type === 'taobao'
            ? {
                itemId: String(it.params?.taobao_item_id || ''),
                sharePrice: it.params?.share_price ? Number(it.params.share_price) : undefined,
                shareUrl: it.params?.share_url,
              }
            : null
        );
        setProductKind(it.category === 'other' ? 'general' : 'phone');
      })
      .finally(() => setLoadingEdit(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId]);

  // 向已有商品追加子项时初始化默认值
  useEffect(() => {
    if (!addTo) return;
    const r = addTo.role;
    if (r === 'new') {
      setItemName(`${addTo.productName} 全新报价`);
      setUnit('元/台');
      setSourceType('manual');
    } else if (r === 'used') {
      setItemName(`${addTo.productName} 二手·${condition}`);
      setUnit('元/台');
      setSourceType('xianyu');
    } else if (r === 'bar') {
      setItemName(REAL_BAR_SOURCES[barBankIdx]?.name || '招商银行投资金条');
      setUnit('元/克');
      setSourceType(goldManualMode ? 'manual' : 'gold_quote' as any);
    } else if (r === 'jewelry') {
      setItemName(`${brand}首饰金`);
      setUnit('元/克');
      setSourceType(goldManualMode ? 'manual' : 'gold_quote' as any);
    } else if (r === 'base') {
      const label = baseGold === 'autd' ? '黄金T+D（实时）' : baseGold === 'xau_cny' ? '伦敦金折算（实时）' : '沪金 Au99.99（实时）';
      setItemName(label);
      setUnit('元/克');
      setSourceType('gold_spot');
      setSourceRef(baseGold);
    } else {
      setItemName(`${addTo.productName} 价格`);
      setUnit('元');
      setSourceType('manual');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addTo, condition, brand, goldManualMode, baseGold, barBankIdx]);

  const handleResolvePlatform = async () => {
    const input = sourceRef.trim();
    if (!input) return setMessage('请先粘贴商品链接或整段分享文案');
    setResolving(true);
    setMessage(null);
    try {
      // 自动识别文案所属平台，即使页签选错也会自动纠正
      const detected = detectEcommercePlatform(input);
      const platform: 'jd' | 'taobao' = detected || (sourceType === 'taobao' ? 'taobao' : 'jd');
      if (platform !== sourceType) setSourceType(platform);

      if (platform === 'jd') {
        const r = await api.resolveJd(input);
        const nextName = (r.title || '').trim();
        setSourceRef(r.sku);
        setInitialPrice(String(r.price));
        setResolvedInitial({ note: `京东实时报价（链接识别，SKU:${r.sku}）` });
        setTaobaoMeta(null);
        if (!editId && !addTo) {
          setProductName((prev) => (prev.trim() ? prev : nextName.slice(0, 40)));
        } else {
          setItemName((prev) => (prev.trim() && !addTo ? prev : nextName));
        }
        setMessage(`京东识别成功：当前实时报价 ¥${r.price}（SKU ${r.sku}）`);
      } else {
        const r = await api.resolveTaobao(input);
        setSourceRef(r.sourceRef || `https://item.taobao.com/item.htm?id=${r.itemId}`);
        setTaobaoMeta({
          itemId: r.itemId,
          sharePrice: r.priceKind === 'share' && r.price ? r.price : undefined,
          shareUrl: r.shareUrl,
        });
        if (r.price != null && r.price > 0) {
          setInitialPrice(String(r.price));
          setResolvedInitial({ note: r.note || '淘宝分享链接附带标价' });
        }
        const nextName = (r.title || '').trim();
        if (!editId && !addTo) {
          setProductName((prev) => (prev.trim() ? prev : nextName.slice(0, 50)));
        } else {
          setItemName((prev) => (prev.trim() && !addTo ? prev : nextName));
        }
        setMessage(
          r.priceKind === 'share'
            ? `淘宝链接识别成功：¥${r.price}（分享链接附带标价，非实时接口价；实际到手价不同可直接改下方价格）`
            : r.priceKind === 'live'
              ? `淘宝识别成功：详情页实时报价 ¥${r.price}`
              : `淘宝商品已识别（ID ${r.itemId}），平台未开放免登录实时价，请手动填写当前价格`
        );
      }
    } catch (e: any) {
      setMessage(e.message || '链接解析失败');
    } finally {
      setResolving(false);
    }
  };

  const renderPriceInput = (label: string, placeholder?: string) => (
    <Field label={label}>
      <TextInput
        value={initialPrice}
        onChangeText={(v) => {
          setInitialPrice(v);
          setResolvedInitial(null);
        }}
        keyboardType="numeric"
        placeholder={placeholder || '如 7999'}
        style={styles.input}
      />
    </Field>
  );

  const renderPlatformLinkField = () => (
    <Field label={sourceType === 'taobao' ? '淘宝链接 / 短链 / 整段分享文案' : '京东链接 / 短链 / 整段分享文案（自动识别平台）'}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <TextInput
          value={sourceRef}
          onChangeText={setSourceRef}
          autoCapitalize="none"
          multiline
          numberOfLines={2}
          placeholder={
            sourceType === 'taobao'
              ? '直接粘贴淘宝分享文案（含 e.tb.cn 短链）或 item.taobao.com 链接'
              : '直接粘贴京东分享文案（含 3.cn 短链）、链接或 SKU'
          }
          style={[styles.input, { flex: 1, minHeight: 48 }]}
        />
        <TouchableOpacity style={styles.smallBtn} onPress={handleResolvePlatform} disabled={resolving}>
          <Text style={styles.smallBtnText}>{resolving ? '识别中' : '识别'}</Text>
        </TouchableOpacity>
      </View>
    </Field>
  );

  const taobaoParams = (): Record<string, any> => {
    if (sourceType !== 'taobao') return {};
    const refTrim = sourceRef.trim();
    const idFromRef = /[?&]id=(\d{6,20})/.exec(refTrim)?.[1] || (/^\d{6,20}$/.test(refTrim) ? refTrim : '');
    const itemId = taobaoMeta?.itemId || idFromRef;
    return {
      ...(itemId ? { taobao_item_id: itemId } : {}),
      ...(taobaoMeta?.sharePrice ? { share_price: taobaoMeta.sharePrice } : {}),
      ...(taobaoMeta?.shareUrl ? { share_url: taobaoMeta.shareUrl } : {}),
    };
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      if (editId) {
        // 编辑已有价格项
        const shop = editLinkShop.trim();
        const linkUrl = editLinkUrl.trim();
        const finalName = editIsLink ? shop || itemName.trim() : itemName.trim();
        if (!finalName) throw new Error(editIsLink ? '请填写店铺 / 渠道名称' : '请填写名称');
        const params: Record<string, any> = { note: note.trim() };
        if (editIsLink) {
          params.shop = shop || undefined;
          params.url = linkUrl || undefined;
          const adj = parseFloat(editAdjust);
          params.adjust = Number.isFinite(adj) && adj !== 0 ? Math.round(adj * 100) / 100 : undefined;
        }
        if (sourceType === 'manual') {
          const ip = parseFloat(initialPrice);
          if (ip > 0) params.manual_price = ip;
        }
        const body: Record<string, any> = {
          name: finalName,
          unit: unit.trim() || '元',
          source_type: sourceType,
          source_ref:
            sourceType === 'gold_spot'
              ? baseGold
              : editIsLink && linkUrl && (sourceType === 'manual' || sourceType === 'url')
                ? linkUrl
                : sourceRef.trim(),
          target_price: targetPrice.trim() ? parseFloat(targetPrice) : null,
          params,
        };
        // 保留原有 category 与附加参数
        const orig = await api.history(editId, 1);
        body.category = orig.item.category;
        body.params = {
          ...orig.item.params,
          ...params,
          ...(body.category === 'phone_used' ? { condition } : {}),
          ...(sourceType === 'url' ? { pattern } : {}),
          ...(sourceType === 'xianyu' && xianyuApi.trim() ? { xianyu_api_url: xianyuApi.trim() } : {}),
          ...taobaoParams(),
        };
        if (goldManualMode && (body.category === 'gold_bar' || body.category === 'gold_jewelry')) {
          body.source_type = 'manual';
          body.params.manual_price = parseFloat(initialPrice) || orig.stats.current || 0;
        }
        await api.updateItem(editId, body);
        if (sourceType === 'jd' || sourceType === 'taobao') {
          await api.refreshOne(editId);
        } else if (initialPrice.trim() && parseFloat(initialPrice) > 0) {
          await api.addPrice(editId, { price: parseFloat(initialPrice), note: '编辑时补充录入' });
        }
        bumpDataVersion();
        goBack();
        return;
      }

      if (addTo) {
        // 向已有商品追加价格项
        const params: Record<string, any> = { note: note.trim() };
        let category = 'other';
        let st: string = sourceType;
        let sref = sourceRef.trim();
        let unitFinal = unit.trim() || '元';

        if (addTo.role === 'new') {
          category = 'phone_new';
          unitFinal = '元/台';
          if (st === 'manual') {
            const ip = parseFloat(initialPrice);
            if (ip > 0) params.manual_price = ip;
          }
        } else if (addTo.role === 'used') {
          category = 'phone_used';
          unitFinal = '元/台';
          params.condition = condition;
          if (xianyuApi.trim()) params.xianyu_api_url = xianyuApi.trim();
        } else if (addTo.role === 'bar') {
          category = 'gold_bar';
          unitFinal = '元/克';
          if (goldManualMode) {
            st = 'manual';
            const ip = parseFloat(initialPrice);
            if (!(ip > 0)) throw new Error('手动牌价模式请填写当前金条价格');
            params.manual_price = ip;
          } else {
            const bp = REAL_BAR_SOURCES[barBankIdx] || REAL_BAR_SOURCES[0];
            st = 'gold_quote';
            sref = bp.section;
            params.section = bp.section;
            params.brand = bp.short;
            params.source_label = bp.name;
          }
        } else if (addTo.role === 'jewelry') {
          category = 'gold_jewelry';
          unitFinal = '元/克';
          params.brand = brand;
          if (goldManualMode) {
            st = 'manual';
            const ip = parseFloat(initialPrice);
            if (!(ip > 0)) throw new Error('手动牌价模式请填写门店当前首饰金牌价');
            params.manual_price = ip;
          } else {
            const js = REAL_JEWELRY_SOURCES[brand] || REAL_JEWELRY_SOURCES['周大福'];
            st = 'gold_quote';
            sref = js.section;
            params.section = js.section;
            params.jinjia_slug = js.slug;
            params.source_label = `${brand}首饰金`;
          }
        } else if (addTo.role === 'base') {
          category = 'gold_spot';
          unitFinal = '元/克';
          st = 'gold_spot';
          sref = baseGold;
        } else {
          category = 'other';
          if (st === 'manual') {
            const ip = parseFloat(initialPrice);
            if (ip > 0) params.manual_price = ip;
          } else if (st === 'url') {
            params.pattern = pattern;
          }
        }
        Object.assign(params, st === 'taobao' ? taobaoParams() : {});
        if (st === 'taobao' && !params.taobao_item_id) {
          throw new Error('请先点击「识别」解析淘宝链接，确认商品 ID 后再保存');
        }

        const body: Record<string, any> = {
          product_id: addTo.productId,
          role: addTo.role,
          name: itemName.trim() || `${addTo.productName}-${ROLE_NAMES[addTo.role]}`,
          category,
          unit: unitFinal,
          source_type: st,
          source_ref: sref,
          params,
          target_price: targetPrice.trim() ? parseFloat(targetPrice) : null,
          initial_price:
            (addTo.role === 'bar' || addTo.role === 'jewelry') && !goldManualMode
              ? undefined
              : initialPrice.trim() && parseFloat(initialPrice) > 0
                ? parseFloat(initialPrice)
                : undefined,
          initial_source: st !== 'manual' && resolvedInitial ? 'real' : undefined,
          initial_note: resolvedInitial?.note,
        };
        await api.createItem(body);
        bumpDataVersion();
        goBack();
        return;
      }

      // 新建商品
      if (!productName.trim()) throw new Error('请填写商品名称');
      const items: any[] = [];
      if (productKind === 'phone') {
        const manualNew = sourceType === 'manual';
        const newSt = manualNew ? 'manual' : sourceType === 'taobao' ? 'taobao' : 'jd';
        const newPrice = parseFloat(initialPrice);
        if (manualNew && !(newPrice > 0)) throw new Error('请填写全新当前价格（手动维护模式必填）');
        if (newSt === 'jd' && !sourceRef.trim()) throw new Error('请填写京东链接/SKU，或选择手动维护');
        const newParams: Record<string, any> = manualNew
          ? { manual_price: newPrice }
          : newSt === 'jd'
            ? { auto_title: false }
            : { ...taobaoParams(), auto_title: false };
        if (newSt === 'taobao' && !newParams.taobao_item_id) {
          throw new Error('请先点击「识别」解析淘宝链接，确认商品 ID 后再保存');
        }
        items.push({
          name: `${productName.trim()} 全新价`,
          category: 'phone_new',
          unit: '元/台',
          source_type: newSt,
          source_ref: manualNew ? '' : sourceRef.trim(),
          role: 'new',
          params: newParams,
          initial_price: newPrice > 0 ? newPrice : undefined,
          initial_source: !manualNew && resolvedInitial ? 'real' : undefined,
          initial_note: !manualNew && resolvedInitial ? resolvedInitial.note : undefined,
          target_price: targetPrice.trim() ? parseFloat(targetPrice) : null,
        });
        if (includeUsed) {
          const up = parseFloat(usedInitPrice);
          items.push({
            name: `${productName.trim()} 二手·${condition}`,
            category: 'phone_used',
            unit: '元/台',
            source_type: 'xianyu',
            source_ref: `${productName.trim()} ${condition}`,
            role: 'used',
            params: { condition },
            initial_price: up > 0 ? up : undefined,
          });
        }
      } else {
        if (!itemName.trim()) throw new Error('请填写商品名称');
        const params: Record<string, any> = { note: note.trim() };
        const ip = parseFloat(initialPrice);
        if (sourceType === 'manual') {
          if (ip > 0) params.manual_price = ip;
        } else if (sourceType === 'url') {
          params.pattern = pattern;
        } else {
          Object.assign(params, sourceType === 'taobao' ? taobaoParams() : {});
        }
        if (sourceType === 'taobao' && !params.taobao_item_id) {
          throw new Error('请先点击「识别」解析淘宝链接，确认商品 ID 后再保存');
        }
        const stFinal =
          sourceType === 'url' ? 'url' : sourceType === 'jd' ? 'jd' : sourceType === 'taobao' ? 'taobao' : 'manual';
        items.push({
          name: itemName.trim(),
          category: 'other',
          unit: unit.trim() || '元/件',
          source_type: stFinal,
          source_ref: sourceRef.trim(),
          role: 'default',
          params,
          initial_price: ip > 0 ? ip : undefined,
          initial_source: stFinal !== 'manual' && resolvedInitial ? 'real' : undefined,
          initial_note: resolvedInitial?.note,
          target_price: targetPrice.trim() ? parseFloat(targetPrice) : null,
        });
      }

      await api.createProduct({ name: productName.trim(), kind: productKind, items });
      bumpDataVersion();
      setTab('home');
    } catch (e: any) {
      setMessage(e.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  if (loadingEdit) {
    return (
      <SafeAreaView style={styles.safe}>
        <ActivityIndicator color={theme.primary} style={{ marginTop: 80 }} />
      </SafeAreaView>
    );
  }

  // ---------- 渲染：向已有商品添加子项 ----------
  if (addTo) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.header}>
          <TouchableOpacity onPress={goBack} style={{ marginRight: 10 }}>
            <Text style={styles.linkText}>‹ 返回</Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>添加{ROLE_NAMES[addTo.role] || '价格'}</Text>
            <Text style={styles.subtitle}>归属商品：{addTo.productName}</Text>
          </View>
        </View>
        <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 60 }}>
          <View style={styles.card}>
            {addTo.role === 'new' && (
              <>
                <Field label="报价来源">
                  <View style={styles.chipRow}>
                    {[
                      { k: 'manual', l: '手动维护（推荐）' },
                      { k: 'jd', l: '京东链接' },
                      { k: 'taobao', l: '淘宝链接' },
                    ].map((o) => (
                      <OptChip key={o.k} active={sourceType === o.k} label={o.l} onPress={() => setSourceType(o.k as any)} />
                    ))}
                  </View>
                </Field>
                {(sourceType === 'jd' || sourceType === 'taobao') && renderPlatformLinkField()}
                {renderPriceInput('当前全新到手价（元/台）', '识别后自动填入，也可手动填写')}
              </>
            )}

            {addTo.role === 'used' && (
              <>
                <Field label="成色">
                  <View style={styles.chipRow}>
                    {CONDITIONS.map((c) => (
                      <OptChip key={c} active={condition === c} label={c} onPress={() => setCondition(c)} />
                    ))}
                  </View>
                </Field>
                <Field label="当前二手参考价（元/台，可后续再补录）">
                  <TextInput value={initialPrice} onChangeText={setInitialPrice} keyboardType="numeric" placeholder="如 6980" style={styles.input} />
                </Field>
                <Field label="自建闲鱼均价接口 URL（可选，留空则手动/批量录入）">
                  <TextInput value={xianyuApi} onChangeText={setXianyuApi} autoCapitalize="none" placeholder="返回 {avg_price: 数字} 的接口地址" style={styles.input} />
                </Field>
              </>
            )}

            {addTo.role === 'bar' && (
              <>
                <Field label="数据来源">
                  <View style={styles.chipRow}>
                    <OptChip active={!goldManualMode} label="银行真实挂牌价（自动采集）" onPress={() => setGoldManualMode(false)} />
                    <OptChip active={goldManualMode} label="手动录入银行牌价" onPress={() => setGoldManualMode(true)} />
                  </View>
                </Field>
                {!goldManualMode ? (
                  <Field label="银行金条品种（真实历史序列自动导入）">
                    <View style={styles.chipRow}>
                      {REAL_BAR_SOURCES.map((b, i) => (
                        <OptChip key={b.section} active={barBankIdx === i} label={b.name} onPress={() => setBarBankIdx(i)} />
                      ))}
                    </View>
                  </Field>
                ) : (
                  <Field label="银行当前金条牌价（元/克，必填）">
                    <TextInput value={initialPrice} onChangeText={setInitialPrice} keyboardType="numeric" placeholder="如 789.50" style={styles.input} />
                  </Field>
                )}
              </>
            )}

            {addTo.role === 'jewelry' && (
              <>
                <Field label="品牌（真实挂牌价源）">
                  <View style={styles.chipRow}>
                    {Object.keys(REAL_JEWELRY_SOURCES).map((b) => (
                      <OptChip
                        key={b}
                        active={brand === b}
                        label={b}
                        onPress={() => setBrand(b)}
                      />
                    ))}
                  </View>
                </Field>
                <Field label="数据来源">
                  <View style={styles.chipRow}>
                    <OptChip active={!goldManualMode} label="真实挂牌价自动抓取" onPress={() => setGoldManualMode(false)} />
                    <OptChip active={goldManualMode} label="手动录入门店牌价" onPress={() => setGoldManualMode(true)} />
                  </View>
                </Field>
                {goldManualMode && (
                  <Field label="门店当前首饰金牌价（元/克，必填）">
                    <TextInput value={initialPrice} onChangeText={setInitialPrice} keyboardType="numeric" placeholder="如 1088" style={styles.input} />
                  </Field>
                )}
              </>
            )}

            {addTo.role === 'base' && (
              <Field label="金价品种（实时公开行情）">
                <View style={styles.chipRow}>
                  <OptChip active={baseGold === 'au9999'} label="Au99.99" onPress={() => setBaseGold('au9999')} />
                  <OptChip active={baseGold === 'autd'} label="黄金T+D" onPress={() => setBaseGold('autd')} />
                  <OptChip active={baseGold === 'xau_cny'} label="伦敦金折算" onPress={() => setBaseGold('xau_cny')} />
                </View>
              </Field>
            )}

            {addTo.role === 'default' && (
              <>
                <Field label="计价方式">
                  <View style={styles.chipRow}>
                    <OptChip active={sourceType === 'manual'} label="手动记录" onPress={() => setSourceType('manual')} />
                    <OptChip active={sourceType === 'jd'} label="京东链接" onPress={() => setSourceType('jd')} />
                    <OptChip active={sourceType === 'taobao'} label="淘宝链接" onPress={() => setSourceType('taobao')} />
                    <OptChip active={sourceType === 'url'} label="网页抓取" onPress={() => setSourceType('url')} />
                  </View>
                </Field>
                {(sourceType === 'jd' || sourceType === 'taobao') && renderPlatformLinkField()}
                {sourceType === 'url' && (
                  <>
                    <Field label="目标网页 URL">
                      <TextInput value={sourceRef} onChangeText={setSourceRef} autoCapitalize="none" style={styles.input} />
                    </Field>
                    <Field label="价格正则表达式">
                      <TextInput value={pattern} onChangeText={setPattern} autoCapitalize="none" style={styles.input} />
                    </Field>
                  </>
                )}
                <Field label="当前价格">
                  <TextInput value={initialPrice} onChangeText={setInitialPrice} keyboardType="numeric" style={styles.input} />
                </Field>
              </>
            )}

            {addTo.role !== 'base' && (
              <Field label="显示名称">
                <TextInput value={itemName} onChangeText={setItemName} style={styles.input} />
              </Field>
            )}
            <Field label="目标提醒价（可选）">
              <TextInput value={targetPrice} onChangeText={setTargetPrice} keyboardType="numeric" placeholder="留空不设置" style={styles.input} />
            </Field>
            <Field label="备注（成色细节、渠道等）">
              <TextInput value={note} onChangeText={setNote} placeholder="如：闲鱼个人卖家、箱说全、电池健康90%" style={styles.input} />
            </Field>
          </View>
          {message && (
            <View style={styles.msgBox}>
              <Text style={styles.msgText}>{message}</Text>
            </View>
          )}
          <TouchableOpacity style={styles.saveBtn} onPress={handleSave} disabled={saving}>
            <Text style={styles.saveBtnText}>{saving ? '保存中…' : '确认添加'}</Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ---------- 渲染：新建商品 / 编辑价格项 ----------
  const isEdit = !!editId;
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        {isEdit && (
          <TouchableOpacity onPress={goBack} style={{ marginRight: 10 }}>
            <Text style={styles.linkText}>‹ 返回</Text>
          </TouchableOpacity>
        )}
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{isEdit ? '编辑价格项' : '添加商品'}</Text>
          <Text style={styles.subtitle}>
            {isEdit ? '修改该价格项的来源、名称或目标价' : '添加后首页生成一条商品，点进默认看全新价，可跳转二手价；黄金已单独在首页专区跟踪'}
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 130 }}>
        {!isEdit && (
          <View style={styles.kindSwitch}>
            <TouchableOpacity
              style={[styles.kindSwitchBtn, productKind === 'phone' && styles.kindSwitchActive]}
              onPress={() => {
                setProductKind('phone');
                setUnit('元/台');
              }}
            >
              <Text style={[styles.kindSwitchText, productKind === 'phone' && { color: '#fff' }]}>手机类商品</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.kindSwitchBtn, productKind === 'general' && styles.kindSwitchActive]}
              onPress={() => {
                setProductKind('general');
                setUnit('元/件');
                setSourceType('manual');
              }}
            >
              <Text style={[styles.kindSwitchText, productKind === 'general' && { color: '#fff' }]}>其他商品</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={styles.card}>
          <View style={styles.tipBox}>
            <Text style={styles.tipText}>
              {isEdit
                ? '京东部分自营/国补商品会对非登录请求打码，遇到打码提示时建议改用手动维护电商到手价。'
                : productKind === 'phone'
                  ? '一个商品对应一个型号（如 iPhone 17 Pro 256G）。全新价格默认展示，二手价格在其详情页一键跳转查看。黄金无需在此添加，首页黄金专区可直接添加金条规格和首饰金品牌。'
                  : '跟踪任意非手机商品（如茅台、显卡、相机、家电），支持手动维护或网页/京东抓取。'}
            </Text>
          </View>

          {!isEdit ? (
            <>
              <Field label={productKind === 'phone' ? '商品名称（型号+容量）' : '商品名称'}>
                <TextInput
                  value={productName}
                  onChangeText={setProductName}
                  placeholder={productKind === 'phone' ? '如：iPhone 17 Pro 256G' : '如：飞天茅台 53度 500ml'}
                  style={styles.input}
                />
              </Field>

              {productKind === 'phone' ? (
                <>
                  {/* 全新价格配置 */}
                  <View style={styles.sectionBox}>
                    <Text style={styles.sectionBoxTitle}>全新价格（点进商品默认展示）</Text>
                    <Field label="全新价格来源">
                      <View style={styles.chipRow}>
                        <OptChip active={sourceType === 'manual'} label="手动维护电商价（推荐）" onPress={() => setSourceType('manual')} />
                        <OptChip active={sourceType === 'jd'} label="京东链接" onPress={() => setSourceType('jd')} />
                        <OptChip active={sourceType === 'taobao'} label="淘宝链接" onPress={() => setSourceType('taobao')} />
                      </View>
                    </Field>
                    {(sourceType === 'jd' || sourceType === 'taobao') && renderPlatformLinkField()}
                    {renderPriceInput('当前全新价格（元/台，手动模式必填）', '识别后自动填入，如 8199')}
                    <Field label="全新目标提醒价（可选，跌破时高亮）">
                      <TextInput value={targetPrice} onChangeText={setTargetPrice} keyboardType="numeric" placeholder="留空不设置" style={styles.input} />
                    </Field>
                  </View>

                  {/* 二手价格配置 */}
                  <View style={[styles.sectionBox, { backgroundColor: '#F4FBF7', borderColor: '#D5EFE0' }]}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text style={[styles.sectionBoxTitle, { color: '#15803D' }]}>二手价格（详情内跳转查看）</Text>
                      <Switch value={includeUsed} onValueChange={setIncludeUsed} trackColor={{ true: '#16A05D' }} />
                    </View>
                    {includeUsed && (
                      <>
                        <Field label="默认二手成色">
                          <View style={styles.chipRow}>
                            {CONDITIONS.map((c) => (
                              <OptChip key={c} active={condition === c} label={c} onPress={() => setCondition(c)} />
                            ))}
                          </View>
                        </Field>
                        <Field label="当前二手参考价（元/台，可选）">
                          <TextInput value={usedInitPrice} onChangeText={setUsedInitPrice} keyboardType="numeric" placeholder="如 7350（留空则先建空序列后补录）" style={styles.input} />
                        </Field>
                      </>
                    )}
                  </View>
                </>
              ) : (
                <>
                    <Field label="来源方式">
                      <View style={styles.chipRow}>
                        <OptChip active={sourceType === 'manual'} label="手动维护" onPress={() => setSourceType('manual')} />
                        <OptChip active={sourceType === 'jd'} label="京东链接" onPress={() => setSourceType('jd')} />
                        <OptChip active={sourceType === 'taobao'} label="淘宝链接" onPress={() => setSourceType('taobao')} />
                        <OptChip active={sourceType === 'url'} label="网页正则" onPress={() => setSourceType('url')} />
                      </View>
                    </Field>
                    {(sourceType === 'jd' || sourceType === 'taobao') && renderPlatformLinkField()}
                    {sourceType === 'url' && (
                      <Field label="网页 URL">
                        <TextInput value={sourceRef} onChangeText={setSourceRef} autoCapitalize="none" style={styles.input} />
                      </Field>
                    )}
                  {sourceType === 'url' && (
                    <Field label="价格正则表达式（第1个括号为价格）">
                      <TextInput value={pattern} onChangeText={setPattern} autoCapitalize="none" style={styles.input} />
                    </Field>
                  )}
                  <Field label="当前价格（可选）">
                    <TextInput value={initialPrice} onChangeText={setInitialPrice} keyboardType="numeric" placeholder="如 1699" style={styles.input} />
                  </Field>
                  <Field label="单位">
                    <TextInput value={unit} onChangeText={setUnit} style={styles.input} />
                  </Field>
                  <Field label="目标提醒价（可选）">
                    <TextInput value={targetPrice} onChangeText={setTargetPrice} keyboardType="numeric" placeholder="留空不设置" style={styles.input} />
                  </Field>
                  <Field label="备注">
                    <TextInput value={note} onChangeText={setNote} style={styles.input} />
                  </Field>
                </>
              )}
            </>
          ) : (
            /* 编辑已有价格项 */
            <>
              {editIsLink ? (
                <>
                  <Field label="店铺 / 渠道名称">
                    <TextInput
                      value={editLinkShop}
                      onChangeText={setEditLinkShop}
                      placeholder="如：京东自营 / 天猫官方旗舰店"
                      style={styles.input}
                    />
                  </Field>
                  <Field label="原链接 URL（用于比价列表「打开」跳转）">
                    <TextInput
                      value={editLinkUrl}
                      onChangeText={setEditLinkUrl}
                      autoCapitalize="none"
                      placeholder="https://..."
                      style={styles.input}
                    />
                  </Field>
                  <Field label="运费 / 券后调整（元，可选）">
                    <TextInput
                      value={editAdjust}
                      onChangeText={setEditAdjust}
                      keyboardType="numeric"
                      placeholder="如 +8 表示加运费，-20 表示券后优惠 20 元"
                      style={styles.input}
                    />
                  </Field>
                  {(sourceType === 'jd' || sourceType === 'taobao') && (
                    <Text style={[styles.muted, { marginBottom: 6 }]}>
                      京东/淘宝自动抓价仍按已识别的 SKU / 商品 ID 执行，修改链接只影响「打开」跳转地址。
                    </Text>
                  )}
                </>
              ) : (
                <Field label="名称">
                  <TextInput value={itemName} onChangeText={setItemName} style={styles.input} />
                </Field>
              )}
              {(sourceType === 'jd' || sourceType === 'taobao') && !editIsLink && renderPlatformLinkField()}
              {(sourceType === 'xianyu') && (
                <>
                  <Field label="成色">
                    <View style={styles.chipRow}>
                      {CONDITIONS.map((c) => (
                        <OptChip key={c} active={condition === c} label={c} onPress={() => setCondition(c)} />
                      ))}
                    </View>
                  </Field>
                  <Field label="自建闲鱼均价接口 URL（可选）">
                    <TextInput value={xianyuApi} onChangeText={setXianyuApi} autoCapitalize="none" style={styles.input} />
                  </Field>
                </>
              )}
              {sourceType === 'url' && (
                <Field label="价格正则表达式">
                  <TextInput value={pattern} onChangeText={setPattern} autoCapitalize="none" style={styles.input} />
                </Field>
              )}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <Field label="单位">
                    <TextInput value={unit} onChangeText={setUnit} style={styles.input} />
                  </Field>
                </View>
                <View style={{ flex: 1.4 }}>
                  <Field label="补充记录一笔价格">
                    <TextInput value={initialPrice} onChangeText={setInitialPrice} keyboardType="numeric" placeholder="选填" style={styles.input} />
                  </Field>
                </View>
              </View>
              <Field label="目标提醒价">
                <TextInput value={targetPrice} onChangeText={setTargetPrice} keyboardType="numeric" placeholder="留空取消" style={styles.input} />
              </Field>
              <Field label="备注">
                <TextInput value={note} onChangeText={setNote} style={styles.input} />
              </Field>
            </>
          )}

          {message && (
            <View style={styles.msgBox}>
              <Text style={styles.msgText}>{message}</Text>
            </View>
          )}

          <TouchableOpacity style={styles.saveBtn} onPress={handleSave} disabled={saving}>
            <Text style={styles.saveBtnText}>{saving ? '保存中…' : isEdit ? '保存修改' : '创建商品并开始跟踪'}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function OptChip({ active, label, onPress }: { active: boolean; label: string; onPress: () => void }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.optChip, active && styles.optChipActive]}>
      <Text style={[styles.optText, active && { color: '#fff' }]}>{label}</Text>
    </TouchableOpacity>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={{ marginBottom: 12, marginTop: 8 }}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: theme.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  title: { fontSize: 22, fontWeight: '800', color: theme.text },
  subtitle: { fontSize: 12, color: theme.subtext, marginTop: 4, lineHeight: 18 },
  kindSwitch: { flexDirection: 'row', backgroundColor: '#E8ECF4', borderRadius: 12, padding: 4, marginBottom: 12 },
  kindSwitchBtn: { flex: 1, paddingVertical: 10, borderRadius: 9, alignItems: 'center' },
  kindSwitchActive: { backgroundColor: theme.primary },
  kindSwitchText: { fontSize: 14, fontWeight: '700', color: theme.subtext },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, borderWidth: 1, borderColor: theme.border },
  tipBox: { backgroundColor: '#F3F6FC', borderRadius: 10, padding: 10, marginBottom: 4 },
  tipText: { fontSize: 12, color: '#334E7A', lineHeight: 18 },
  sectionBox: { backgroundColor: '#F8FAFF', borderRadius: 12, padding: 12, marginTop: 8, marginBottom: 8, borderWidth: 1, borderColor: '#E3EAFB' },
  sectionBoxTitle: { fontSize: 13, fontWeight: '800', color: theme.primary },
  label: { fontSize: 12, fontWeight: '700', color: theme.text, marginBottom: 6 },
  input: { borderWidth: 1, borderColor: theme.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: theme.text, backgroundColor: '#FBFCFE' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  smallBtn: { backgroundColor: theme.goldBg, paddingHorizontal: 12, borderRadius: 10, justifyContent: 'center', borderWidth: 1, borderColor: '#E8D39E' },
  smallBtnText: { color: '#8A5A08', fontSize: 12, fontWeight: '700' },
  muted: { fontSize: 12, color: theme.subtext, flex: 1 },
  optChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: '#F1F3F8' },
  optChipActive: { backgroundColor: theme.primary },
  optText: { fontSize: 12, color: theme.text, fontWeight: '600' },
  msgBox: { backgroundColor: theme.goldBg, padding: 10, borderRadius: 8, marginVertical: 6 },
  msgText: { fontSize: 12, color: '#7A5814', lineHeight: 18 },
  saveBtn: { backgroundColor: theme.primary, borderRadius: 12, paddingVertical: 14, alignItems: 'center', marginTop: 10 },
  saveBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  linkText: { fontSize: 15, color: theme.primary, fontWeight: '700' },
});
