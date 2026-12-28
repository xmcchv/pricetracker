import React from 'react';
import Svg, { Path, Polygon } from 'react-native-svg';

interface Props {
  data: { price: number }[];
  color: string;
  width?: number;
  height?: number;
}

export default function Sparkline({ data, color, width = 100, height = 42 }: Props) {
  if (!data || data.length < 2) {
    return (
      <Svg width={width} height={height}>
        <Path d={`M0,${height / 2} L${width},${height / 2}`} stroke="#CBD5E1" strokeWidth={1.5} strokeDasharray="3 3" />
      </Svg>
    );
  }
  const prices = data.map((d) => d.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || 1;
  const pad = 4;
  const pts = data.map((d, i) => {
    const x = (i / (data.length - 1)) * width;
    const y = height - pad - ((d.price - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const linePath = `M${pts.join(' L')}`;
  const areaPoints = `0,${height} ${pts.join(' ')} ${width},${height}`;
  return (
    <Svg width={width} height={height}>
      <Polygon points={areaPoints} fill={color} opacity={0.1} />
      <Path d={linePath} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
    </Svg>
  );
}
