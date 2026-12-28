import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Optional

DB_PATH = Path(__file__).resolve().parent.parent / "price_tracker.db"
_lock = threading.RLock()


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


GOLD_CATEGORIES = ("gold_spot", "gold_bar", "gold_jewelry")
CATEGORY_DEFAULT_ROLE = {
    "phone_new": "new",
    "phone_used": "used",
    "gold_bar": "bar",
    "gold_jewelry": "jewelry",
    "gold_spot": "base",
    "other": "default",
}


def init_db() -> None:
    with _lock, get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'general',
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                category TEXT NOT NULL,
                unit TEXT NOT NULL DEFAULT '元',
                source_type TEXT NOT NULL,
                source_ref TEXT DEFAULT '',
                params TEXT DEFAULT '{}',
                target_price REAL,
                target_direction TEXT DEFAULT 'below',
                enabled INTEGER DEFAULT 1,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS price_points (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
                price REAL NOT NULL,
                ts INTEGER NOT NULL,
                source TEXT NOT NULL DEFAULT 'real',
                note TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_points_item_ts ON price_points(item_id, ts);
            """
        )
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(items)").fetchall()]
        if "product_id" not in cols:
            conn.execute("ALTER TABLE items ADD COLUMN product_id INTEGER")
        if "role" not in cols:
            conn.execute("ALTER TABLE items ADD COLUMN role TEXT")
        _migrate_to_products(conn)
        # 全库只保留真实数据：启动时清除任何遗留的演示/模型估算点
        conn.execute("DELETE FROM price_points WHERE source IN ('demo', 'estimate')")


def _migrate_to_products(conn: sqlite3.Connection) -> None:
    """把未归属商品的历史物品自动聚合为商品：黄金归入唯一“黄金”商品，手机按型号前缀聚合"""
    orphans = conn.execute("SELECT * FROM items WHERE product_id IS NULL ORDER BY id ASC").fetchall()
    if not orphans:
        return
    gold_pid = _find_or_create_product(conn, "黄金", "gold")
    now = int(time.time())
    for r in orphans:
        cat = r["category"]
        name = r["name"]
        role = CATEGORY_DEFAULT_ROLE.get(cat, "default")
        if cat in GOLD_CATEGORIES:
            pid = gold_pid
        elif cat in ("phone_new", "phone_used"):
            model = _extract_model_name(name)
            kind = "phone"
            row = conn.execute("SELECT id FROM products WHERE name=? AND kind=?", (model, kind)).fetchone()
            pid = row["id"] if row else conn.execute(
                "INSERT INTO products (name, kind, created_at) VALUES (?,?,?)", (model, kind, now)
            ).lastrowid
        else:
            clean_name = name.split("（")[0].strip() or name
            row = conn.execute("SELECT id FROM products WHERE name=? AND kind='general'", (clean_name,)).fetchone()
            pid = row["id"] if row else conn.execute(
                "INSERT INTO products (name, kind, created_at) VALUES (?,?,?)", (clean_name, "general", now)
            ).lastrowid
        conn.execute("UPDATE items SET product_id=?, role=? WHERE id=?", (pid, role, r["id"]))


def _extract_model_name(item_name: str) -> str:
    import re

    parts = re.split(r"新机|二手|（|\(|-", item_name, maxsplit=1)
    model = parts[0].strip(" ·-")
    return model or item_name


def _find_or_create_product(conn: sqlite3.Connection, name: str, kind: str) -> int:
    row = conn.execute("SELECT id FROM products WHERE name=? AND kind=?", (name, kind)).fetchone()
    if row:
        return row["id"]
    return conn.execute(
        "INSERT INTO products (name, kind, created_at) VALUES (?,?,?)", (name, kind, int(time.time()))
    ).lastrowid


# ---------- 商品（products）CRUD ----------

def list_products() -> list[dict[str, Any]]:
    with _lock, get_conn() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM products ORDER BY id ASC").fetchall()]


def get_product(pid: int) -> Optional[dict[str, Any]]:
    with _lock, get_conn() as conn:
        r = conn.execute("SELECT * FROM products WHERE id=?", (pid,)).fetchone()
        return dict(r) if r else None


def create_product(name: str, kind: str = "general") -> dict[str, Any]:
    with _lock, get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO products (name, kind, created_at) VALUES (?,?,?)", (name.strip(), kind, int(time.time()))
        )
        conn.commit()
        new_id = cur.lastrowid
    return get_product(new_id)  # type: ignore


def update_product(pid: int, data: dict[str, Any]) -> Optional[dict[str, Any]]:
    cur = get_product(pid)
    if not cur:
        return None
    name = (data.get("name") or cur["name"]).strip()
    kind = data.get("kind") or cur["kind"]
    with _lock, get_conn() as conn:
        conn.execute("UPDATE products SET name=?, kind=? WHERE id=?", (name, kind, pid))
    return get_product(pid)


def delete_product(pid: int) -> None:
    """删除商品及其名下所有价格序列与历史记录"""
    with _lock, get_conn() as conn:
        rows = conn.execute("SELECT id FROM items WHERE product_id=?", (pid,)).fetchall()
        for r in rows:
            conn.execute("DELETE FROM price_points WHERE item_id=?", (r["id"],))
            conn.execute("DELETE FROM items WHERE id=?", (r["id"],))
        conn.execute("DELETE FROM products WHERE id=?", (pid,))


def get_items_by_product(pid: int) -> list[dict[str, Any]]:
    with _lock, get_conn() as conn:
        rows = conn.execute("SELECT * FROM items WHERE product_id=? ORDER BY id ASC", (pid,)).fetchall()
        return [row_to_item(r) for r in rows]


def row_to_item(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    try:
        d["params"] = json.loads(d.get("params") or "{}")
    except Exception:
        d["params"] = {}
    d["enabled"] = bool(d["enabled"])
    return d


def list_items() -> list[dict[str, Any]]:
    with _lock, get_conn() as conn:
        rows = conn.execute("SELECT * FROM items ORDER BY id ASC").fetchall()
        return [row_to_item(r) for r in rows]


def get_item(item_id: int) -> Optional[dict[str, Any]]:
    with _lock, get_conn() as conn:
        r = conn.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
        return row_to_item(r) if r else None


def _resolve_product_and_role(data: dict[str, Any], current: Optional[dict[str, Any]] = None) -> tuple[Optional[int], str]:
    cat = data.get("category") or (current or {}).get("category") or "other"
    pid = data.get("product_id")
    if pid is None and current:
        pid = current.get("product_id")
    role = data.get("role") or (current or {}).get("role") or CATEGORY_DEFAULT_ROLE.get(cat, "default")
    with _lock, get_conn() as conn:
        if cat in GOLD_CATEGORIES:
            # 所有黄金相关序列统一归入唯一的“黄金”商品
            pid = _find_or_create_product(conn, "黄金", "gold")
        elif not pid:
            if cat in ("phone_new", "phone_used"):
                pname = _extract_model_name(data.get("name") or (current or {}).get("name") or "未命名手机")
                kind = "phone"
            else:
                pname = (data.get("name") or (current or {}).get("name") or "未命名商品").split("（")[0].strip()
                kind = "general"
            pid = _find_or_create_product(conn, pname, kind)
        else:
            # 若关联商品已存在，更新商品的类别一致性
            row = conn.execute("SELECT kind FROM products WHERE id=?", (pid,)).fetchone()
            if not row:
                # 传了无效 product_id 时兜底自动归类
                kind = "phone" if cat in ("phone_new", "phone_used") else "general"
                pid = _find_or_create_product(conn, data.get("name") or "新商品", kind)
    return pid, role


def create_item(data: dict[str, Any]) -> dict[str, Any]:
    pid, role = _resolve_product_and_role(data)
    with _lock, get_conn() as conn:
        cur = conn.execute(
            """INSERT INTO items
               (name, category, unit, source_type, source_ref, params, target_price, target_direction, enabled, created_at, product_id, role)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                data["name"],
                data["category"],
                data.get("unit", "元"),
                data.get("source_type", "manual"),
                data.get("source_ref", ""),
                json.dumps(data.get("params", {}), ensure_ascii=False),
                data.get("target_price"),
                data.get("target_direction", "below"),
                1 if data.get("enabled", True) else 0,
                int(time.time()),
                pid,
                role,
            ),
        )
        conn.commit()
        new_id = cur.lastrowid
    return get_item(new_id)  # type: ignore


