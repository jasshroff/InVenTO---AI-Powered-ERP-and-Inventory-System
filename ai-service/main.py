"""InVenTO AI service — sales analytics, forecasting and stocking recommendations
computed from the store's own MongoDB data."""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import os
import threading

import time

import jwt
import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from bson import ObjectId
from pymongo import MongoClient

from intent.dataset import INTENTS
from intent.model import IntentModel
from intent import train as intent_train

app = FastAPI(title="InVenTO AI Service", version="3.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)

MONGO_URI = os.getenv("MONGO_URI", "mongodb://localhost:27017/invento")
JWT_SECRET = os.getenv("JWT_SECRET", "invento_jwt_secret")
TZ_NAME = os.getenv("TZ", "Asia/Kolkata")
TZ = ZoneInfo(TZ_NAME)
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

_client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000, tz_aware=True)
db = _client.get_default_database(default="invento")


_suspension_cache = {"at": 0.0, "suspended": False, "message": ""}


def _store_suspended():
    """The main API decides whether InvyoX has suspended this store (disabled, or licence lease
    expired) and records it in support_connector; the AI service honours the same decision."""
    now = time.monotonic()
    if now - _suspension_cache["at"] > 10:
        try:
            doc = db.support_connector.find_one({"key": "connector"}, {"suspended": 1}) or {}
            _suspension_cache["suspended"] = bool(doc.get("suspended"))
        except Exception:
            pass  # keep the last known state if the database blips
        _suspension_cache["at"] = now
    return _suspension_cache["suspended"]


