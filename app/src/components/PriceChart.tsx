import React, { useMemo, useState } from 'react';
import { LayoutChangeEvent, PanResponder, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { theme } from '../theme';
import { formatDateFull, formatPrice, formatTimeOnly } from '../utils';

export interface ChartSeries {
  label: string;
  color: string;
  points: { ts: number; value: number; sub?: number }[];
  dashed?: boolean;
}

interface Props {
  series: ChartSeries[];
  height?: number;
  unit?: string;
  suffix?: string; // '%'
  showGradient?: boolean;
  targetPrice?: number | null;
  avgPrice?: number | null;
  decimals?: number;
}

export default function PriceChart({
  series,
  height = 250,
  unit = '',
  suffix = '',
  showGradient = true,
  targetPrice,
  avgPrice,
  decimals,
}: Props) {
  const [width, setWidth] = useState(340);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const padLeft = 52;
  const padRight = 12;
  const padTop = 30;
  const padBottom = 32;
  const plotW = Math.max(width - padLeft - padRight, 10);
  const plotH = Math.max(height - padTop - padBottom, 10);

  const { minVal, maxVal, tsMin, tsMax, hasData } = useMemo(() => {
    let minV = Infinity;
    let maxV = -Infinity;
    let tMin = Infinity;
    let tMax = -Infinity;
    for (const s of series) {
      for (const p of s.points) {
        if (p.value < minV) minV = p.value;
        if (p.value > maxV) maxV = p.value;
        if (p.ts < tMin) tMin = p.ts;
        if (p.ts > tMax) tMax = p.ts;
      }
    }
    if (targetPrice != null && targetPrice > 0) {
      minV = Math.min(minV, targetPrice);
      maxV = Math.max(maxV, targetPrice);
    }
    const hasPoints = series.some((s) => s.points.length > 0);
    const safeTMin = Number.isFinite(tMin) ? tMin : Math.floor(Date.now() / 1000) - 86400;
    if (!Number.isFinite(minV)) return { minVal: 0, maxVal: 1, tsMin: safeTMin, tsMax: safeTMin + 86400, hasData: false };
    const span = maxV - minV || Math.max(Math.abs(maxV) * 0.02, 1);
    return {
      minVal: minV - span * 0.08,
      maxVal: maxV + span * 0.08,
      tsMin: safeTMin,
      tsMax: tMax > tMin ? tMax : safeTMin + 86400,
      hasData: hasPoints,
    };
  }, [series, targetPrice]);

  const xOf = (ts: number) => padLeft + ((ts - tsMin) / (tsMax - tsMin)) * plotW;
  const yOf = (v: number) => padTop + (1 - (v - minVal) / (maxVal - minVal)) * plotH;

  const primary = series[0];
  const primaryIdx =
    activeIndex !== null && primary && primary.points.length > 0
      ? Math.max(0, Math.min(primary.points.length - 1, activeIndex))
      : null;
  const activePoint = primary && primaryIdx !== null ? primary.points[primaryIdx] : null;

  // 为每条曲线找距离当前触摸时间点最近的点（多曲线时间戳不完全对齐时也能对齐）
  const activePerSeries = useMemo(() => {
    if (activePoint === null || activeIndex === null) return [];
    return series.map((s) => {
      let bestIdx = 0;
      let bestDist = Infinity;
      s.points.forEach((p, i) => {
        const d = Math.abs(p.ts - activePoint.ts);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      });
      return { s, p: s.points[bestIdx] };
    });
  }, [activeIndex, activePoint, series]);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => handleTouch(evt.nativeEvent.locationX),
        onPanResponderMove: (evt) => handleTouch(evt.nativeEvent.locationX),
        onPanResponderRelease: () => setTimeout(() => setActiveIndex(null), 1200),
        onPanResponderTerminate: () => setActiveIndex(null),
      }),
    [width, tsMin, tsMax, series]
  );

  function handleTouch(x: number) {
    if (!primary || primary.points.length === 0) return;
    const ratio = Math.max(0, Math.min(1, (x - padLeft) / plotW));
    const targetTs = tsMin + ratio * (tsMax - tsMin);
    let best = 0;
    let bestDist = Infinity;
    primary.points.forEach((p, i) => {
      const d = Math.abs(p.ts - targetTs);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    setActiveIndex(best);
  }

  function onLayout(e: LayoutChangeEvent) {
    setWidth(Math.max(240, e.nativeEvent.layout.width));
  }

  const gridCount = 4;
  const gridValues = Array.from({ length: gridCount + 1 }, (_, i) => minVal + ((maxVal - minVal) * i) / gridCount);
  const dec = decimals !== undefined ? decimals : maxVal > 2000 ? 0 : maxVal > 100 ? 1 : 2;

  // 年份分界线（每年 1 月 1 日）与起始年份标签
  const yearMarkers = useMemo(() => {
    if (!hasData) return { boundaries: [] as { ts: number; year: number; x: number }[], startYear: '' };
    const t0 = new Date(tsMin * 1000);
    const t1 = new Date(tsMax * 1000);
    const boundaries: { ts: number; year: number; x: number }[] = [];
    for (let y = t0.getFullYear() + 1; y <= t1.getFullYear(); y++) {
      const ts = new Date(y, 0, 1).getTime() / 1000;
      if (ts > tsMin && ts < tsMax) boundaries.push({ ts, year: y, x: xOf(ts) });
    }
    const firstBoundaryX = boundaries.length ? boundaries[0].x : Infinity;
    const startYear = firstBoundaryX - padLeft > 56 ? `${t0.getFullYear()}年` : '';
    return { boundaries, startYear };
  }, [hasData, tsMin, tsMax, plotW]);

  // 横轴刻度：与竖向网格线对齐，长周期显示 YYYY/MM，跨年短周期显示 YYYY/M/D，其余显示 M/D
  const xTicks = useMemo(() => {
    if (!hasData) return [] as { ts: number; x: number; label: string; anchor: 'start' | 'middle' | 'end' }[];
    const spanDays = (tsMax - tsMin) / 86400;
    const sameYear = new Date(tsMin * 1000).getFullYear() === new Date(tsMax * 1000).getFullYear();
    const useFullYear = !sameYear || spanDays > 150;
    const labelOf = (ts: number) => {
      const d = new Date(ts * 1000);
      if (spanDays >= 150) return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!sameYear) return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
      return `${d.getMonth() + 1}/${d.getDate()}`;
    };
    const edgeGap = useFullYear ? 66 : 46;
    const midGap = useFullYear ? 62 : 46;

    const leftX = padLeft;
    const rightX = width - padRight;
    const ticks: { ts: number; x: number; label: string; anchor: 'start' | 'middle' | 'end' }[] = [
      { ts: tsMin, x: leftX, label: labelOf(tsMin), anchor: 'start' },
    ];

    const candidates: number[] = [];
    if (spanDays >= 150) {
      // 按自然月生成候选刻度，元旦即为年份边界
      const start = new Date(tsMin * 1000);
      let y = start.getFullYear();
      let m = start.getMonth() + 1;
      while (true) {
        const t = new Date(y, m, 1).getTime() / 1000;
        if (t >= tsMax) break;
        candidates.push(t);
        m += 1;
        if (m > 11) {
          m = 0;
          y += 1;
        }
      }
    } else {
      for (let i = 1; i < 6; i++) {
        candidates.push(tsMin + ((tsMax - tsMin) * i) / 6);
      }
    }

    const acceptedX: number[] = [leftX];
    for (const ts of candidates) {
      const x = xOf(ts);
      if (rightX - x < edgeGap) continue;
      if (acceptedX.some((ax) => Math.abs(ax - x) < midGap)) continue;
      acceptedX.push(x);
      ticks.push({ ts, x, label: labelOf(ts), anchor: 'middle' });
    }
    ticks.push({ ts: tsMax, x: rightX, label: labelOf(tsMax), anchor: 'end' });
    return ticks;
  }, [hasData, tsMin, tsMax, plotW, width]);

  function buildPath(pts: { ts: number; value: number }[]) {
    if (!pts.length) return '';
    return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.ts).toFixed(1)},${yOf(p.value).toFixed(1)}`).join(' ');
  }

  return (
    <View style={{ width: '100%' }} onLayout={onLayout}>
      {/* 触摸提示框区域 */}
      <View style={styles.tooltipBar}>
        {activePoint ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <Text style={styles.tooltipDate}>
              {formatDateFull(activePoint.ts)} {formatTimeOnly(activePoint.ts)}
            </Text>
            {activePerSeries.map(({ s, p }, i) =>
              p ? (
                <View key={s.label + i} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <View style={[styles.legendDot, { backgroundColor: s.color }]} />
                  <Text style={[styles.tooltipVal, { color: s.color }]}>
                    {suffix ? `${p.value >= 0 && suffix === '%' ? '+' : ''}${p.value.toFixed(2)}${suffix}` : `${formatPrice(p.value, dec)}`}
                  </Text>
                </View>
              ) : null
            )}
          </View>
        ) : (
          <Text style={styles.hintText}>手指按住图表左右滑动，可查看任意时间点价格</Text>
        )}
      </View>

      <View {...responder.panHandlers} style={{ height }}>
        <Svg width={width} height={height}>
          <Defs>
            <LinearGradient id="grad0" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={primary?.color || theme.primary} stopOpacity={0.25} />
              <Stop offset="100%" stopColor={primary?.color || theme.primary} stopOpacity={0.0} />
            </LinearGradient>
          </Defs>

          {/* 水平网格与Y轴标签 */}
          {gridValues.map((v, i) => (
            <G key={i}>
              <Line
                x1={padLeft}
                x2={width - padRight}
                y1={yOf(v)}
                y2={yOf(v)}
                stroke="#EDF0F6"
                strokeWidth={1}
                strokeDasharray={i === 0 ? undefined : '3 4'}
              />
              <SvgText x={padLeft - 6} y={yOf(v) + 4} fontSize={10} fill={theme.muted} textAnchor="end">
                {suffix ? `${v.toFixed(1)}${suffix}` : formatPrice(v, dec)}
              </SvgText>
            </G>
          ))}

          {/* 横轴普通时间网格线 */}
          {xTicks.map(
            (t, i) =>
              i > 0 &&
              i < xTicks.length - 1 && (
                <Line
                  key={`xt-${i}`}
                  x1={t.x}
                  x2={t.x}
                  y1={padTop}
                  y2={padTop + plotH}
                  stroke="#F1F4F9"
                  strokeWidth={1}
                />
              )
          )}

          {/* 年份分界线与年份标签（1月1日加粗竖线） */}
          {yearMarkers.startYear !== '' && (
            <SvgText x={padLeft + 4} y={padTop - 8} fontSize={10} fontWeight="600" fill={theme.primary}>
              {yearMarkers.startYear}
            </SvgText>
          )}
          {yearMarkers.boundaries.map((b) => (
            <G key={`year-${b.year}`}>
              <Line
                x1={b.x}
                x2={b.x}
                y1={padTop}
                y2={padTop + plotH}
                stroke="#B8C4D9"
                strokeWidth={1.2}
                strokeDasharray="4 3"
              />
              <SvgText x={b.x + 4} y={padTop - 8} fontSize={10} fontWeight="700" fill={theme.primary}>
                {b.year}年
              </SvgText>
            </G>
          ))}

          {/* 区间均价虚线 */}
          {avgPrice != null && avgPrice >= minVal && avgPrice <= maxVal && (
            <G>
              <Line
                x1={padLeft}
                x2={width - padRight}
                y1={yOf(avgPrice)}
                y2={yOf(avgPrice)}
                stroke="#7C8BA1"
                strokeWidth={1}
                strokeDasharray="4 4"
              />
            </G>
          )}

          {/* 目标价提醒虚线 */}
          {targetPrice != null && targetPrice > 0 && targetPrice >= minVal && targetPrice <= maxVal && (
            <G>
              <Line
                x1={padLeft}
                x2={width - padRight}
                y1={yOf(targetPrice)}
                y2={yOf(targetPrice)}
                stroke={theme.accent}
                strokeWidth={1.2}
                strokeDasharray="5 3"
              />
              <SvgText x={width - padRight} y={yOf(targetPrice) - 4} fontSize={10} fill={theme.accent} textAnchor="end">
                目标价 {targetPrice}
              </SvgText>
            </G>
          )}

          {/* 面积填充（单系列时） */}
          {series.length === 1 && showGradient && hasData && primary.points.length > 1 && (
            <Path
              d={`${buildPath(primary.points)} L${xOf(primary.points[primary.points.length - 1].ts).toFixed(1)},${(
                padTop + plotH
              ).toFixed(1)} L${xOf(primary.points[0].ts).toFixed(1)},${(padTop + plotH).toFixed(1)} Z`}
              fill="url(#grad0)"
            />
          )}

          {/* 折线 */}
          {series.map((s, idx) =>
            s.points.length > 1 ? (
              <Path
                key={s.label + idx}
                d={buildPath(s.points)}
                fill="none"
                stroke={s.color}
                strokeWidth={series.length > 1 ? 2 : 2.3}
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={s.dashed ? '5 4' : undefined}
              />
            ) : s.points.length === 1 ? (
              <Circle key={s.label + idx} cx={xOf(s.points[0].ts)} cy={yOf(s.points[0].value)} r={4} fill={s.color} />
            ) : null
          )}

          {/* 十字线与数据点 */}
          {activePoint && (
            <G>
              <Line
                x1={xOf(activePoint.ts)}
                x2={xOf(activePoint.ts)}
                y1={padTop}
                y2={padTop + plotH}
                stroke={theme.primary}
                strokeWidth={1}
                opacity={0.5}
              />
              {activePerSeries.map(({ s, p }, i) =>
                p ? (
                  <G key={i}>
                    <Circle cx={xOf(p.ts)} cy={yOf(p.value)} r={5} fill="#fff" stroke={s.color} strokeWidth={2.5} />
                  </G>
                ) : null
              )}
            </G>
          )}
          {/* X轴时间刻度（在绘图区内底部，与竖线严格对齐） */}
          {hasData ? (
            xTicks.map((t, i) => (
              <SvgText
                key={`xl-${i}`}
                x={t.x}
                y={height - 9}
                fontSize={10}
                fill={theme.muted}
                textAnchor={t.anchor}
              >
                {t.label}
              </SvgText>
            ))
          ) : (
            <>
              <SvgText x={padLeft} y={height - 9} fontSize={10} fill={theme.muted} textAnchor="start">
                --
              </SvgText>
              <SvgText x={width - padRight} y={height - 9} fontSize={10} fill={theme.muted} textAnchor="end">
                --
              </SvgText>
            </>
          )}
        </Svg>
      </View>
      {!hasData && (
        <View
          style={[
            StyleSheet.absoluteFill,
            { top: 34, bottom: padBottom, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
          ]}
        >
          <Text style={styles.hintText}>暂无真实价格记录，可点击下方「录入价格」添加</Text>
        </View>
      )}
      {unit ? (
        <View style={styles.legendRow}>
          {series.map((s, i) => (
            <View key={i} style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: s.color }]} />
              <Text style={styles.legendText} numberOfLines={1}>
                {s.label}（{unit}）
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tooltipBar: {
    minHeight: 28,
    justifyContent: 'center',
    paddingHorizontal: 4,
    marginBottom: 2,
  },
  hintText: { fontSize: 11, color: theme.muted },
  tooltipDate: { fontSize: 12, fontWeight: '600', color: theme.text },
  tooltipVal: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  legendRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8, justifyContent: 'center' },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: 170 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: 11, color: theme.subtext },
});