def update_item(item_id: int, data: dict[str, Any]) -> Optional[dict[str, Any]]:
    current = get_item(item_id)
    if not current:
        return None
    merged = {**current, **{k: v for k, v in data.items() if v is not None or k in current}}
    pid, role = _resolve_product_and_role({**merged, "product_id": data.get("product_id", current.get("product_id")), "role": data.get("role", current.get("role"))}, current)
    with _lock, get_conn() as conn:
        conn.execute(
            """UPDATE items SET name=?, category=?, unit=?, source_type=?, source_ref=?, params=?,
               target_price=?, target_direction=?, enabled=?, product_id=?, role=? WHERE id=?""",
            (
                merged["name"],
                merged["category"],
                merged["unit"],
                merged["source_type"],
                merged["source_ref"],
                json.dumps(merged["params"], ensure_ascii=False),
                merged["target_price"],
                merged["target_direction"],
                1 if merged["enabled"] else 0,
                pid,
                role,
                item_id,
            ),
        )
    return get_item(item_id)


def delete_item(item_id: int) -> None:
    with _lock, get_conn() as conn:
        conn.execute("DELETE FROM price_points WHERE item_id=?", (item_id,))
        conn.execute("DELETE FROM items WHERE id=?", (item_id,))


def add_point(item_id: int, price: float, ts: Optional[int] = None, source: str = "real", note: str = "") -> dict[str, Any]:
    if source in ("demo", "estimate"):
        raise ValueError("系统已禁用演示/模型估算数据，只允许写入真实或手动记录")
    ts = ts or int(time.time())
    with _lock, get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO price_points (item_id, price, ts, source, note) VALUES (?,?,?,?,?)",
            (item_id, round(float(price), 2), ts, source, note),
        )
        return {"id": cur.lastrowid, "item_id": item_id, "price": round(float(price), 2), "ts": ts, "source": source, "note": note}


