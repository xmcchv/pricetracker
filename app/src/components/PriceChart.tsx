import React, { useEffect, useMemo, useState } from 'react';
import { LayoutChangeEvent, PanResponder, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { theme } from '../theme';
import { formatDateFull, formatPrice, formatTimeOnly } from '../utils';
import type { CandlePoint } from '../types';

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
  /** 折线 / 日K蜡烛图（红涨绿跌） */
  chartMode?: 'line' | 'kline';
  /** 真实日K OHLC（如基础金价）；不传时按series每日点推算 */
  candles?: CandlePoint[];
  /** 可选成交量柱（分时图底部） */
  volumes?: { ts: number; value: number }[];
}

function localDayKey(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** 由折线点推算蜡烛：同一天多点为 开=首/收=末/高=最高/低=最低；单点为 开=前收/收=当日值 */
function deriveCandles(points: { ts: number; value: number }[]): CandlePoint[] {
  const out: CandlePoint[] = [];
  let prevClose: number | null = null;
  let i = 0;
  while (i < points.length) {
    const key = localDayKey(points[i].ts);
    const vals: { ts: number; value: number }[] = [];
    let j = i;
    while (j < points.length && localDayKey(points[j].ts) === key) {
      vals.push(points[j]);
      j++;
    }
    const close = vals[vals.length - 1].value;
    const open = vals.length > 1 ? vals[0].value : prevClose ?? close;
    let high = Math.max(open, close);
    let low = Math.min(open, close);
    for (const v of vals) {
      if (v.value > high) high = v.value;
      if (v.value < low) low = v.value;
    }
    out.push({ ts: vals[vals.length - 1].ts, open, high, low, close });
    prevClose = close;
    i = j;
  }
  return out;
}

function mergeCandles(arr: CandlePoint[]): CandlePoint {
  let high = -Infinity;
  let low = Infinity;
  for (const c of arr) {
    if (c.high > high) high = c.high;
    if (c.low < low) low = c.low;
  }
  return {
    ts: arr[arr.length - 1].ts,
    open: arr[0].open,
    high,
    low,
    close: arr[arr.length - 1].close,
  };
}

function groupCandles(list: CandlePoint[], keyOf: (ts: number) => string): CandlePoint[] {
  const buckets: CandlePoint[][] = [];
  let curKey = '';
  for (const c of list) {
    const k = keyOf(c.ts);
    if (k !== curKey) {
      buckets.push([c]);
      curKey = k;
    } else {
      buckets[buckets.length - 1].push(c);
    }
  }
  return buckets.map(mergeCandles);
}

/** 蜡烛过多时自动合并：日 -> 周 -> 月 -> 等分桶，保证红绿块清晰可辨 */
function aggregateCandles(list: CandlePoint[], maxBars = 120): CandlePoint[] {
  if (list.length <= maxBars) return list;
  const weekKey = (ts: number) => {
    const d = new Date(ts * 1000);
    const dow = (d.getDay() + 6) % 7;
    const mon = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow);
    return `${mon.getFullYear()}-${mon.getMonth()}-${mon.getDate()}`;
  };
  const monthKey = (ts: number) => {
    const d = new Date(ts * 1000);
    return `${d.getFullYear()}-${d.getMonth()}`;
  };
  const byWeek = groupCandles(list, weekKey);
  if (byWeek.length <= maxBars) return byWeek;
  const byMonth = groupCandles(list, monthKey);
  if (byMonth.length <= maxBars) return byMonth;
  const step = Math.ceil(byMonth.length / maxBars);
  const out: CandlePoint[] = [];
  for (let i = 0; i < byMonth.length; i += step) {
    out.push(mergeCandles(byMonth.slice(i, i + step)));
  }
  return out;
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
  chartMode = 'line',
  candles,
  volumes,
}: Props) {
  const [width, setWidth] = useState(340);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  useEffect(() => {
    setActiveIndex(null);
  }, [chartMode]);

  const padLeft = 52;
  const padRight = 12;
  const padTop = 30;
  const padBottom = 32;
  const plotW = Math.max(width - padLeft - padRight, 10);
  const plotH = Math.max(height - padTop - padBottom, 10);

  const primary = series[0];
  const isKline = chartMode === 'kline';

  const klineData = useMemo(() => {
    if (!isKline) return [] as CandlePoint[];
    let base: CandlePoint[] = [];
    if (candles && candles.length) {
      base = candles.filter((c) => c.close > 0 && c.high > 0 && c.low > 0 && c.open > 0);
    }
    if (!base.length && primary?.points?.length) base = deriveCandles(primary.points);
    return aggregateCandles(base, 120);
  }, [isKline, candles, primary]);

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
    for (const c of klineData) {
      if (c.low < minV) minV = c.low;
      if (c.high > maxV) maxV = c.high;
      if (c.ts < tMin) tMin = c.ts;
      if (c.ts > tMax) tMax = c.ts;
    }
    if (targetPrice != null && targetPrice > 0) {
      minV = Math.min(minV, targetPrice);
      maxV = Math.max(maxV, targetPrice);
    }
    const hasPoints = isKline ? klineData.length > 0 : series.some((s) => s.points.length > 0);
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
  }, [series, targetPrice, klineData, isKline]);

  const xOf = (ts: number) => padLeft + ((ts - tsMin) / (tsMax - tsMin)) * plotW;
  const yOf = (v: number) => padTop + (1 - (v - minVal) / (maxVal - minVal)) * plotH;

  const primaryIdx =
    activeIndex !== null && primary && primary.points.length > 0
      ? Math.max(0, Math.min(primary.points.length - 1, activeIndex))
      : null;
  const activePoint = !isKline && primary && primaryIdx !== null ? primary.points[primaryIdx] : null;
  const activeCandle =
    isKline && activeIndex !== null && klineData.length > 0
      ? klineData[Math.max(0, Math.min(klineData.length - 1, activeIndex))]
      : null;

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
    [width, tsMin, tsMax, series, isKline, klineData]
  );

  function handleTouch(x: number) {
    if (isKline) {
      if (!klineData.length) return;
      const ratio = Math.max(0, Math.min(1, (x - padLeft) / plotW));
      const targetTs = tsMin + ratio * (tsMax - tsMin);
      let best = 0;
      let bestDist = Infinity;
      klineData.forEach((p, i) => {
        const d = Math.abs(p.ts - targetTs);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      });
      setActiveIndex(best);
      return;
    }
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
    if (tsMax - tsMin < 30 * 86400) return { boundaries: [], startYear: '' };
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

  // 横轴刻度：分时显示 HH:mm；长周期显示 YYYY/MM，跨年短周期显示 YYYY/M/D，其余显示 M/D
  const xTicks = useMemo(() => {
    if (!hasData) return [] as { ts: number; x: number; label: string; anchor: 'start' | 'middle' | 'end' }[];
    const spanDays = (tsMax - tsMin) / 86400;
    const intraday = spanDays < 1.5;
    const sameYear = new Date(tsMin * 1000).getFullYear() === new Date(tsMax * 1000).getFullYear();
    const useFullYear = !sameYear || spanDays > 150;
    const labelOf = (ts: number) => {
      const d = new Date(ts * 1000);
      if (intraday) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      if (spanDays >= 150) return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!sameYear) return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
      return `${d.getMonth() + 1}/${d.getDate()}`;
    };
    const edgeGap = intraday ? 38 : useFullYear ? 66 : 46;
    const midGap = intraday ? 50 : useFullYear ? 62 : 46;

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
      const n = intraday ? 4 : 5;
      for (let i = 1; i < n; i++) {
        candidates.push(tsMin + ((tsMax - tsMin) * i) / n);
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

  const candleWidth = Math.max(1.6, Math.min(12, (plotW / Math.max(1, klineData.length)) * 0.62));

  return (
    <View style={{ width: '100%' }} onLayout={onLayout}>
      {/* 触摸提示框区域 */}
      <View style={styles.tooltipBar}>
        {activeCandle ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <Text style={styles.tooltipDate}>{formatDateFull(activeCandle.ts)}</Text>
            <Text style={[styles.tooltipVal, { color: theme.subtext }]}>开 {formatPrice(activeCandle.open, dec)}</Text>
            <Text style={[styles.tooltipVal, { color: theme.up }]}>高 {formatPrice(activeCandle.high, dec)}</Text>
            <Text style={[styles.tooltipVal, { color: theme.down }]}>低 {formatPrice(activeCandle.low, dec)}</Text>
            <Text
              style={[
                styles.tooltipVal,
                { color: activeCandle.close >= activeCandle.open ? theme.up : theme.down },
              ]}
            >
              收 {formatPrice(activeCandle.close, dec)}
            </Text>
          </View>
        ) : activePoint ? (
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
          {!isKline && avgPrice != null && avgPrice >= minVal && avgPrice <= maxVal && (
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

          {/* 成交量柱（分时图底部，仅折线模式） */}
          {!isKline && volumes && volumes.length > 0 && (() => {
            let maxVol = 0;
            for (const v of volumes) if (v.value > maxVol) maxVol = v.value;
            if (!(maxVol > 0)) return null;
            const volH = plotH * 0.16;
            const barW = Math.max(1, Math.min(6, (plotW / Math.max(1, volumes.length)) * 0.55));
            return volumes.map((v, i) => {
              if (!(v.value > 0)) return null;
              const h = Math.max(0.8, (v.value / maxVol) * volH);
              return (
                <Rect
                  key={`vol-${i}`}
                  x={xOf(v.ts) - barW / 2}
                  y={padTop + plotH - h}
                  width={barW}
                  height={h}
                  fill="#94A3B8"
                  opacity={0.35}
                />
              );
            });
          })()}

          {/* 折线模式 */}
          {!isKline && (
            <>
              {/* 面积填充（单系列时） */}
              {series.length === 1 && showGradient && hasData && primary && primary.points.length > 1 && (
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
            </>
          )}

          {/* K线模式：红涨绿跌蜡烛 */}
          {isKline &&
            klineData.map((c, idx) => {
              const up = c.close > c.open;
              const down = c.close < c.open;
              const color = up ? theme.up : down ? theme.down : theme.flat;
              const x = xOf(c.ts);
              const bodyTop = yOf(Math.max(c.open, c.close));
              const bodyBot = yOf(Math.min(c.open, c.close));
              const bodyH = Math.max(1.4, bodyBot - bodyTop);
              return (
                <G key={`k-${idx}`}>
                  <Line x1={x} x2={x} y1={yOf(c.high)} y2={yOf(c.low)} stroke={color} strokeWidth={1} />
                  <Rect x={x - candleWidth / 2} y={bodyTop} width={candleWidth} height={bodyH} fill={color} rx={candleWidth > 3 ? 1 : 0} />
                </G>
              );
            })}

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
          {activeCandle && (
            <G>
              <Line
                x1={xOf(activeCandle.ts)}
                x2={xOf(activeCandle.ts)}
                y1={padTop}
                y2={padTop + plotH}
                stroke={theme.primary}
                strokeWidth={1}
                opacity={0.5}
              />
              <Line
                x1={padLeft}
                x2={width - padRight}
                y1={yOf(activeCandle.close)}
                y2={yOf(activeCandle.close)}
                stroke={theme.primary}
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.45}
              />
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
          <Text style={styles.hintText}>{isKline ? '暂无可绘制的K线数据' : '暂无真实价格记录，可点击下方「录入价格」添加'}</Text>
        </View>
      )}
      {unit ? (
        <View style={styles.legendRow}>
          {isKline ? (
            <View style={styles.legendItem}>
              <Text style={styles.legendText}>日K线：红涨绿跌（{unit}）</Text>
            </View>
          ) : (
            series.map((s, i) => (
              <View key={i} style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: s.color }]} />
                <Text style={styles.legendText} numberOfLines={1}>
                  {s.label}（{unit}）
                </Text>
              </View>
            ))
          )}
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