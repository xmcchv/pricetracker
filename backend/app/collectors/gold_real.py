"""真实黄金历史行情采集：
1. 上海黄金交易所官网「每日行情」：Au99.99 / Au(T+D) 官方日收盘价（2024-01-01 起）。
2. t-goldream（金小秘）：各银行投资金条、品牌首饰金的公开挂牌价日序列（支持 365 天）。
3. 金价网 jinjia.com.cn：品牌首饰金每日挂牌价历史页（最近 100 条，含当天最新挂牌价）。
所有数据均为公开发布的真实报价，不做溢价公式估算。
"""
import asyncio
import datetime as dt
import json
import re
import urllib.parse
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

from .base import BaseCollector, CollectError

BJ_TZ = ZoneInfo("Asia/Shanghai")
UA_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
}

# 银行投资金条预设（t-goldream section 编码）
BANK_BAR_PRESETS = [
    {"section": "bank-cmb", "name": "招商银行投资金条", "short": "招行投资", "color": "#B7791F"},
    {"section": "ccb-longding", "name": "建设银行龙鼎金条", "short": "建行龙鼎", "color": "#2B6CB0"},
    {"section": "bank-icbc", "name": "工商银行如意金条", "short": "工行如意", "color": "#C53030"},
    {"section": "bank-boc", "name": "中国银行投资金条", "short": "中行金条", "color": "#2F855A"},
]

# 首饰金品牌预设（t-goldream section + jinjia.com.cn slug）
JEWELRY_BRAND_PRESETS = [
    {"section": "zhoudafu", "slug": "chowtaifook", "brand": "周大福", "name": "周大福首饰金", "color": "#C05621"},
    {"section": "zhoushengsheng", "slug": "chowsangsang", "brand": "周生生", "name": "周生生首饰金", "color": "#B7791F"},
    {"section": "laofengxiang", "slug": "laofengxiang", "brand": "老凤祥", "name": "老凤祥首饰金", "color": "#DD6B20"},
    {"section": "laomiao", "slug": "laomiao", "brand": "老庙", "name": "老庙首饰金", "color": "#9C4221"},
]