def get_points(item_id: int, days: Optional[int] = None, include_demo: bool = False) -> list[dict[str, Any]]:
    # 永久过滤演示与模型估算点（include_demo 参数仅为兼容旧调用保留，不再生效）
    sql = "SELECT id, price, ts, source, note FROM price_points WHERE item_id=? AND source NOT IN ('demo', 'estimate')"
    args: list[Any] = [item_id]
    if days is not None and days > 0:
        sql += " AND ts>=?"
        args.append(int(time.time()) - days * 86400)
    sql += " ORDER BY ts ASC"
    with _lock, get_conn() as conn:
        return [dict(r) for r in conn.execute(sql, args).fetchall()]


def latest_point(item_id: int) -> Optional[dict[str, Any]]:
    with _lock, get_conn() as conn:
        r = conn.execute(
            "SELECT id, price, ts, source, note FROM price_points WHERE item_id=? AND source NOT IN ('demo', 'estimate') ORDER BY ts DESC LIMIT 1",
            (item_id,),
        ).fetchone()
        return dict(r) if r else None


def replace_non_manual_daily_points(item_id: int, daily: list[tuple[str, float]], note_tpl: str) -> int:
    """用真实历史日序列替换某物品的所有非手动价格点（清除演示点与旧模型估算点）。
    daily 为 [(YYYY-MM-DD, price)]，每个交易日归一到北京时间 15:00，保证每天恰好一条真实收盘/挂牌价。
    """
    from datetime import datetime
    from zoneinfo import ZoneInfo

    bj = ZoneInfo("Asia/Shanghai")
    rows = []
    for dstr, price in daily:
        dt_obj = datetime.strptime(dstr, "%Y-%m-%d").replace(hour=15, minute=0, tzinfo=bj)
        rows.append((item_id, round(float(price), 2), int(dt_obj.timestamp()), "real", note_tpl.format(date=dstr)))
    with _lock, get_conn() as conn:
        conn.execute("DELETE FROM price_points WHERE item_id=? AND source != 'manual'", (item_id,))
        conn.executemany(
            "INSERT INTO price_points (item_id, price, ts, source, note) VALUES (?,?,?,?,?)",
            rows,
        )
    return len(rows)


def upsert_daily_real_point(item_id: int, day_str: str, price: float, note: str) -> None:
    """将某一天的公开挂牌价写入为唯一一条 real 点（重复刷新同一天不会产生重复点或尖刺）。"""
    from datetime import datetime
    from zoneinfo import ZoneInfo

    bj = ZoneInfo("Asia/Shanghai")
    dt_obj = datetime.strptime(day_str, "%Y-%m-%d").replace(hour=15, minute=0, tzinfo=bj)
    day_start = int(dt_obj.replace(hour=0, minute=0, second=0).timestamp())
    day_end = day_start + 86400
    ts = int(dt_obj.timestamp())
    with _lock, get_conn() as conn:
        conn.execute(
            "DELETE FROM price_points WHERE item_id=? AND ts>=? AND ts<? AND source != 'manual'",
            (item_id, day_start, day_end),
        )
        conn.execute(
            "INSERT INTO price_points (item_id, price, ts, source, note) VALUES (?,?,?, 'real', ?)",
            (item_id, round(float(price), 2), ts, note),
        )


def clear_points(item_id: Optional[int] = None, source: Optional[str] = None) -> int:
    sql = "DELETE FROM price_points WHERE 1=1"
    args: list[Any] = []
    if item_id is not None:
        sql += " AND item_id=?"
        args.append(item_id)
    if source:
        sql += " AND source=?"
        args.append(source)
    with _lock, get_conn() as conn:
        cur = conn.execute(sql, args)
        return cur.rowcount
