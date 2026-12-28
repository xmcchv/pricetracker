import html
import re
from typing import Any

import httpx

from .base import BaseCollector, CollectError


def extract_sku(text: str) -> str:
    text = text.strip()
    if re.fullmatch(r"\d{6,20}", text):
        return text
    for pat in (
        r"item\.jd\.com/(\d+)\.html",
        r"item\.m\.jd\.com/product/(\d+)\.html",
        r"[?&](?:sku|wareId|skuId)=(\d+)",
        r"skuIds?=J?_(\d+)",
    ):
        m = re.search(pat, text)
        if m:
            return m.group(1)
    raise CollectError("未能从输入中识别京东 SKU，请输入商品链接或纯数字 SKU")


def parse_mobile_page(text: str) -> tuple[float | None, str, bool]:
    """解析移动页，返回 (价格, 标题, 是否被平台打码)"""
    tm = re.search(r"<title>(.*?)</title>", text, re.S)
    title = ""
    if tm:
        title = html.unescape(tm.group(1)).strip()
        title = re.sub(r"[-_ ]*京东.*$", "", title).strip()
        title = re.sub(r"【[^】]*】", "", title).strip()

    # 检查是否存在 ? 打码或私用区字体混淆
    masked_match = re.search(r'"jdPrice"\s*:\s*"([^"]*\?[^"]*)"', text)
    is_masked = bool(masked_match)

    # 只接受干净的数值格式（例如 "1699.00"），拒绝截断 7??9 得到的 7 以及 1/8 元占位值
    candidates = re.findall(r'"jdPrice"\s*:\s*"(\d{2,7}\.\d{1,2})"', text)
    price = None
    for c in candidates:
        v = float(c)
        if v >= 2.0:
            price = v
            break
    return price, title, is_masked


async def fetch_jd_price(sku: str) -> tuple[float, str]:
    url = f"https://item.m.jd.com/product/{sku}.html"
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) "
            "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1"
        ),
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Accept-Encoding": "gzip",
    }
    last_err = "未知错误"
    async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
        for _ in range(2):
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
            price, title, masked = parse_mobile_page(resp.text)
            if price is not None:
                return price, title or f"京东商品 {sku}"
            last_err = (
                f"京东当前对商品 {sku} 返回打码价格（部分自营/补贴商品存在风控限制）。"
                "请使用手动录入记录实际到手价，或为该物品配置可直连的第三方价格接口。"
            )
            if not masked:
                last_err = f"京东商品 {sku} 未解析到价格，可能已下架或触发验证。可改用手动录入。"
    raise CollectError(last_err)


class JDCollector(BaseCollector):
    source_type = "jd"

    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        sku = extract_sku(item.get("source_ref") or (item.get("params") or {}).get("url", ""))
        price, title = await fetch_jd_price(sku)
        return price, f"京东实时页面报价 SKU:{sku}", {"sku": sku, "jd_title": title}
