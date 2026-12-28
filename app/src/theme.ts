export const theme = {
  bg: '#F4F6FA',
  card: '#FFFFFF',
  border: '#E6EAF2',
  text: '#16223B',
  subtext: '#6B768C',
  muted: '#9AA3B5',
  primary: '#1B2A4A',
  accent: '#C8962B',
  goldBg: '#FBF5E8',
  // 中国市场习惯：红涨绿跌
  up: '#E5484D',
  upBg: '#FDECEC',
  down: '#16A05D',
  downBg: '#E6F6EE',
  flat: '#6B768C',
  flatBg: '#EEF1F6',
  palette: ['#1B2A4A', '#C8962B', '#E5484D', '#16A05D', '#2B6CB0', '#805AD5', '#DD6B20', '#0D9488'],
};

export const CATEGORY_LABELS: Record<string, string> = {
  all: '全部',
  phone_new: '手机·新机',
  phone_used: '手机·二手',
  gold_spot: '基础金价',
  gold_bar: '黄金·金条',
  gold_jewelry: '黄金·首饰金',
  other: '其他物品',
};

export const CATEGORY_BADGE_COLORS: Record<string, { bg: string; fg: string }> = {
  phone_new: { bg: '#E8F0FE', fg: '#2B6CB0' },
  phone_used: { bg: '#E6F6EE', fg: '#15803D' },
  gold_spot: { bg: '#FBF3DB', fg: '#92600A' },
  gold_bar: { bg: '#F7EBD4', fg: '#925E0B' },
  gold_jewelry: { bg: '#FBEAE0', fg: '#C05621' },
  other: { bg: '#EFEEFC', fg: '#6B46C1' },
};
