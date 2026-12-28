import asyncio
import html
import re
from typing import Any

import httpx

from .base import BaseCollector, CollectError

MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1"
)


def clean_share_text(text: str) -> str:
    t = re.sub(r"<br\s*/?>", "\n", text or "", flags=re.I)
    t = re.sub(r"<[^>]+>", " ", t)
    t = html.unescape(t).replace("\r", "\n")
    t = re.sub(r"[ \t]+", " ", t)
    return t.strip()


def extract_urls(text: str) -> list[str]:
    urls = re.findall(r"https?://[A-Za-z0-9\-._~:/?#\[?\]@!$&'()*+,;=%]+", text)
    out = []
    for u in urls:
        u = re.sub(r"[.,;:!?)\]}'\"’”】]+$", "", u)
        if u:
            out.append(u)
    return out


def _bracket_hint(text: str) -> str:
    m = re.search(r"「([^」]{2,90})」", text)
    return m.group(1).strip() if m else ""


def extract_sku(text: str) -> str:
    t = clean_share_text(text)
    if re.fullmatch(r"\d{6,20}", t):
        return t
    for pat in (
        r"item(?:\.m)?\.jd\.com/(?:product/)?(\d{6,20})",
        r"item\.m\.jd\.com/ware/view\.action[^#\s]*?[?&]wareId=(\d{6,20})",
        r"item\.jd\.hk/(\d{6,20})",
        r"[?&](?:sku|wareId|skuId|ware_id)=(\d{6,20})(?:\D|$)",
        r"skuIds?=J?_(\d{6,20})",
    ):
        m = re.search(pat, t)
        if m:
            return m.group(1)
    raise CollectError("未能直接识别京东 SKU，短链需联网解析")


def _find_sku_in_html(body: str) -> str | None:
    for pat in (
        r"item\.jd\.com/(\d{6,20})\.html",
        r"item\.m\.jd\.com/product/(\d{6,20})\.html",
        r"[?&](?:sku|wareId|skuId)=(\d{6,20})",
        r'"(?:skuId|wareId|sku)"\s*:\s*"?(\d{6,20})"?',
        r"(?:skuId|wareId)\s*=\s*[\"']?(\d{6,20})",
    ):
        m = re.search(pat, body)
        if m:
            return m.group(1)
    return None


async def resolve_jd_target(text: str) -> tuple[str, str]:
    cleaned = clean_share_text(text)
    hint = _bracket_hint(cleaned)
    try:
        return extract_sku(cleaned), hint
    except CollectError:
        pass

    urls = [u for u in extract_urls(cleaned) if re.search(r"jd\.com|3\.cn|jd\.cn|jd\.hk", u, re.I)]
    if not urls:
        raise CollectError("未识别到京东链接，请粘贴京东链接/SKU 或完整京东分享文案")

    bare_short = []
    for u in urls:
        if re.match(r"https?://(?:www\.)?3\.cn/|https?://u\.jd\.com/", u, re.I):
            m = re.match(r"(https?://[^/\s]+/[^?#\s]+)", u)
            bare_short.append(m.group(1) if m else u)
    try_list = list(dict.fromkeys(bare_short + urls))

    last_err = "短链解析失败"
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        for u in try_list:
            try:
                resp = await client.get(u, headers={"User-Agent": MOBILE_UA, "Accept-Language": "zh-CN,zh;q=0.9"})
                resp.raise_for_status()
                sku = None
                try:
                    sku = extract_sku(str(resp.url))
                except CollectError:
                    sku = None
                sku = sku or _find_sku_in_html(resp.text)
                if sku:
                    return sku, hint
                last_err = "短链跳转后未找到商品 SKU（链接可能已失效或跳转首页）"
            except Exception as e:
                last_err = str(e) or last_err
    raise CollectError(f"京东短链解析失败：{last_err}")


def parse_mobile_page(text: str) -> tuple[float | None, str, bool]:
    tm = re.search(r"<title>(.*?)</title>", text, re.S)
    title = ""
    if tm:
        title = html.unescape(tm.group(1)).strip()
        title = re.sub(r"[-_ ]*京东.*$", "", title).strip()
        title = re.sub(r"【[^】]*】", "", title).strip()
        title = re.sub(r"(\.\.\.|…)+$", "", title).strip()

    is_masked = bool(re.search(r'"jdPrice"\s*:\s*"[^"]*\?[^"]*"', text))
    candidates = re.findall(r'"jdPrice"\s*:\s*"(\d{2,7}\.\d{1,2})"', text)
    price = None
    for c in candidates:
        v = float(c)
        if 2.0 <= v < 10000000:
            price = v
            break
    return price, title, is_masked


async def fetch_jd_price(sku: str, max_attempts: int = 6) -> tuple[float, str]:
    url = f"https://item.m.jd.com/product/{sku}.html"
    headers = {"User-Agent": MOBILE_UA, "Accept-Language": "zh-CN,zh;q=0.9"}
    last_err = "京东价格抓取失败"
    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
        for i in range(max_attempts):
            try:
                resp = await client.get(url, headers=headers)
                resp.raise_for_status()
                price, title, masked = parse_mobile_page(resp.text)
                if price is not None:
                    return price, title or f"京东商品 {sku}"
                last_err = (
                    f"京东多次请求均返回打码价格（商品 {sku} 当前风控限制），请使用「手动录入价格」记录实际到手价。"
                    if masked
                    else f"京东商品 {sku} 未解析到价格，可能已下架或触发验证。可改用手动录入。"
                )
            except Exception as e:
                last_err = str(e) or last_err
            if i < max_attempts - 1:
                await asyncio.sleep(0.25 + i * 0.15)
    raise CollectError(last_err)


class JDCollector(BaseCollector):
    source_type = "jd"

    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        params = item.get("params") or {}
        ref = item.get("source_ref") or params.get("url", "")
        sku = str(params.get("sku") or extract_sku(ref))
        price, title = await fetch_jd_price(sku)
        return price, f"京东实时页面报价 SKU:{sku}", {"sku": sku, "jd_title": title}
