import html
import re
from typing import Any
from urllib.parse import unquote

import httpx

from .base import BaseCollector, CollectError

MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1"
)


def _clean(text: str) -> str:
    t = re.sub(r"<br\s*/?>", "\n", text or "", flags=re.I)
    t = re.sub(r"<[^>]+>", " ", t)
    t = html.unescape(t).replace("\r", "\n")
    return re.sub(r"[ \t]+", " ", t).strip()


def _urls(text: str) -> list[str]:
    return [re.sub(r"[.,;:!?)\]}'\"’”】]+$", "", u) for u in re.findall(r"https?://[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+", text)]


def _item_id(s: str) -> str:
    m = re.search(r"[?&](?:id|itemId|item_id)=(\d{6,20})", s or "")
    if m:
        return m.group(1)
    m2 = re.search(r'"(?:itemId|item_id|itemid)"\s*:\s*"?(\d{6,20})"?', s or "")
    return m2.group(1) if m2 else ""


def _param(u: str, key: str) -> str:
    m = re.search(rf"[?&]{key}=([^&\s#]+)", u or "")
    return unquote(m.group(1)) if m else ""


async def _live_price(client: httpx.AsyncClient, item_id: str) -> tuple[float, str] | None:
    try:
        resp = await client.get(
            f"https://h5.m.taobao.com/awp/core/detail.htm?id={item_id}",
            headers={"User-Agent": MOBILE_UA, "Accept-Language": "zh-CN,zh;q=0.9"},
        )
        if "login.taobao.com" in str(resp.url):
            return None
        body = resp.text
        for key in ("promotionPrice", "reserve_price", "priceText", "price"):
            m = re.search(rf'"{key}"\s*:\s*"(\d+(?:\.\d{{1,2}})?)"', body)
            if m:
                v = float(m.group(1))
                if 2.0 <= v < 10000000:
                    tm = re.search(r"<title>([^<]+)</title>", body)
                    title = re.sub(r"[-_ ]*淘宝.*$", "", html.unescape(tm.group(1)).strip()) if tm else ""
                    return v, title
    except Exception:
        return None
    return None


async def resolve_taobao_target(text: str) -> dict[str, Any]:
    cleaned = _clean(text)
    m_hint = re.search(r"「([^」]{2,90})」", cleaned)
    hint_title = m_hint.group(1).strip() if m_hint else ""

    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        if re.fullmatch(r"\d{6,20}", cleaned):
            item_id = cleaned
            share_url = f"https://item.taobao.com/item.htm?id={item_id}"
            live = await _live_price(client, item_id)
            share_price = None
        else:
            urls = [u for u in _urls(cleaned) if re.search(r"taobao\.com|tmall\.com|tb\.cn", u, re.I)]
            if not urls:
                raise CollectError("未识别到淘宝/天猫链接，请粘贴 e.tb.cn 分享文案、商品链接或纯数字商品 ID")
            item_id = ""
            share_price = None
            share_url = urls[0]
            target_url = urls[0]
            for u in urls:
                iid = _item_id(u)
                if iid:
                    item_id = iid
                    target_url = u
                    break
            if not item_id:
                for u in urls:
                    try:
                        resp = await client.get(u, headers={"User-Agent": MOBILE_UA, "Accept-Language": "zh-CN,zh;q=0.9"})
                        resp.raise_for_status()
                        m_var = re.search(r"var\s+url\s*=\s*['\"]([^'\"]+)['\"]", resp.text)
                        turl = html.unescape(m_var.group(1)) if m_var else str(resp.url)
                        item_id = _item_id(turl) or _item_id(str(resp.url)) or _item_id(resp.text)
                        if item_id:
                            target_url = turl
                            break
                    except Exception:
                        continue
            if not item_id:
                raise CollectError("淘宝短链解析失败：未解析到商品 ID（链接可能已失效）")
            ps = _param(target_url, "price")
            share_price = float(ps) if re.fullmatch(r"\d+(?:\.\d+)?", ps or "") and float(ps) > 0 else None
            live = await _live_price(client, item_id)

    canonical = f"https://item.taobao.com/item.htm?id={item_id}"
    if live:
        price, ltitle = live
        return {
            "ok": True,
            "itemId": item_id,
            "price": price,
            "priceKind": "live",
            "title": ltitle or hint_title or f"淘宝商品 {item_id}",
            "canonicalUrl": canonical,
            "shareUrl": share_url,
            "note": "淘宝移动详情页内嵌报价",
        }
    return {
        "ok": True,
        "itemId": item_id,
        "price": share_price,
        "priceKind": "share" if share_price is not None else "none",
        "title": hint_title or f"淘宝商品 {item_id}",
        "canonicalUrl": canonical,
        "shareUrl": share_url,
        "sharePrice": share_price,
        "note": "淘宝分享链接附带标价（创建分享时标价，非实时接口价）"
        if share_price is not None
        else "淘宝未返回免登录实时价格，请手动录入实际到手价",
    }


class TaobaoCollector(BaseCollector):
    source_type = "taobao"

    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        params = item.get("params") or {}
        ref = item.get("source_ref") or ""
        item_id = str(params.get("taobao_item_id") or _item_id(ref) or (ref if re.fullmatch(r"\d{6,20}", ref) else ""))
        if not item_id:
            raise CollectError("缺少淘宝商品 ID，请重新粘贴淘宝分享链接识别")
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            live = await _live_price(client, item_id)
        if live:
            return live[0], f"淘宝详情页报价（ID:{item_id}）", {"live": True}
        sp = params.get("share_price")
        if sp and float(sp) > 0:
            return float(sp), f"淘宝分享链接附带标价（ID:{item_id}，非实时接口价）", {"live": False}
        raise CollectError("淘宝未返回免登录实时价格，请手动录入实际到手价")
