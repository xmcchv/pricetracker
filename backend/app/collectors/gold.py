import re
from typing import Any

import httpx

from .base import BaseCollector, CollectError

TROY_OUNCE_GRAMS = 31.1034768

# 品牌首饰金默认“品牌溢价+工费”（元/克），会随品牌活动波动，用户可在添加/编辑时自行修改
BRAND_PRESETS: dict[str, dict[str, float]] = {
    "周大福": {"brand_premium": 150, "labor_fee": 30},
    "周生生": {"brand_premium": 140, "labor_fee": 35},
    "老凤祥": {"brand_premium": 135, "labor_fee": 30},
    "六福珠宝": {"brand_premium": 140, "labor_fee": 30},
    "菜百首饰": {"brand_premium": 75, "labor_fee": 15},
    "中国黄金": {"brand_premium": 65, "labor_fee": 20},
}


async def fetch_sina_gold() -> dict[str, float]:
    """从新浪财经行情接口获取贵金属与汇率行情（免登录公开行情）"""
    url = "https://hq.sinajs.cn/list=gds_AU9999,gds_AUTD,hf_XAU,fx_susdcny"
    headers = {"Referer": "https://finance.sina.com.cn", "User-Agent": "Mozilla/5.0"}
    async with httpx.AsyncClient(timeout=8.0) as client:
        resp = await client.get(url, headers=headers)
        resp.raise_for_status()
        text = resp.content.decode("gbk", errors="ignore")

    def parse_code(code: str) -> list[str]:
        m = re.search(rf'hq_str_{code}="([^"]*)"', text)
        return m.group(1).split(",") if m and m.group(1) else []

    out: dict[str, float] = {}
    au9999 = parse_code("gds_AU9999")
    autd = parse_code("gds_AUTD")
    xau = parse_code("hf_XAU")
    fx = parse_code("fx_susdcny")
    if au9999 and float(au9999[0]) > 0:
        out["au9999"] = float(au9999[0])
    if autd and float(autd[0]) > 0:
        out["autd"] = float(autd[0])
    if xau and float(xau[0]) > 0:
        out["xau_usd"] = float(xau[0])
    # fx_susdcny 第2项或第9项为现价
    for idx in (8, 1):
        if len(fx) > idx:
            try:
                v = float(fx[idx])
                if 5 < v < 10:
                    out["usdcny"] = v
                    break
            except ValueError:
                continue
    if "xau_usd" in out and "usdcny" in out:
        out["xau_cny"] = round(out["xau_usd"] * out["usdcny"] / TROY_OUNCE_GRAMS, 2)
    if not out:
        raise CollectError("新浪贵金属行情返回为空")
    return out


class GoldSpotCollector(BaseCollector):
    source_type = "gold_spot"

    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        spot = await fetch_sina_gold()
        ref = item.get("source_ref") or "au9999"
        if ref not in spot:
            raise CollectError(f"不支持的金价品种: {ref}")
        label = {
            "au9999": "上海金交所 Au99.99",
            "autd": "上海金交所 黄金T+D",
            "xau_cny": "伦敦现货黄金折算(美元金价×汇率/31.1035)",
        }.get(ref, ref)
        return spot[ref], f"实时行情：{label}（新浪行情）", spot
