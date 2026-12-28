import re
from typing import Any

import httpx

from .base import BaseCollector, CollectError


class ManualCollector(BaseCollector):
    """纯手动录入型（如闲鱼二手成交价、线下门店牌价）"""

    source_type = "manual"

    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        manual_price = (item.get("params") or {}).get("manual_price")
        if manual_price and float(manual_price) > 0:
            return float(manual_price), "手动维护参考价", {}
        raise CollectError("该物品为手动录入模式（如闲鱼二手价），请点击“录入价格”添加记录")


class UrlRegexCollector(BaseCollector):
    """通用网页价格抓取：任意商品网页 + 正则表达式提取价格，方便扩展到其他平台/物品"""

    source_type = "url"

    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        params = item.get("params") or {}
        url = item.get("source_ref") or params.get("url", "")
        pattern = params.get("pattern", r'"price"\s*:\s*"?(\d+(?:\.\d+)?)')
        if not url:
            raise CollectError("未配置抓取 URL")
        headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}
        async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
            resp = await client.get(url, headers=headers)
            resp.raise_for_status()
            m = re.search(pattern, resp.text)
            if not m:
                raise CollectError("网页正则未匹配到价格，可调整正则表达式或改用手动录入")
            return float(m.group(1)), f"网页抓取：{url[:60]}", {}


COLLECTORS: dict[str, Any] = {}


def register(collector: Any) -> None:
    COLLECTORS[collector.source_type] = collector


from .gold import GoldSpotCollector  # noqa: E402
from .jd import JDCollector  # noqa: E402
from .taobao import TaobaoCollector  # noqa: E402

register(GoldSpotCollector())
register(JDCollector())
register(TaobaoCollector())
register(ManualCollector())
register(UrlRegexCollector())

from .xianyu import XianyuCollector  # noqa: E402
from .gold_real import GoldQuoteCollector  # noqa: E402

register(XianyuCollector())
register(GoldQuoteCollector())
