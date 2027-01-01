"""一键同步黄金全品类的真实历史行情（清除演示点与模型估算点）。"""
import asyncio
import time
from typing import Any

from . import db
from .collectors.gold import fetch_sina_gold
from .collectors.gold_real import (
    BANK_BAR_PRESETS,
    JEWELRY_BRAND_PRESETS,
    fetch_cngold_bank_bar_history,
    fetch_jinjia_history,
    fetch_sge_official_closes,
    fetch_tgd_bars,
)

MODEL_PARAM_KEYS = (
    "premium",
    "brand_premium",
    "labor_fee",
    "premium_ratio",
    "base",
    "demo_anchor",
    "demo_only",
    "manual_price",
)


def _clean_params(old: dict[str, Any] | None, extra: dict[str, Any]) -> dict[str, Any]:
    p = {k: v for k, v in (old or {}).items() if k not in MODEL_PARAM_KEYS}
    p.update(extra)
    return p


def _summary_for(item: dict[str, Any]) -> dict[str, Any]:
    pts = db.get_points(item["id"], include_demo=False)
    sources = {}
    for p in pts:
        sources[p["source"]] = sources.get(p["source"], 0) + 1
    fmt = lambda ts: time.strftime("%Y-%m-%d", time.localtime(ts))
    return {
        "item_id": item["id"],
        "name": item["name"],
        "role": item.get("role"),
        "source_type": item["source_type"],
        "count": len(pts),
        "sources": sources,
        "start_date": fmt(pts[0]["ts"]) if pts else None,
        "end_date": fmt(pts[-1]["ts"]) if pts else None,
        "latest_price": pts[-1]["price"] if pts else None,
        "low": min((p["price"] for p in pts), default=None),
        "high": max((p["price"] for p in pts), default=None),
    }


async def _backfill_spot_item(item: dict[str, Any], inst_id: str, sina_key: str, label: str) -> dict[str, Any]:
    closes = await fetch_sge_official_closes(inst_id, start_ymd="2024-01-01")
    db.replace_non_manual_daily_points(
        item["id"],
        closes,
        note_tpl=f"{label} 官方日收盘价 {{date}}（上海黄金交易所每日行情）",
    )
    # 追加当前实时行情点（明确标记为实时行情，非日收盘）
    try:
        spot = await fetch_sina_gold()
        if sina_key in spot and spot[sina_key] > 0:
            db.add_point(item["id"], spot[sina_key], source="real", note=f"实时行情：上金所 {label}（新浪行情）")
    except Exception:
        pass
    return _summary_for(db.get_item(item["id"]))


async def _backfill_bank_bars_for_product(pid: int) -> tuple[list[dict[str, Any]], list[str]]:
    results: list[dict[str, Any]] = []
    errors: list[str] = []
    bar_items_existing = [it for it in db.list_items() if it.get("product_id") == pid and it.get("role") == "bar"]
    used_bar_ids: set[int] = set()
    for idx, preset in enumerate(BANK_BAR_PRESETS):
        target = next((it for it in bar_items_existing if (it.get("params") or {}).get("section") == preset["section"]), None)
        if not target and idx < len(bar_items_existing):
            target = bar_items_existing[idx]
        params = _clean_params(
            {} if target is None else target.get("params"),
            {"section": preset["section"], "brand": preset["short"], "source_label": preset["name"], "color": preset["color"]},
        )
        if target:
            target = db.update_item(target["id"], {
                "name": preset["name"], "category": "gold_bar", "unit": "元/克",
                "source_type": "gold_quote", "source_ref": preset["section"],
                "params": params, "product_id": pid, "role": "bar",
            })
        else:
            target = db.create_item({
                "name": preset["name"], "category": "gold_bar", "unit": "元/克",
                "source_type": "gold_quote", "source_ref": preset["section"],
                "params": params, "product_id": pid, "role": "bar",
            })
        used_bar_ids.add(target["id"])
        try:
            bars: list[tuple[str, float]] = []
            source_label = "t-goldream 汇总"
            if preset.get("cngoldCode"):
                try:
                    bars = await fetch_cngold_bank_bar_history(preset["cngoldCode"])
                    source_label = "金投网/同花顺国内实物黄金行情"
                except Exception:
                    bars = []
            if not bars:
                bars = await fetch_tgd_bars(preset["section"], rng=365)
            db.replace_non_manual_daily_points(
                target["id"], bars, note_tpl=f"{preset['name']} {{date}} 公开挂牌价（{source_label}）"
            )
            results.append(_summary_for(db.get_item(target["id"])))
        except Exception as e:
            errors.append(f"{preset['name']}: {e}")
    for it in bar_items_existing:
        if it["id"] not in used_bar_ids and it["source_type"] == "gold_model":
            db.delete_item(it["id"])
    return results, errors


async def backfill_bank_bars_only() -> dict[str, Any]:
    """只补银行投资金条长历史，不重跑上金所/首饰金。"""
    gold_prods = [p for p in db.list_products() if p["kind"] == "gold"]
    if not gold_prods:
        return {"ok": True, "items": [], "errors": []}
    results, errors = await _backfill_bank_bars_for_product(gold_prods[0]["id"])
    return {"ok": not errors, "items": results, "errors": errors}


