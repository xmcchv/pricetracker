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
import time
import urllib.parse
from typing import Any, Optional
from zoneinfo import ZoneInfo

import httpx

from .base import BaseCollector, CollectError

BJ_TZ = ZoneInfo("Asia/Shanghai")
UA_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
}
MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1"
GOLD_QUOTE_HEADERS = {
    "User-Agent": MOBILE_UA,
    "Referer": "https://m.cngold.org/quote/gjs/jjs_hj9999.html",
}
GOLD_SPOT_QUOTE_CODES = {"au9999": "JO_71", "autd": "JO_9753"}
_GOLD_CANDLE_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}

# 银行投资金条预设（t-goldream section 编码 + 金投网/同花顺长历史代码）
BANK_BAR_PRESETS = [
    {"section": "bank-cmb", "name": "招商银行投资金条", "short": "招行投资", "color": "#B7791F", "cngoldCode": "JO_346445"},
    {"section": "ccb-longding", "name": "建设银行龙鼎金条", "short": "建行龙鼎", "color": "#2B6CB0", "cngoldCode": "JO_78648"},
    {"section": "bank-icbc", "name": "工商银行如意金条", "short": "工行如意", "color": "#C53030", "cngoldCode": "JO_78650"},
    {"section": "bank-boc", "name": "中国银行投资金条", "short": "中行金条", "color": "#2F855A", "cngoldCode": "JO_78649"},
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


async def fetch_cngold_bank_bar_history(code: str) -> list[tuple[str, float]]:
    """金投网/同花顺「国内实物黄金行情」银行金条历史日报价（建行/工行/中行约 2016 年起，招行约 2025-06 起）。"""
    by_day: dict[str, float] = {}
    total_pages = 1
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        page = 1
        while page <= total_pages and page <= 12:
            url = f"https://api.jijinhao.com/history/quote.htm?code={urllib.parse.quote(code)}&pageSize=500&currentPage={page}"
            last_err: Exception | None = None
            text = ""
            for attempt in range(2):
                try:
                    resp = await client.get(url, headers={**GOLD_QUOTE_HEADERS, "Accept": "application/json"})
                    resp.raise_for_status()
                    text = resp.text
                    last_err = None
                    break
                except Exception as e:
                    last_err = e
                    await asyncio.sleep(0.35 * (attempt + 1))
            if last_err:
                raise last_err
            try:
                parsed = json.loads(text)
            except Exception:
                raise CollectError("金投网历史行情返回格式异常")
            root = parsed[0] if isinstance(parsed, list) and parsed else parsed
            if not isinstance(root, dict) or not isinstance(root.get("data"), list):
                raise CollectError("金投网历史行情返回为空")
            try:
                pages = int(root.get("totalPage") or 1)
                if pages > 1:
                    total_pages = min(pages, 12)
            except (TypeError, ValueError):
                pass
            for row in root["data"]:
                q = (row or {}).get("quote") or {}
                day = str(q.get("q59") or "")[:10]
                try:
                    price = float(q.get("q1"))
                except (TypeError, ValueError):
                    continue
                if re.match(r"^20\d{2}-\d{2}-\d{2}$", day) and price > 100:
                    by_day[day] = round(price, 2)
            page += 1
            if page <= total_pages:
                await asyncio.sleep(0.18)
    out = sorted(by_day.items())
    if len(out) < 30:
        raise CollectError(f"金投网未返回足够的银行金条历史报价（{code}）")
    return out


def _extract_json_payload(text: str) -> Any:
    first = text.find("{")
    last = text.rfind("}")
    if first < 0 or last <= first:
        raise CollectError("行情接口返回格式异常")
    return json.loads(text[first : last + 1])


def _parse_gold_quote(quote_text: str, code: str) -> Optional[dict[str, Any]]:
    try:
        qj = _extract_json_payload(quote_text)
        q = (qj or {}).get(code)
        if not q:
            return None
        price = float(q.get("q6") or q.get("q63") or 0)
        prev_close = float(q.get("q2") or q.get("q64") or 0)
        if price <= 0 or prev_close <= 0:
            return None
        op = float(q.get("q1") or 0)
        high = float(q.get("q3") or 0)
        low = float(q.get("q4") or 0)
        change = price - prev_close
        return {
            "price": round(price, 2),
            "open": round(op if op > 0 else price, 2),
            "high": round(high if high > 0 else price, 2),
            "low": round(low if low > 0 else price, 2),
            "prevClose": round(prev_close, 2),
            "change": round(change, 2),
            "changePct": round(change / prev_close * 100, 2),
            "volume": float(q.get("q60") or 0),
            "time": int(q.get("time") or int(time.time() * 1000)),
        }
    except Exception:
        return None


async def fetch_gold_realtime_quote(ref: str) -> Optional[dict[str, Any]]:
    code = GOLD_SPOT_QUOTE_CODES.get(ref)
    if not code:
        return None
    async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
        resp = await client.get(f"https://api.jijinhao.com/quoteCenter/realTime.htm?codes={code}", headers=GOLD_QUOTE_HEADERS)
        resp.raise_for_status()
        return _parse_gold_quote(resp.text, code)


async def fetch_gold_intraday(ref: str) -> dict[str, Any]:
    """当日分时实时行情（含夜盘），返回结构对齐手机端 GoldIntradayResponse。"""
    code = GOLD_SPOT_QUOTE_CODES.get(ref)
    if not code:
        raise CollectError(f"暂不支持该金价品种的分时行情：{ref}")
    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
        resp = await client.get(f"https://api.jijinhao.com/sQuoteCenter/todayMin.htm?code={code}", headers=GOLD_QUOTE_HEADERS)
        resp.raise_for_status()
        min_text = resp.text
        quote_text = ""
        try:
            qresp = await client.get(f"https://api.jijinhao.com/quoteCenter/realTime.htm?codes={code}", headers=GOLD_QUOTE_HEADERS)
            qresp.raise_for_status()
            quote_text = qresp.text
        except Exception:
            pass

    min_json = _extract_json_payload(min_text)
    parsed_points: list[dict[str, Any]] = []
    for row in (min_json or {}).get("data") or []:
        try:
            price = float(row.get("price"))
            ts_ms = int(row.get("date") or 0)
            if price <= 0 or ts_ms <= 0:
                continue
            avg = float(row.get("avg_price") or 0)
            vol = float(row.get("volume") or 0)
            parsed_points.append({
                "ts": ts_ms // 1000,
                "time": str(row.get("time") or ""),
                "price": round(price, 2),
                "avg": round(avg if avg > 0 else price, 2),
                "volume": vol if vol > 0 else 0,
            })
        except (TypeError, ValueError, AttributeError):
            continue
    # 休市/节假日时源站会用昨收填满整个分时模板且成交量全为 0，此类伪分时不展示
    points = parsed_points if any(p["volume"] > 0 for p in parsed_points) else []

    quote = _parse_gold_quote(quote_text, code) if quote_text else None
    if not points and not quote:
        raise CollectError("当日分时行情暂未开盘或无数据")
    if quote and quote.get("time") and points:
        last = points[-1]
        if quote["time"] / 1000 > last["ts"] + 5:
            tstr = dt.datetime.fromtimestamp(quote["time"] / 1000, tz=BJ_TZ).strftime("%H:%M")
            points.append({
                "ts": int(quote["time"] // 1000),
                "time": tstr,
                "price": quote["price"],
                "avg": last["avg"],
                "volume": last["volume"],
            })
        elif quote["price"] > 0:
            points[-1] = {**last, "price": quote["price"]}
    return {"ref": ref, "code": code, "points": points, "quote": quote}


async def fetch_gold_daily_candles(ref: str) -> list[dict[str, Any]]:
    """现货黄金真实日K（开/高/低/收），Au99.99 可回溯至 2006 年；内存缓存 10 分钟。"""
    code = GOLD_SPOT_QUOTE_CODES.get(ref)
    if not code:
        raise CollectError(f"暂不支持该金价品种的日K：{ref}")
    cached = _GOLD_CANDLE_CACHE.get(code)
    if cached and time.time() - cached[0] < 600:
        return cached[1]
    url = f"https://api.jijinhao.com/sQuoteCenter/kDataList.htm?code={code}&pageSize=100"
    async with httpx.AsyncClient(timeout=25.0, follow_redirects=True) as client:
        resp = await client.get(url, headers=GOLD_QUOTE_HEADERS)
        resp.raise_for_status()
        text = resp.text
    j = _extract_json_payload(text)
    chunks = j.get("data") if isinstance(j, dict) and isinstance(j.get("data"), list) else []
    flat = chunks[0] if chunks and isinstance(chunks[0], list) else chunks
    now = int(time.time())
    by_ts: dict[int, dict[str, Any]] = {}
    for r in flat:
        m = re.match(r"^(\d{4})/(\d{1,2})/(\d{1,2})$", str((r or {}).get("day") or ""))
        try:
            op, high, low, close = (float(r.get(k)) for k in ("open", "high", "low", "close"))
        except (TypeError, ValueError, AttributeError):
            continue
        if not m or min(op, high, low, close) <= 0:
            continue
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        ts = int(dt.datetime(y, mo, d, 15, 0, tzinfo=BJ_TZ).timestamp())
        if ts > now:
            ts = now
        by_ts[ts] = {
            "ts": ts,
            "open": round(op, 2),
            "high": round(high, 2),
            "low": round(low, 2),
            "close": round(close, 2),
        }
    out = [by_ts[k] for k in sorted(by_ts)]
    if not out:
        raise CollectError("未获取到黄金日K数据")
    _GOLD_CANDLE_CACHE[code] = (time.time(), out)
    return out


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
