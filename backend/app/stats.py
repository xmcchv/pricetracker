import math
from collections import defaultdict
from typing import Any


def compute_stats(points: list[dict[str, Any]], target_price: float | None = None, target_direction: str = "below") -> dict[str, Any]:
    if not points:
        return {
            "count": 0,
            "current": None,
            "high": None,
            "low": None,
            "avg": None,
            "change": None,
            "change_pct": None,
            "volatility_pct": None,
            "low_percentile": None,
            "target_hit": False,
        }
    prices = [p["price"] for p in points]
    current = prices[-1]
    high = max(prices)
    low = min(prices)
    avg = sum(prices) / len(prices)
    first = prices[0]
    change = current - first
    change_pct = (change / first * 100) if first else 0.0

    # 波动率：相邻记录收益率标准差（百分比）
    returns = [(prices[i] - prices[i - 1]) / prices[i - 1] for i in range(1, len(prices)) if prices[i - 1] > 0]
    if len(returns) >= 2:
        m = sum(returns) / len(returns)
        vol = math.sqrt(sum((r - m) ** 2 for r in returns) / (len(returns) - 1)) * 100
    else:
        vol = 0.0

    # 当前价格低于历史百分之多少的价格点（越大代表越接近历史低位，参考“什么值得买”价格分位）
    below_count = sum(1 for p in prices if p >= current)
    low_percentile = below_count / len(prices) * 100

    target_hit = False
    if target_price:
        target_hit = current <= target_price if target_direction == "below" else current >= target_price

    return {
        "count": len(prices),
        "current": round(current, 2),
        "high": round(high, 2),
        "low": round(low, 2),
        "avg": round(avg, 2),
        "change": round(change, 2),
        "change_pct": round(change_pct, 2),
        "volatility_pct": round(vol, 2),
        "low_percentile": round(low_percentile, 1),
        "last_ts": points[-1]["ts"],
        "target_hit": target_hit,
    }


def downsample(points: list[dict[str, Any]], max_points: int = 240) -> list[dict[str, Any]]:
    """按时间桶聚合，控制图表点数，同时保留最高/最低包络信息"""
    if len(points) <= max_points:
        return points
    bucket_size = len(points) / max_points
    out: list[dict[str, Any]] = []
    for i in range(max_points):
        chunk = points[int(i * bucket_size): max(int((i + 1) * bucket_size), int(i * bucket_size) + 1)]
        if not chunk:
            continue
        # 用桶内均值做平滑连线，并附带桶内极值
        avg_price = sum(p["price"] for p in chunk) / len(chunk)
        rep = dict(chunk[-1])
        rep["price"] = round(avg_price, 2)
        rep["bucket_high"] = max(p["price"] for p in chunk)
        rep["bucket_low"] = min(p["price"] for p in chunk)
        out.append(rep)
    return out


def daily_close_series(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按天对齐（取每天最后一条记录），用于多物品归一化对比"""
    by_day: dict[str, dict[str, Any]] = {}
    for p in points:
        day = time_day(p["ts"])
        by_day[day] = p
    return [{"day": d, "price": by_day[d]["price"], "ts": by_day[d]["ts"], "source": by_day[d]["source"]} for d in sorted(by_day)]


def time_day(ts: int) -> str:
    import datetime

    return datetime.datetime.fromtimestamp(ts).strftime("%Y-%m-%d")


def summarize_items(items: list[dict[str, Any]], range_days: int = 30) -> list[dict[str, Any]]:
    """首页卡片聚合：现价、7日涨跌、区间统计、迷你走势"""
    from . import db

    result = []
    for item in items:
        pts = db.get_points(item["id"], days=max(range_days, 35))
        # 对纯实时采集且尚无记录的物品保持空，前端显示“待采集”
        stats_30 = compute_stats(pts[-2000:] if range_days >= 30 else [p for p in pts if p["ts"] >= (pts[-1]["ts"] if pts else 0) - range_days * 86400], item.get("target_price"), item.get("target_direction", "below"))
        now_ts = pts[-1]["ts"] if pts else 0
        pts_7 = [p for p in pts if p["ts"] >= now_ts - 7 * 86400] if pts else []
        pts_range = [p for p in pts if p["ts"] >= now_ts - range_days * 86400] if pts else []
        st7 = compute_stats(pts_7) if pts_7 else {}
        st_range = compute_stats(pts_range, item.get("target_price"), item.get("target_direction", "below")) if pts_range else stats_30
        spark = downsample(pts_range, 40) if pts_range else []
        result.append(
            {
                "item": item,
                "latest": pts[-1] if pts else None,
                "change_7d_pct": st7.get("change_pct"),
                "change_7d": st7.get("change"),
                "stats_range": st_range,
                "spark": [{"ts": p["ts"], "price": p["price"]} for p in spark],
            }
        )
    return result
