from typing import Any

from . import db

DEFAULT_ITEMS: list[dict[str, Any]] = [
    {
        "name": "沪金 Au99.99（基础金价）",
        "category": "gold_spot",
        "unit": "元/克",
        "source_type": "gold_spot",
        "source_ref": "au9999",
        "params": {"color": "#D99B00"},
    },
    {
        "name": "招商银行投资金条",
        "category": "gold_bar",
        "unit": "元/克",
        "source_type": "gold_quote",
        "source_ref": "bank-cmb",
        "params": {"section": "bank-cmb", "brand": "招行投资", "source_label": "招商银行投资金条", "color": "#B7791F"},
    },
    {
        "name": "周大福首饰金",
        "category": "gold_jewelry",
        "unit": "元/克",
        "source_type": "gold_quote",
        "source_ref": "zhoudafu",
        "params": {"brand": "周大福", "section": "zhoudafu", "jinjia_slug": "chowtaifook", "source_label": "周大福首饰金", "color": "#C05621"},
    },
    {
        "name": "老凤祥首饰金",
        "category": "gold_jewelry",
        "unit": "元/克",
        "source_type": "gold_quote",
        "source_ref": "laofengxiang",
        "params": {"brand": "老凤祥", "section": "laofengxiang", "jinjia_slug": "laofengxiang", "source_label": "老凤祥首饰金", "color": "#DD6B20"},
    },
    {
        "name": "周生生首饰金",
        "category": "gold_jewelry",
        "unit": "元/克",
        "source_type": "gold_quote",
        "source_ref": "zhoushengsheng",
        "params": {"brand": "周生生", "section": "zhoushengsheng", "jinjia_slug": "chowsangsang", "source_label": "周生生首饰金", "color": "#B7791F"},
    },
    {
        "name": "iPhone 17 Pro 256G 全新价（手动维护）",
        "category": "phone_new",
        "unit": "元/台",
        "source_type": "manual",
        "source_ref": "",
        "role": "new",
        "product_name": "iPhone 17 Pro 256G",
        "product_kind": "phone",
        "params": {"note": "手动录入电商到手价，也可编辑为京东SKU尝试自动抓取", "color": "#2B6CB0"},
    },
    {
        "name": "iPhone 17 Pro 256G 二手·95新（闲鱼手动跟踪）",
        "category": "phone_used",
        "unit": "元/台",
        "source_type": "xianyu",
        "source_ref": "iPhone 17 Pro 256G 95新",
        "role": "used",
        "product_name": "iPhone 17 Pro 256G",
        "product_kind": "phone",
        "params": {"condition": "95新", "storage": "256G", "color": "#38A169"},
    },
    {
        "name": "飞天茅台 53度 500ml（京东接口实测）",
        "category": "other",
        "unit": "元/瓶",
        "source_type": "jd",
        "source_ref": "100012043978",
        "role": "default",
        "product_name": "飞天茅台 53度 500ml",
        "product_kind": "general",
        "params": {"color": "#C53030"},
    },
]


def ensure_default_items() -> None:
    if db.list_items():
        return
    for spec in DEFAULT_ITEMS:
        spec = dict(spec)
        pname = spec.pop("product_name", None)
        pkind = spec.pop("product_kind", "general")
        if pname:
            spec["product_id"] = db.create_product(pname, pkind)["id"]
        spec["params"] = dict(spec.get("params", {}))
        db.create_item(spec)
