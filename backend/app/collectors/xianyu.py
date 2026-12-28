"""
闲鱼（二手市场）采集适配器说明与接口占位。

闲鱼网页版/App 对未登录请求有严格的风控与登录墙，不存在稳定公开的免登录成交历史 API。
为了避免提供伪造的“实时闲鱼数据”，本项目的二手价格采集采用：
  1) 用户在 App 内手动录入看中的挂牌价/成交价（支持记录备注，如成色、容量、是否箱说全）；
  2) 批量 CSV 文本导入；
  3) 预留插件接口：如果你有自己的闲鱼采集脚本或第三方 API（如自动抓已登录会话的搜索结果均价），
     只需实现 BaseCollector.fetch 返回 (price, note, meta)，并在 custom.py 中 register 即可。
"""

from typing import Any

from .base import BaseCollector, CollectError


class XianyuCollector(BaseCollector):
    source_type = "xianyu"

    async def fetch(self, item: dict[str, Any]) -> tuple[float, str, dict[str, Any]]:
        params = item.get("params") or {}
        # 若用户配置了自建闲鱼均价接口，则请求该接口
        custom_api = params.get("xianyu_api_url")
        if custom_api:
            import httpx

            async with httpx.AsyncClient(timeout=12.0) as client:
                r = await client.get(custom_api, params={"keyword": params.get("keyword", item["name"])})
                r.raise_for_status()
                data = r.json()
                price = float(data["avg_price"])
                return price, f"自建闲鱼接口均价（样本 {data.get('count', '?')} 条）", data
        raise CollectError("闲鱼需登录风控，请手动录入价格或在参数中配置 xianyu_api_url")