def require_user(authorization: str = Header(default="")):
    """Accept the same JWT the main API issues; like the API, the account must still be active
    and the token not revoked by a password change."""
    if not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing token")
    try:
        claims = jwt.decode(authorization[7:], JWT_SECRET, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    try:
        account = db.users.find_one({"_id": ObjectId(str(claims.get("id")))}, {"role": 1, "is_active": 1, "token_version": 1})
    except Exception:
        account = None
    if not account or account.get("is_active") is False or int(claims.get("tv") or 0) != int(account.get("token_version") or 0):
        raise HTTPException(status_code=401, detail="Your session has ended. Please sign in again.")
    claims["role"] = account.get("role", claims.get("role"))
    if _store_suspended():
        raise HTTPException(status_code=423, detail="This store's InVenTO access is suspended. Please contact InvyoX support.")
    return claims


# Owner-configurable access (Settings → Roles / Features); defaults mirror the main API
DEFAULT_REPORT_ROLES = {"manager"}


def require_analytics(user=Depends(require_user)):
    if user.get("role") == "admin":
        return user
    store = db.settings.find_one({"key": "store"}, {"role_permissions": 1, "modules": 1}) or {}
    if (store.get("modules") or {}).get("analytics") is False:
        raise HTTPException(status_code=403, detail="AI analytics is switched off in Settings → Features.")
    perms = (store.get("role_permissions") or {}).get(user.get("role"))
    allowed = "reports" in perms if isinstance(perms, list) else user.get("role") in DEFAULT_REPORT_ROLES
    if not allowed:
        raise HTTPException(status_code=403, detail="Ask the owner to allow reports for your role.")
    return user


def now():
    return datetime.now(TZ)


def month_keys(count: int):
    """The last `count` months as YYYY-MM strings, oldest first (current month last)."""
    today = now()
    keys = []
    y, m = today.year, today.month
    for _ in range(count):
        keys.append(f"{y:04d}-{m:02d}")
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return keys[::-1]


def label(key: str) -> str:
    y, m = key.split("-")
    return f"{MONTHS[int(m) - 1]} {y[2:]}"


def product_name(category: str, sub_category: str | None) -> str:
    cat = (category or "other").title()
    sub = (sub_category or "").strip()
    if not sub or sub == "other":
        return f"{cat} Items"
    return f"{cat} {sub.title()}"


def monthly_revenue(months: int = 12):
    since = now().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    for _ in range(months - 1):
        since = (since - timedelta(days=1)).replace(day=1)
    rows = db.invoices.aggregate([
        {"$match": {"billing_type": "sale", "status": {"$ne": "cancelled"}, "invoice_date": {"$gte": since}}},
        {"$group": {
            "_id": {"$dateToString": {"format": "%Y-%m", "date": "$invoice_date", "timezone": TZ_NAME}},
            "revenue": {"$sum": "$grand_total"},
            "transactions": {"$sum": 1},
        }},
    ])
    by_month = {r["_id"]: r for r in rows}
    return [
        {
            "key": k,
            "month": label(k),
            "revenue": round(by_month.get(k, {}).get("revenue", 0), 2),
            "transactions": by_month.get(k, {}).get("transactions", 0),
        }
        for k in month_keys(months)
    ]


# ---------------------------------------------------------------------------
# Indian jewellery demand calendar. Lunar festivals move each year, so events are
# expressed as month windows rather than exact dates.
# ---------------------------------------------------------------------------
EVENTS = [
    {"event": "Makar Sankranti / Pongal", "months": [1], "impact": "medium",
     "focus": ["gold coin", "silver", "chain"],
     "suggestion": "Gold coins, light chains and silver gifting items sell well around the harvest festivals."},
    {"event": "Akshaya Tritiya", "months": [4, 5], "impact": "very_high",
     "focus": ["gold coin", "chain", "mangalsutra", "bangle"],
     "suggestion": "Considered the most auspicious day to buy gold — stock 22K chains, coins, mangalsutras and bangles."},
    {"event": "Summer wedding muhurats", "months": [4, 5, 6], "impact": "high",
     "focus": ["necklace", "bangle", "mangalsutra", "earring"],
     "suggestion": "Bridal necklace sets, heavy bangles and mangalsutras see strong demand."},
    {"event": "Raksha Bandhan", "months": [8], "impact": "medium",
     "focus": ["silver", "bracelet", "pendant"],
     "suggestion": "Silver rakhis, light bracelets and pendants are popular gifts."},
    {"event": "Navratri & Dussehra", "months": [9, 10], "impact": "high",
     "focus": ["silver", "earring", "anklet", "necklace"],
     "suggestion": "Traditional and oxidised silver jewellery, earrings and anklets move quickly."},
    {"event": "Dhanteras & Diwali", "months": [10, 11], "impact": "very_high",
     "focus": ["gold coin", "chain", "bangle", "silver", "ring"],
     "suggestion": "Peak buying season — gold coins, chains, bangles and silver articles. Ensure ample stock and staff."},
    {"event": "Winter wedding season", "months": [11, 12, 1, 2], "impact": "very_high",
     "focus": ["necklace", "bangle", "mangalsutra", "ring", "earring"],
     "suggestion": "The biggest bridal season — bridal sets, bangles, rings and mangalsutras see 2–3× normal demand."},
]

# Typical relative demand (0–100) through the year for Indian jewellery retail.
SEASON_PROFILE = {
    1: (85, 30, 60), 2: (70, 35, 55), 3: (50, 25, 50), 4: (95, 85, 50), 5: (90, 45, 55), 6: (45, 15, 50),
    7: (30, 10, 45), 8: (45, 55, 50), 9: (45, 65, 50), 10: (80, 95, 70), 11: (95, 90, 75), 12: (90, 55, 65),
}


def upcoming_events(within_months: int = 4):
    today = now()
    horizon = [((today.month - 1 + i) % 12) + 1 for i in range(within_months)]
    out = []
    for ev in EVENTS:
        hit = next((i for i, m in enumerate(horizon) if m in ev["months"]), None)
        if hit is None:
            continue
        window = ev["months"]
        span = f"{MONTHS[window[0] - 1]}–{MONTHS[window[-1] - 1]}" if len(window) > 1 else MONTHS[window[0] - 1]
        year = today.year + (1 if horizon[hit] < today.month else 0)
        out.append({
            **{k: ev[k] for k in ("event", "impact", "suggestion", "focus")},
            "date": f"On now ({span})" if hit == 0 else f"{span} {year}",
            "months_away": hit,
        })
    out.sort(key=lambda e: (e["months_away"], e["impact"] != "very_high"))
    return out


@app.get("/api/ai/health")
def health():
    try:
        _client.admin.command("ping")
        return {"status": "OK", "database": "Connected"}
    except Exception:
        raise HTTPException(status_code=503, detail="Database unavailable")


@app.get("/api/ai/sales-trends")
def sales_trends(_user=Depends(require_analytics)):
    monthly = monthly_revenue(12)
    cats = db.invoices.aggregate([
        {"$match": {"billing_type": "sale", "status": {"$ne": "cancelled"}}},
        {"$unwind": "$items"},
        {"$group": {
            "_id": {"category": "$items.category", "sub": "$items.sub_category"},
            "value": {"$sum": "$items.item_total"},
            "count": {"$sum": 1},
        }},
        {"$sort": {"value": -1}},
    ])
    top = [{"name": product_name(c["_id"].get("category"), c["_id"].get("sub")), "value": round(c["value"], 2), "count": c["count"]}
           for c in cats]
    if len(top) > 5:
        rest = top[5:]
        top = top[:5] + [{"name": "Others", "value": round(sum(r["value"] for r in rest), 2), "count": sum(r["count"] for r in rest)}]
    return {
        "monthly_sales": [{k: m[k] for k in ("month", "revenue", "transactions")} for m in monthly],
        "top_categories": top,
        "has_data": any(m["transactions"] for m in monthly),
    }


@app.get("/api/ai/inventory-insights")
def inventory_insights(_user=Depends(require_analytics)):
    since = now() - timedelta(days=90)
    fast = list(db.inventories.aggregate([
        {"$match": {"is_sold": True, "sold_date": {"$gte": since}}},
        {"$project": {
            "category": 1, "sub_category": 1,
            "days": {"$divide": [{"$subtract": ["$sold_date", "$createdAt"]}, 86400000]},
        }},
        {"$group": {
            "_id": {"category": "$category", "sub": "$sub_category"},
            "sold": {"$sum": 1},
            "avg_days": {"$avg": "$days"},
        }},
        {"$sort": {"sold": -1, "avg_days": 1}},
        {"$limit": 5},
    ]))
    fast_moving = [{
        "item": product_name(f["_id"].get("category"), f["_id"].get("sub")),
        "avg_days_sold": max(0, round(f["avg_days"] or 0)),
        "sold_last_month": f["sold"],  # kept for UI compatibility; window is 90 days
        "sold_90d": f["sold"],
    } for f in fast]

    slow = db.inventories.find(
        {"is_active": True, "is_sold": False},
        {"item_name": 1, "item_code": 1, "quantity": 1, "createdAt": 1},
    ).sort("createdAt", 1).limit(5)
    today = now()
    slow_moving = [{
        "item": f"{s['item_name']} ({s.get('item_code', '')})",
        "days_in_stock": max(0, (today - s["createdAt"]).days) if s.get("createdAt") else 0,
        "stock": s.get("quantity", 1),
    } for s in slow]
    slow_moving = [s for s in slow_moving if s["days_in_stock"] >= 30]

    return {"fast_moving": fast_moving, "slow_moving": slow_moving}


@app.get("/api/ai/revenue-forecast")
def revenue_forecast(_user=Depends(require_analytics)):
    monthly = monthly_revenue(12)
    completed = monthly[:-1]  # current month is still in progress
    active = [m for m in completed if m["revenue"] > 0]

    forecast = None
    method = "insufficient_data"
    if len(active) >= 3:
        # Linear trend over the months that had sales, scaled by the seasonal profile
        first = next(i for i, m in enumerate(completed) if m["revenue"] > 0)
        series = completed[first:]
        x = np.arange(len(series))
        y = np.array([m["revenue"] for m in series], dtype=float)
        slope, intercept = np.polyfit(x, y, 1)
        trend = max(0.0, slope * len(series) + intercept)
        next_month = (now().month % 12) + 1
        this_month = now().month
        seasonal = (sum(SEASON_PROFILE[next_month]) / max(1, sum(SEASON_PROFILE[this_month])))
        forecast = round(trend * seasonal, 2)
        method = "linear_trend_seasonal"
    elif active:
        forecast = round(sum(m["revenue"] for m in active) / len(active), 2)
        method = "average"

    growth = 0.0
    if len(completed) >= 2 and completed[-2]["revenue"] > 0:
        growth = round((completed[-1]["revenue"] - completed[-2]["revenue"]) / completed[-2]["revenue"] * 100, 1)

    return {
        "next_month": forecast or 0,
        "method": method,
        "growth_pct": growth,
        "current_month_to_date": monthly[-1]["revenue"],
        "total_customers": db.customers.count_documents({"is_active": True}),
    }


@app.get("/api/ai/customer-insights")
def customer_insights(_user=Depends(require_analytics)):
    start_of_month = now().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    total = db.customers.count_documents({"is_active": True})
    new_this_month = db.customers.count_documents({"is_active": True, "createdAt": {"$gte": start_of_month}})

    per_customer = list(db.invoices.aggregate([
        {"$match": {"billing_type": "sale", "status": {"$ne": "cancelled"}, "customer_id": {"$ne": None}}},
        {"$group": {"_id": "$customer_id", "visits": {"$sum": 1}, "spent": {"$sum": "$grand_total"}}},
    ]))
    buyers = len(per_customer)
    repeat = sum(1 for c in per_customer if c["visits"] >= 2)
    sales = db.invoices.aggregate([
        {"$match": {"billing_type": "sale", "status": {"$ne": "cancelled"}}},
        {"$group": {"_id": None, "avg": {"$avg": "$grand_total"}}},
    ])
    avg = next(sales, {}).get("avg") or 0

    top = db.customers.find({"is_active": True, "total_purchases": {"$gt": 0}}, {"full_name": 1, "total_purchases": 1}) \
        .sort("total_purchases", -1).limit(5)

    return {
        "total_customers": total,
        "new_this_month": new_this_month,
        "retention_rate": round(repeat / buyers * 100, 1) if buyers else 0,
        "avg_purchase_value": round(avg, 2),
        "top_customers": [{"name": c["full_name"], "total": c["total_purchases"]} for c in top],
    }


@app.get("/api/ai/seasonal-demand")
def seasonal_demand(_user=Depends(require_analytics)):
    current = now().month
    events = upcoming_events(4)
    return {
        "seasons": [
            {"month": MONTHS[m - 1], "bridal": b, "festive": f, "everyday": e}
            for m, (b, f, e) in SEASON_PROFILE.items()
        ],
        "current_month": MONTHS[current - 1],
        "current_outlook": {
            "bridal": SEASON_PROFILE[current][0], "festive": SEASON_PROFILE[current][1], "everyday": SEASON_PROFILE[current][2],
        },
        "upcoming_events": [{k: e[k] for k in ("event", "date", "impact", "suggestion")} for e in events],
    }


@app.get("/api/ai/recommendations")
def recommendations(_user=Depends(require_analytics)):
    """Stocking advice combining upcoming demand events with the store's actual stock and sales."""
    today = now()
    since = today - timedelta(days=90)

    stock = {}
    for row in db.inventories.aggregate([
        {"$match": {"is_active": True, "is_sold": False}},
        {"$group": {"_id": {"category": "$category", "sub": "$sub_category"}, "qty": {"$sum": "$quantity"},
                    "oldest": {"$min": "$createdAt"}}},
    ]):
        stock[(row["_id"].get("category"), row["_id"].get("sub") or "other")] = row

    sold = {}
    for row in db.inventories.aggregate([
        {"$match": {"is_sold": True, "sold_date": {"$gte": since}}},
        {"$group": {"_id": {"category": "$category", "sub": "$sub_category"}, "sold": {"$sum": 1}}},
    ]):
        sold[(row["_id"].get("category"), row["_id"].get("sub") or "other")] = row["sold"]

    recos = []
    seen = set()

    # 1. Repeat sellers running low (pieces are often one-offs, so need at least 2 sales)
    for key, n in sorted(sold.items(), key=lambda kv: -kv[1]):
        if n < 2:
            continue
        qty = stock.get(key, {}).get("qty", 0)
        monthly_rate = n / 3
        if qty < monthly_rate * 1.5:
            seen.add(key)
            recos.append({
                "category": product_name(*key),
                "action": "INCREASE STOCK",
                "urgency": "high" if qty == 0 and n >= 3 else "medium",
                "reason": f"Sold {n} in the last 90 days (about {monthly_rate:.1f} a month) but only {qty} left in stock.",
                "predicted_demand": f"{n} sold / 90d",
            })

    # 2. Upcoming festival / wedding demand
    for ev in upcoming_events(3):
        uplift = {"very_high": "+150%", "high": "+80%", "medium": "+40%"}.get(ev["impact"], "+20%")
        in_stock = sum(v["qty"] for k, v in stock.items() if any(f in (k[1] or "") or f == k[0] for f in ev["focus"]))
        recos.append({
            "category": ev["event"],
            "action": "INCREASE STOCK" if ev["impact"] in ("very_high", "high") else "MAINTAIN",
            "urgency": "high" if ev["months_away"] <= 1 and ev["impact"] == "very_high" else "medium",
            "reason": f"{ev['suggestion']} Expected {ev['date']}. You currently hold {in_stock} matching pieces.",
            "predicted_demand": uplift,
        })

    # 3. Ageing stock that isn't selling
    for key, row in stock.items():
        if key in seen or key in sold or not row.get("oldest"):
            continue
        age = (today - row["oldest"]).days
        if age >= 120:
            recos.append({
                "category": product_name(*key),
                "action": "REDUCE ORDERS",
                "urgency": "medium" if age >= 180 else "low",
                "reason": f"{row['qty']} piece(s) unsold for up to {age} days with no sales in 90 days. Consider a display refresh, offer, or remaking.",
                "predicted_demand": "-",
            })

    order = {"high": 0, "medium": 1, "low": 2}
    recos.sort(key=lambda r: order.get(r["urgency"], 3))
    return {"recommendations": recos[:10]}


# ─── Intent model (trained from scratch, see intent/) ─────────────────────────

_model_lock = threading.Lock()
_retrain_lock = threading.Lock()
_intent_model = None
_model_mtime = 0.0
_retrain_state = {"running": False, "last": None, "pending": False}


def _load_model():
    global _intent_model, _model_mtime
    if not os.path.exists(intent_train.MODEL_PATH):
        intent_train.train(use_feedback=True)
    with _model_lock:
        _model_mtime = os.path.getmtime(intent_train.MODEL_PATH)
        _intent_model = IntentModel.load(intent_train.MODEL_PATH)


def _current_model():
    """Pick up a model retrained outside this process (`python -m intent.train --feedback`)."""
    try:
        if os.path.getmtime(intent_train.MODEL_PATH) > _model_mtime:
            _load_model()
    except Exception as e:  # file mid-write: keep serving the model already loaded
        print(f"Intent model reload skipped: {e}")
    return _intent_model


def _retrain_background():
    """Retrain with staff corrections and hot-swap the model; coalesces bursts of feedback."""
    if not _retrain_lock.acquire(blocking=False):
        _retrain_state["pending"] = True
        return
    try:
        while True:
            _retrain_state.update(running=True, pending=False)
            intent_train.train(use_feedback=True, log=lambda *_: None)
            _load_model()
            _retrain_state.update(running=False, last=datetime.now(TZ).isoformat())
            if not _retrain_state["pending"]:
                break
    except Exception as e:
        print(f"Intent retrain failed: {e}")
        _retrain_state["running"] = False
    finally:
        _retrain_lock.release()


_load_model()
# Corrections are kept in MongoDB; fold them in once at startup (a rebuilt image starts from base data)
try:
    if db.assistant_feedback.count_documents({}) > 0:
        threading.Thread(target=_retrain_background, daemon=True).start()
except Exception:
    pass


class IntentQuery(BaseModel):
    text: str


class IntentFeedback(BaseModel):
    text: str
    intent: str
    predicted: str | None = None


@app.post("/api/ai/intent")
def classify_intent(q: IntentQuery, _user=Depends(require_user)):
    text = q.text.strip()[:500]
    if not text:
        return {"intent": "greeting", "confidence": 1.0, "alternatives": []}
    model = _current_model()
    with _model_lock:
        top = model.predict(text, top=3)
    return {
        "intent": top[0][0],
        "confidence": round(top[0][1], 4),
        "alternatives": [{"intent": i, "confidence": round(c, 4)} for i, c in top[1:]],
    }


@app.get("/api/ai/intent/info")
def intent_info(_user=Depends(require_user)):
    model = _current_model()
    return {
        **model.meta,
        "labels": model.labels,
        "retraining": _retrain_state["running"],
        "last_retrain": _retrain_state["last"],
        "feedback_total": db.assistant_feedback.count_documents({}),
    }


@app.post("/api/ai/intent/feedback")
def intent_feedback(f: IntentFeedback, user=Depends(require_user)):
    if f.intent not in INTENTS:
        raise HTTPException(status_code=400, detail="Unknown intent")
    text = f.text.strip()[:500]
    if not text:
        raise HTTPException(status_code=400, detail="Empty text")
    db.assistant_feedback.update_one(
        {"text": text},
        {"$set": {"text": text, "intent": f.intent, "predicted": f.predicted, "by": user.get("full_name"), "at": datetime.now(TZ)}},
        upsert=True,
    )
    threading.Thread(target=_retrain_background, daemon=True).start()
    return {"ok": True, "retraining": True}
