import asyncio
import datetime as dt
import json
import time
from contextlib import asynccontextmanager
from typing import Any, Optional
from zoneinfo import ZoneInfo

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from . import db, seed, stats
from .collectors.base import CollectError
from .collectors.custom import COLLECTORS
from .collectors.gold import BRAND_PRESETS, fetch_sina_gold
from .collectors.gold_real import (
    fetch_gold_daily_candles,
    fetch_gold_intraday,
    fetch_gold_realtime_quote,
)

BJ_TZ = ZoneInfo("Asia/Shanghai")

CATEGORIES = [
    {"key": "all", "label": "全部"},
    {"key": "phone_new", "label": "手机·新机"},
    {"key": "phone_used", "label": "手机·二手"},
    {"key": "gold_spot", "label": "黄金·基础金价"},
    {"key": "gold_bar", "label": "黄金·金条"},
    {"key": "gold_jewelry", "label": "黄金·首饰金"},
    {"key": "other", "label": "其他物品"},
]

SCHEDULER_INTERVAL_MIN = 30


async def refresh_item(item: dict[str, Any]) -> dict[str, Any]:
    st = item["source_type"]
    if st == "manual":
        return {"item_id": item["id"], "ok": False, "skipped": True, "message": "手动维护物品不会自动生成价格点，请点击“录入价格”添加真实记录"}
    if st == "gold_model":
        return {"item_id": item["id"], "ok": False, "skipped": True, "message": "溢价模型估算源已停用，请改用真实挂牌价或手动录入牌价"}
    if st == "gold_spot":
        ref = item.get("source_ref") or "au9999"
        label = ref if ref != "autd" else "Au(T+D)"
        try:
            quote = await fetch_gold_realtime_quote(ref)
        except Exception:
            quote = None
        if quote and quote.get("price", 0) > 0:
            price = float(quote["price"])
            note = f"实时行情：{label}（金投网/同花顺，昨收 {quote.get('prevClose')}）"
            prev = db.latest_point(item["id"])
            now = int(time.time())
            same_minute = bool(prev and prev["ts"] // 60 == now // 60)
            same_day = dt.datetime.fromtimestamp(now, tz=BJ_TZ).strftime("%Y-%m-%d")
            prev_day = dt.datetime.fromtimestamp(prev["ts"], tz=BJ_TZ).strftime("%Y-%m-%d") if prev else ""
            same_price_today = bool(prev and prev.get("source") == "real" and abs(prev["price"] - price) < 1e-6 and prev_day == same_day)
            if same_minute or same_price_today:
                return {"item_id": item["id"], "ok": True, "price": price, "note": label, "toast": f"当前价 ¥{price} 未变，未重复记录"}
            pt = db.add_point(item["id"], price, source="real", note=note)
            return {"item_id": item["id"], "ok": True, "price": pt["price"], "note": label}
    collector = COLLECTORS.get(st)
    if not collector:
        return {"item_id": item["id"], "ok": False, "error": f"未知数据源 {st}"}
    try:
        price, note, meta = await collector.fetch(item)
        if st == "gold_quote" and meta.get("quote_date"):
            # 真实挂牌价按报价日期入库并去重，保证每天一条真实价格点
            db.upsert_daily_real_point(item["id"], meta["quote_date"], price, note)
            pt = db.latest_point(item["id"]) or {"price": price}
        elif st == "taobao" and not meta.get("live"):
            # 分享链接附带标价仅在变化时记录，避免静态参数刷出伪实时曲线
            prev = db.latest_point(item["id"])
            if prev and abs(prev["price"] - price) < 1e-6:
                return {"item_id": item["id"], "ok": True, "price": price, "note": note, "toast": f"记录价 ¥{price}（淘宝分享标价未变化，非实时接口价）"}
            pt = db.add_point(item["id"], price, source="real", note=note)
        else:
            pt = db.add_point(item["id"], price, source="real", note=note)
        updates: dict[str, Any] = {}
        # 京东首次抓取时自动补全更准确的商品标题（用户未自定义名称时）
        if st == "jd" and meta.get("jd_title") and item["params"].get("auto_title", False):
            updates["name"] = meta["jd_title"][:60]
        if meta:
            merged_params = {**item["params"], **({"premium_ratio": meta["premium_ratio"]} if "premium_ratio" in meta else {})}
            updates["params"] = merged_params
        if updates:
            db.update_item(item["id"], updates)
        return {"item_id": item["id"], "ok": True, "price": pt["price"], "note": note}
    except Exception as e:
        msg = str(e) or type(e).__name__
        return {"item_id": item["id"], "ok": False, "error": msg}


async def refresh_all_real() -> list[dict[str, Any]]:
    items = [
        it
        for it in db.list_items()
        if it["enabled"]
        and (
            # 京东/淘宝仅手动单条刷新，不参与定时与批量抓取
            it["source_type"] in ("gold_spot", "gold_quote", "url")
            or (it["source_type"] == "xianyu" and (it.get("params") or {}).get("xianyu_api_url"))
        )
    ]
    results = await asyncio.gather(*(refresh_item(it) for it in items), return_exceptions=True)
    return [r if isinstance(r, dict) else {"ok": False, "error": str(r)} for r in results]


def run_scheduled_job() -> None:
    try:
        asyncio.run(refresh_all_real())
    except Exception as e:
        print("scheduled refresh error:", e)


scheduler = BackgroundScheduler()


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    first_time = not db.list_items()
    seed.ensure_default_items()
    # 确保黄金独立商品入口始终存在
    if not any(p["kind"] == "gold" for p in db.list_products()):
        db.create_product("黄金", "gold")
    if first_time:
        # 首次启动只抓真实公开行情与真实黄金历史，绝不生成演示/仿真曲线
        try:
            await asyncio.wait_for(refresh_all_real(), timeout=25)
        except Exception as e:
            print("initial refresh warning:", e)
        try:
            from .gold_history import backfill_real_gold

            await asyncio.wait_for(backfill_real_gold(), timeout=90)
        except Exception as e:
            print("initial real gold backfill warning:", e)
    scheduler.add_job(run_scheduled_job, "interval", minutes=SCHEDULER_INTERVAL_MIN, id="refresh_prices", replace_existing=True)
    scheduler.start()
    yield
    if scheduler.running:
        scheduler.shutdown(wait=False)


app = FastAPI(title="多维价格跟踪 PriceTracker API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ItemIn(BaseModel):
    name: str
    category: str = "other"
    unit: str = "元"
    source_type: str = "manual"
    source_ref: str = ""
    params: dict[str, Any] = {}
    target_price: Optional[float] = None
    target_direction: str = "below"
    enabled: bool = True
    product_id: Optional[int] = None
    role: Optional[str] = None
    initial_price: Optional[float] = None


class ProductIn(BaseModel):
    name: str
    kind: str = "general"  # phone | gold | general
    items: list[ItemIn] = []


class PointIn(BaseModel):
    price: float
    ts: Optional[int] = None
    note: str = ""


class BatchPointsIn(BaseModel):
    text: str  # 每行一条，格式: 价格 或 日期(YYYY-MM-DD) 价格 备注


@app.get("/api/health")
def health():
    return {"ok": True, "ts": int(time.time()), "scheduler_interval_min": SCHEDULER_INTERVAL_MIN}


@app.get("/api/presets")
def presets():
    return {
        "categories": CATEGORIES,
        "gold_brands": BRAND_PRESETS,
        "source_types": [
            {"key": "gold_spot", "label": "黄金基础金价（实时行情）"},
            {"key": "gold_quote", "label": "金条/首饰金（真实挂牌价自动采集）"},
            {"key": "jd", "label": "京东商品（链接或SKU自动抓取）"},
            {"key": "xianyu", "label": "闲鱼二手（手动录入/自建接口）"},
            {"key": "url", "label": "任意网页（URL+价格正则抓取）"},
            {"key": "manual", "label": "纯手动记录（门店牌价/线下成交价）"},
        ],
    }


@app.get("/api/overview")
def overview(range_days: int = 30):
    items = db.list_items()
    return {
        "server_time": int(time.time()),
        "interval_min": SCHEDULER_INTERVAL_MIN,
        "summaries": stats.summarize_items(items, range_days=range_days),
    }


@app.post("/api/refresh")
async def refresh():
    results = await refresh_all_real()
    ok_count = sum(1 for r in results if r.get("ok"))
    return {"ok_count": ok_count, "total": len(results), "results": results}


@app.post("/api/resolve-jd")
async def resolve_jd(body: dict[str, str]):
    """根据京东链接/短链/分享文案/SKU 预解析商品名称与当前价格"""
    from .collectors.jd import fetch_jd_price, resolve_jd_target

    try:
        sku, hint = await resolve_jd_target(body.get("input", ""))
        price, page_title = await fetch_jd_price(sku)
        return {
            "ok": True,
            "platform": "jd",
            "sku": sku,
            "sourceRef": sku,
            "price": price,
            "title": hint or page_title,
            "pageTitle": page_title,
            "note": "京东移动页实时报价",
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/resolve-taobao")
async def resolve_taobao(body: dict[str, str]):
    """解析淘宝/天猫分享链接（支持 e.tb.cn 短链与整段分享文案）"""
    from .collectors.taobao import resolve_taobao_target

    try:
        r = await resolve_taobao_target(body.get("input", ""))
        return {
            **r,
            "platform": "taobao",
            "sku": r["itemId"],
            "sourceRef": r["canonicalUrl"],
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/gold/spot")
async def gold_spot():
    return await fetch_sina_gold()


# ---------- 商品聚合接口 ----------

DEFAULT_ROLE_BY_KIND = {"phone": "new", "gold": "base", "general": "default"}


def _summarize_product_items(pid: int, range_days: int = 30) -> list[dict[str, Any]]:
    items = db.get_items_by_product(pid)
    return stats.summarize_items(items, range_days=range_days)


def _role_brief(summaries: list[dict[str, Any]], role: str) -> dict[str, Any]:
    subs = [s for s in summaries if (s["item"].get("role") or "default") == role]
    prices = [s["latest"]["price"] for s in subs if s.get("latest")]
    return {
        "count": len(subs),
        "min_price": min(prices) if prices else None,
        "max_price": max(prices) if prices else None,
        "avg_price": round(sum(prices) / len(prices), 2) if prices else None,
        "unit": subs[0]["item"]["unit"] if subs else "",
    }


def _default_role_for_product(kind: str, summaries: list[dict[str, Any]]) -> str:
    pref = ["base", "bar"] if kind == "gold" else (["new", "used"] if kind == "phone" else ["default", "new"])
    for r in pref:
        if any((s["item"].get("role") or "default") == r for s in summaries):
            return r
    return summaries[0]["item"].get("role") or "default" if summaries else DEFAULT_ROLE_BY_KIND.get(kind, "default")


@app.get("/api/products")
def list_products_api(range_days: int = 30):
    products = db.list_products()
    out = []
    for p in products:
        summaries = _summarize_product_items(p["id"], range_days)
        def_role = _default_role_for_product(p["kind"], summaries)
        primary_list = [s for s in summaries if (s["item"].get("role") or "default") == def_role]
        priced = sorted(
            [s for s in primary_list if s.get("latest") and s["latest"].get("price") is not None],
            key=lambda s: s["latest"]["price"],
        )
        primary = priced[0] if priced else (primary_list[0] if primary_list else None)
        roles_brief = {}
        for r in ("new", "used", "bar", "jewelry", "base", "default"):
            b = _role_brief(summaries, r)
            if b["count"]:
                roles_brief[r] = b
        out.append({
            "product": p,
            "default_role": def_role,
            "default_item_id": primary["item"]["id"] if primary else None,
            "primary": primary,
            "roles": roles_brief,
        })
    # 排序：黄金独立专区排最前，其余按商品创建顺序
    out.sort(key=lambda x: (0 if x["product"]["kind"] == "gold" else 1, x["product"]["id"]))
    return {"server_time": int(time.time()), "interval_min": SCHEDULER_INTERVAL_MIN, "products": out}


@app.get("/api/products/{pid}")
def product_detail_api(pid: int, range_days: int = 30):
    p = db.get_product(pid)
    if not p:
        raise HTTPException(status_code=404, detail="商品不存在")
    summaries = _summarize_product_items(pid, range_days)
    return {
        "product": p,
        "default_role": _default_role_for_product(p["kind"], summaries),
        "summaries": summaries,
    }


@app.post("/api/products")
async def create_product_api(payload: ProductIn):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="商品名称不能为空")
    kind = payload.kind if payload.kind in ("phone", "gold", "general") else "general"
    # 同名同类型商品直接复用（方便把新渠道/二手报价并入已有商品）
    existing = next((p for p in db.list_products() if p["name"] == name and p["kind"] == kind), None)
    product = existing or db.create_product(name, kind)
    created_items = []
    for it_in in payload.items:
        data = it_in.model_dump()
        data["product_id"] = product["id"]
        item = await _create_item_internal(data)
        created_items.append(item)
    return {"product": product, "items": created_items}


async def _create_item_internal(data: dict[str, Any]) -> dict[str, Any]:
    init_price = data.pop("initial_price", None)
    data.pop("seed_demo_days", None)  # 兼容旧客户端字段但永不生成演示数据
    item = db.create_item(data)
    if init_price and init_price > 0:
        db.add_point(item["id"], init_price, source="manual", note="创建时录入价格")
    if item["source_type"] in ("jd", "taobao", "gold_spot", "gold_quote", "url"):
        await refresh_item(item)
    elif item["source_type"] == "xianyu" and payload_xianyu_api(item):
        await refresh_item(item)
    return item


def payload_xianyu_api(item: dict[str, Any]) -> bool:
    return bool(item.get("params", {}).get("xianyu_api_url"))


@app.patch("/api/products/{pid}")
def update_product_api(pid: int, payload: dict[str, Any]):
    p = db.update_product(pid, payload)
    if not p:
        raise HTTPException(status_code=404, detail="商品不存在")
    return p


@app.delete("/api/products/{pid}")
def remove_product_api(pid: int):
    p = db.get_product(pid)
    if not p:
        raise HTTPException(status_code=404, detail="商品不存在")
    db.delete_product(pid)
    return {"ok": True}


@app.get("/api/items")
def get_items():
    return db.list_items()


@app.post("/api/items")
async def create_item(payload: ItemIn):
    return await _create_item_internal(payload.model_dump())


@app.patch("/api/items/{item_id}")
def update_item(item_id: int, payload: dict[str, Any]):
    item = db.update_item(item_id, payload)
    if not item:
        raise HTTPException(status_code=404, detail="物品不存在")
    return item


@app.delete("/api/items/{item_id}")
def remove_item(item_id: int):
    item = db.get_item(item_id)
    db.delete_item(item_id)
    # 与手机端一致：删除价格项保留商品本体，避免误删整个商品
    return {"ok": True}


@app.post("/api/items/{item_id}/refresh")
async def refresh_one(item_id: int):
    item = db.get_item(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="物品不存在")
    return await refresh_item(item)


def _build_daily_candles(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """按北京时间自然日聚合未降采样日K：单日多点为 开=首/收=末/高=最高/低=最低；单点为 开=前收。"""
    by_day: dict[str, list[dict[str, Any]]] = {}
    for p in points:
        day = dt.datetime.fromtimestamp(p["ts"], tz=BJ_TZ).strftime("%Y-%m-%d")
        by_day.setdefault(day, []).append(p)
    out: list[dict[str, Any]] = []
    prev_close: Optional[float] = None
    for day in sorted(by_day):
        arr = sorted(by_day[day], key=lambda p: (p["ts"], p.get("id") or 0))
        close = float(arr[-1]["price"])
        open_ = float(arr[0]["price"]) if len(arr) > 1 else (prev_close if prev_close is not None else close)
        high = max([open_, close] + [float(p["price"]) for p in arr])
        low = min([open_, close] + [float(p["price"]) for p in arr])
        out.append({
            "ts": arr[-1]["ts"],
            "open": round(open_, 2),
            "high": round(high, 2),
            "low": round(low, 2),
            "close": round(close, 2),
        })
        prev_close = close
    return out


@app.get("/api/items/{item_id}/history")
def history(item_id: int, days: int = 0):
    item = db.get_item(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="物品不存在")
    # 始终只返回真实与手动记录（即使旧客户端传 include_demo=true 也不返回仿真点）
    all_pts = db.get_points(item_id, days=None)
    pts = db.get_points(item_id, days=days if days > 0 else None)
    series = stats.downsample(pts, 240)
    st = stats.compute_stats(pts, item.get("target_price"), item.get("target_direction", "below"))
    # 附加最近记录（倒序最多 60 条）用于明细表
    recent = sorted(pts, key=lambda p: p["ts"], reverse=True)[:60]
    base_price = item.get("params", {}).get("base_price") or item.get("params", {}).get("premium_ratio")
    premium_ratio = None
    latest = db.latest_point(item["id"])
    if item["category"] in ("gold_bar", "gold_jewelry"):
        try:
            # 用最新基础金价近似计算当前溢价率
            spot_au = db.latest_point(_find_au9999_id())
            if spot_au and latest:
                premium_ratio = round((latest["price"] / spot_au["price"] - 1) * 100, 2)
        except Exception:
            pass
    return {
        "item": item,
        "stats": st,
        "premium_ratio": premium_ratio,
        "series": series,
        "recent": recent,
        "candles": _build_daily_candles(pts),
        "coverage": {
            "first_ts": all_pts[0]["ts"] if all_pts else 0,
            "last_ts": all_pts[-1]["ts"] if all_pts else 0,
            "count": len(all_pts),
        },
    }


@app.get("/api/items/{item_id}/gold-intraday")
async def gold_intraday(item_id: int):
    item = db.get_item(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="物品不存在")
    if item.get("source_type") != "gold_spot":
        raise HTTPException(status_code=400, detail="仅基础金价品种支持当日分时行情")
    try:
        return await fetch_gold_intraday(item.get("source_ref") or "au9999")
    except CollectError as e:
        raise HTTPException(status_code=502, detail=str(e))


@app.get("/api/items/{item_id}/gold-candles")
async def gold_candles(item_id: int):
    item = db.get_item(item_id)
    if not item:
        raise HTTPException(status_code=404, detail="物品不存在")
    if item.get("source_type") != "gold_spot":
        raise HTTPException(status_code=400, detail="仅基础金价品种支持真实日K线")
    try:
        return {"candles": await fetch_gold_daily_candles(item.get("source_ref") or "au9999")}
    except CollectError as e:
        raise HTTPException(status_code=502, detail=str(e))


def _find_au9999_id() -> int:
    for it in db.list_items():
        if it["source_type"] == "gold_spot" and it["source_ref"] == "au9999":
            return it["id"]
    return -1


@app.post("/api/items/{item_id}/prices")
def add_price(item_id: int, payload: PointIn):
    if payload.price <= 0:
        raise HTTPException(status_code=400, detail="价格必须大于 0")
    pt = db.add_point(item_id, payload.price, ts=payload.ts, source="manual", note=payload.note or "手动录入")
    return pt


@app.post("/api/items/{item_id}/batch-prices")
def batch_add_prices(item_id: int, payload: BatchPointsIn):
    import datetime

    count = 0
    errors = []
    for line in payload.text.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.replace(",", " ").split()
        try:
            if len(parts) == 1:
                price, ts, note = float(parts[0]), int(time.time()), "批量导入"
            else:
                try:
                    dt = datetime.datetime.strptime(parts[0], "%Y-%m-%d")
                    ts = int(dt.timestamp())
                    price = float(parts[1])
                    note = " ".join(parts[2:]) or "批量导入"
                except ValueError:
                    price = float(parts[0])
                    ts = int(time.time()) + count  # 纯价格列表保持先后顺序
                    note = " ".join(parts[1:]) or "批量导入"
            if price <= 0:
                raise ValueError("价格需大于0")
            db.add_point(item_id, price, ts=ts, source="manual", note=note)
            count += 1
        except Exception as e:
            errors.append(f"{line}: {e}")
    return {"count": count, "errors": errors}


@app.post("/api/gold/backfill-real")
async def backfill_real_gold_api():
    """同步黄金全系真实历史行情（清除演示点与估算点，只保留官方收盘价与真实挂牌价）。"""
    from .gold_history import backfill_real_gold

    return await asyncio.wait_for(backfill_real_gold(), timeout=120)


@app.post("/api/gold/backfill-bank-bars")
async def backfill_bank_bars_api():
    """只补银行投资金条长历史（升级兼容用，不重跑上金所/首饰金）。"""
    from .gold_history import backfill_bank_bars_only

    return await asyncio.wait_for(backfill_bank_bars_only(), timeout=120)


@app.get("/api/storage-stats")
def storage_stats_api():
    items = []
    total_points = 0
    total_bytes = 0
    for it in db.list_items():
        pts = db.get_points(it["id"], days=None)
        n = len(pts)
        size = len(json.dumps(pts, ensure_ascii=False, default=str).encode("utf-8"))
        total_points += n
        total_bytes += size
        items.append({"id": it["id"], "name": it["name"], "count": n, "bytes": size})
    return {"total_points": total_points, "total_bytes": total_bytes, "items": items}


@app.get("/api/compare")
def compare(ids: str = Query(..., description="逗号分隔的物品ID"), days: int = 90):
    id_list = [int(x) for x in ids.split(",") if x.strip().isdigit()][:10]
    result = []
    for iid in id_list:
        item = db.get_item(iid)
        if not item:
            continue
        pts = db.get_points(iid, days=days if days > 0 else None)
        daily = stats.daily_close_series(pts)
        st = stats.compute_stats(pts, item.get("target_price"), item.get("target_direction", "below"))
        result.append({"item": item, "stats": st, "daily": daily})
    return {"days": days, "series": result}