async def fetch_tgd_bars(section: str, rng: int = 365) -> list[tuple[str, float]]:
    """从 t-goldream 页面内嵌 __PS_KLINES__ 与历史表格提取每日挂牌价 (YYYY-MM-DD, price)。"""
    url = f"https://t-goldream.com/gold-price?section={urllib.parse.quote(section)}&range={rng}"
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        resp = await client.get(url, headers=UA_HEADERS)
        resp.raise_for_status()
        t = resp.text

    by_day: dict[str, float] = {}
    m = re.search(r"window\.__PS_KLINES__\s*=\s*(\{.*?\});", t, re.S)
    if m:
        data = json.loads(m.group(1))
        for b in data.get("bars", []):
            try:
                ts = int(b[0])
                close = float(b[4])
                if close <= 100:
                    continue
                dstr = dt.datetime.fromtimestamp(ts, tz=BJ_TZ).strftime("%Y-%m-%d")
                by_day[dstr] = round(close, 2)
            except (ValueError, TypeError, IndexError):
                continue

    # 近 30 个交易日表格（有时比内嵌序列更新）
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", t, re.S):
        cells = [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", c)).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
        if len(cells) >= 2 and re.match(r"^20\d{2}-\d{2}-\d{2}$", cells[0]):
            try:
                price = float(cells[1].replace(",", ""))
                if price > 100:
                    by_day[cells[0]] = round(price, 2)
            except ValueError:
                continue

    if not by_day:
        raise CollectError(f"金条/首饰金页面未解析到历史挂牌序列：{section}")
    return sorted(by_day.items())


async def fetch_jinjia_history(slug: str) -> list[tuple[str, float]]:
    """从金价网品牌历史页提取真实每日黄金饰品挂牌价（只取 .new 列，排除铂金列）。"""
    url = f"https://www.jinjia.com.cn/{slug}/history.html"
    last_err: Exception | None = None
    for attempt in range(3):
        try:
            async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                resp = await client.get(url, headers=UA_HEADERS)
                resp.raise_for_status()
                t = resp.text
            break
        except Exception as e:
            last_err = e
            if attempt == 2:
                raise last_err
            await asyncio.sleep(1.0 * (attempt + 1))

    by_day: dict[str, float] = {}
    dlist = re.search(r'<ul[^>]*id="dlist"[^>]*>(.*?)</ul>', t, re.S)
    block = dlist.group(1) if dlist else t
    for li in re.findall(r"<li[^>]*>(.*?)</li>", block, re.S):
        m_price = re.search(r'class="new"[^>]*>.*?<span[^>]*class="npx"[^>]*>\s*([\d.]+)\s*</span>', li, re.S)
        m_time = re.search(r'class="time"[^>]*>\s*(20\d{2}-\d{2}-\d{2})\s*</div>', li, re.S)
        if m_price and m_time:
            price = float(m_price.group(1))
            if price > 100:
                by_day[m_time.group(1)] = round(price, 2)
    if not by_day:
        raise CollectError(f"金价网品牌历史页未解析到报价：{slug}")
    return sorted(by_day.items())


def _month_windows(start_ymd: str, end_ymd: str) -> list[tuple[str, str]]:
    y, m, _ = map(int, start_ymd.split("-"))
    ey, em, _ = map(int, end_ymd.split("-"))
    out = []
    while (y, m) <= (ey, em):
        first = dt.date(y, m, 1)
        last_day = (dt.date(y + (1 if m == 12 else 0), 1 if m == 12 else m + 1, 1) - dt.timedelta(days=1)).day
        last = dt.date(y, m, last_day)
        s = max(first, dt.date.fromisoformat(start_ymd))
        e = min(last, dt.date.fromisoformat(end_ymd))
        out.append((s.isoformat(), e.isoformat()))
        if m == 12:
            y, m = y + 1, 1
        else:
            m += 1
    return out


async def _sge_page(client: httpx.AsyncClient, inst_id: str, s: str, e: str, page: int) -> tuple[list[tuple[str, float]], list[int]]:
    inst_q = urllib.parse.quote(inst_id, safe="")
    url = f"https://www.sge.com.cn/sjzx/quotation_daily_new?start_date={s}&end_date={e}&inst_ids={inst_q}&p={page}"
    resp = await client.get(url, headers={**UA_HEADERS, "Referer": "https://www.sge.com.cn/sjzx/quotation_daily_new"})
    resp.raise_for_status()
    t = resp.text
    out: list[tuple[str, float]] = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", t, re.S):
        cells = [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", c)).strip() for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
        # 列：序号, 日期, 合约, 开盘价, 最高价, 最低价, 收盘价, ...
        if len(cells) >= 7 and re.match(r"^20\d{2}-\d{2}-\d{2}$", cells[1]) and cells[2] == inst_id:
            try:
                close = float(cells[6].replace(",", ""))
                if close > 100:
                    out.append((cells[1], round(close, 2)))
            except ValueError:
                continue
    page_nums = [int(p) for p in re.findall(r"gotoPage\('[^']*p=','(\d+)'\)", t)]
    return out, page_nums


async def fetch_sge_official_closes(inst_id: str, start_ymd: str = "2024-01-01", end_ymd: Optional[str] = None) -> list[tuple[str, float]]:
    """上海黄金交易所官网每日行情官方收盘价（按月分段 + 翻页，规避单次查询跨度限制）。"""
    end_ymd = end_ymd or dt.datetime.now(tz=BJ_TZ).strftime("%Y-%m-%d")
    windows = _month_windows(start_ymd, end_ymd)
    by_day: dict[str, float] = {}

    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        sem = asyncio.Semaphore(6)

        async def fetch_window(s: str, e: str) -> None:
            async with sem:
                for attempt in range(3):
                    try:
                        rows, pages = await _sge_page(client, inst_id, s, e, 1)
                        extra_pages = [p for p in sorted(set(pages)) if p > 1]
                        for p in extra_pages:
                            r2, _ = await _sge_page(client, inst_id, s, e, p)
                            rows.extend(r2)
                        for dstr, price in rows:
                            by_day[dstr] = price
                        return
                    except Exception:
                        if attempt == 2:
                            raise
                        await asyncio.sleep(0.8 * (attempt + 1))

        await asyncio.gather(*(fetch_window(s, e) for s, e in windows))

    if not by_day:
        raise CollectError(f"上金所官网未返回 {inst_id} 历史每日行情")
    return sorted(by_day.items())


class GoldQuoteCollector(BaseCollector):
    """真实金条/首饰金挂牌价采集器（非溢价公式估算）。"""

    source_type = "gold_quote"

    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        params = item.get("params") or {}
        section = params.get("section") or item.get("source_ref")
        if not section:
            raise CollectError("缺少金条/首饰金真实挂牌价 section 参数")

        # 首饰金优先取金价网最新挂牌记录（更新更快、含今天）
        slug = params.get("jinjia_slug")
        candidates: list[tuple[str, float]] = []
        if slug:
            try:
                candidates = await fetch_jinjia_history(slug)
            except Exception:
                candidates = []

        if not candidates:
            bars = await fetch_tgd_bars(section, rng=90)
            candidates = bars

        day_str, price = candidates[-1]
        label = params.get("source_label") or item.get("name") or section
        note = f"{label} {day_str} 公开挂牌价（真实报价）"
        return price, note, {"quote_date": day_str, "source_label": label}