async def backfill_real_gold() -> dict[str, Any]:
    """回填基础金价（上金所官方收盘）、银行金条（365天挂牌）、首饰金（365天+今日挂牌）。"""
    gold_prods = [p for p in db.list_products() if p["kind"] == "gold"]
    prod = gold_prods[0] if gold_prods else db.create_product("黄金", "gold")
    pid = prod["id"]
    gold_items = [it for it in db.list_items() if it.get("product_id") == pid or it["category"].startswith("gold")]

    results: list[dict[str, Any]] = []
    errors: list[str] = []

    # 1. 基础金价：Au99.99 与 Au(T+D)
    au9999_item = next(
        (it for it in gold_items if it["source_type"] == "gold_spot" and it["source_ref"] == "au9999"), None
    ) or next((it for it in gold_items if it.get("role") == "base"), None)
    if au9999_item:
        db.update_item(au9999_item["id"], {"name": "Au99.99（上金所现货实盘）", "category": "gold_spot", "unit": "元/克", "source_type": "gold_spot", "source_ref": "au9999", "product_id": pid, "role": "base"})
        au9999_item = db.get_item(au9999_item["id"])
        results.append(await _backfill_spot_item(au9999_item, "Au99.99", "au9999", "Au99.99"))

    autd_item = next((it for it in db.list_items() if it["source_type"] == "gold_spot" and it["source_ref"] == "autd"), None)
    if not autd_item:
        autd_item = db.create_item({
            "name": "黄金 T+D（上金所延期）", "category": "gold_spot", "unit": "元/克",
            "source_type": "gold_spot", "source_ref": "autd",
            "params": {"color": "#C53030"}, "product_id": pid, "role": "base",
        })
    try:
        results.append(await _backfill_spot_item(autd_item, "Au(T+D)", "autd", "Au(T+D)"))
    except Exception as e:
        errors.append(f"Au(T+D): {e}")

    # 2. 投资金条：4 个真实银行金条长历史（优先金投网/同花顺，失败回退 t-goldream 365 天）
    bar_results, bar_errors = await _backfill_bank_bars_for_product(pid)
    results.extend(bar_results)
    errors.extend(bar_errors)

    # 3. 首饰金：4 个品牌真实挂牌序列（t-goldream 365 天 + 金价网最近100条含今日）
    jew_existing = [it for it in db.list_items() if it.get("product_id") == pid and it.get("role") == "jewelry"]
    claimed_ids: set[int] = set()
    # 先按品牌关键词匹配已有坑位（周大福、老凤祥、周生生）
    matched: dict[int, dict[str, Any] | None] = {}
    for p_idx, preset in enumerate(JEWELRY_BRAND_PRESETS):
        found = next(
            (it for it in jew_existing if it["id"] not in claimed_ids and preset["brand"] in it["name"]),
            None,
        )
        if not found and p_idx < len(jew_existing):
            # 兼容旧名（如「周大福首饰金（估算）」）
            found = next((it for it in jew_existing if it["id"] not in claimed_ids), None)
        matched[p_idx] = found
        if found:
            claimed_ids.add(found["id"])

    for p_idx, preset in enumerate(JEWELRY_BRAND_PRESETS):
        target = matched.get(p_idx)
        params = _clean_params(
            None,
            {
                "brand": preset["brand"],
                "section": preset["section"],
                "jinjia_slug": preset["slug"],
                "source_label": f"{preset['brand']}首饰金",
                "color": preset["color"],
            },
        )
        if target:
            target = db.update_item(target["id"], {
                "name": preset["name"], "category": "gold_jewelry", "unit": "元/克",
                "source_type": "gold_quote", "source_ref": preset["section"],
                "params": params, "product_id": pid, "role": "jewelry",
            })
        else:
            target = db.create_item({
                "name": preset["name"], "category": "gold_jewelry", "unit": "元/克",
                "source_type": "gold_quote", "source_ref": preset["section"],
                "params": params, "product_id": pid, "role": "jewelry",
            })
        try:
            tgd_res, jj_res = await asyncio.gather(
                fetch_tgd_bars(preset["section"], rng=365),
                fetch_jinjia_history(preset["slug"]),
                return_exceptions=True,
            )
            merged: dict[str, float] = {}
            if isinstance(tgd_res, list):
                merged.update(dict(tgd_res))
            if isinstance(jj_res, list):
                # 金价网更新到当天，且与 tgd 重叠日核对一致
                merged.update(dict(jj_res))
            if not merged:
                raise RuntimeError(f"tgd={tgd_res} jinjia={jj_res}")
            daily = sorted(merged.items())
            db.replace_non_manual_daily_points(
                target["id"],
                daily,
                note_tpl=f"{preset['brand']}首饰金 {{date}} 公开挂牌价（金价网/t-goldream 真实报价，工费另计）",
            )
            results.append(_summary_for(db.get_item(target["id"])))
        except Exception as e:
            errors.append(f"{preset['brand']}首饰金: {e}")

    # 额外保险：黄金商品下若仍有遗留 demo 点，全部清除
    removed_demo = 0
    for it in db.list_items():
        if it.get("product_id") == pid:
            removed_demo += db.clear_points(item_id=it["id"], source="demo")
            db.clear_points(item_id=it["id"], source="estimate")

    return {"ok": not errors, "removed_demo": removed_demo, "items": results, "errors": errors}
