"""PakAgriShare Python helper (Vercel Python serverless function).

Route: /api/python_helper   (GET query string or POST JSON)

Modes:
  mode=crop    crop, weight_maunds, rate_per_maund
               Direct-to-buyer earnings vs. a traditional middleman (arhti)
               chain that keeps about 18% of the sale.
  mode=rental  hours_per_day, rate_per_hour, days_per_month
               Monthly tractor / machinery rental estimate.

If mode is missing it is inferred from the fields sent.
Standard library only: no requirements.txt needed.
"""

from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
import json
import math

MIDDLEMAN_RATE = 0.18
MAX_BODY = 16 * 1024

CROP_FIELDS = ("weight_maunds", "rate_per_maund")
RENTAL_FIELDS = ("hours_per_day", "rate_per_hour", "days_per_month")

# Upper bounds keep the numbers realistic and stop overflow abuse.
LIMITS = {
    "weight_maunds": 1_000_000,
    "rate_per_maund": 1_000_000,
    "hours_per_day": 24,
    "rate_per_hour": 1_000_000,
    "days_per_month": 31,
}


class InputError(ValueError):
    """A user-facing input problem (field name + short code)."""

    def __init__(self, field, code):
        super().__init__(f"{field}:{code}")
        self.field = field
        self.code = code


def _num(data, field):
    raw = data.get(field)
    if isinstance(raw, list):
        raw = raw[0] if raw else None
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        raise InputError(field, "missing")
    if isinstance(raw, bool):
        raise InputError(field, "not_a_number")
    try:
        value = float(str(raw).replace(",", "").strip())
    except (TypeError, ValueError):
        raise InputError(field, "not_a_number")
    if not math.isfinite(value) or value <= 0:
        raise InputError(field, "must_be_positive")
    if value > LIMITS[field]:
        raise InputError(field, "too_large")
    return value


def _text(data, field, default=""):
    raw = data.get(field, default)
    if isinstance(raw, list):
        raw = raw[0] if raw else default
    return str(raw or default).strip()[:40]


def _round(x):
    return int(round(x))


def crop_estimate(data):
    crop = _text(data, "crop", "crop") or "crop"
    weight = _num(data, "weight_maunds")
    rate = _num(data, "rate_per_maund")

    gross = weight * rate
    middleman_cut = gross * MIDDLEMAN_RATE
    via_middleman = gross - middleman_cut

    amt = f"PKR {_round(middleman_cut):,}"
    return {
        "status": "ok",
        "mode": "crop",
        "engine": "python",
        "crop": crop,
        "inputs": {"weight_maunds": weight, "rate_per_maund": rate},
        "estimated_total": _round(gross),
        "via_middleman": _round(via_middleman),
        "middleman_savings": _round(middleman_cut),
        "middleman_rate_pct": int(MIDDLEMAN_RATE * 100),
        "tip_en": (
            f"Selling {weight:g} maunds of {crop} directly to the buyer keeps about "
            f"{amt} in your pocket that a middleman chain would usually take."
        ),
        "tip_ur": (
            f"{weight:g} من {crop} براہ راست خریدار کو بیچنے سے تقریباً {amt} "
            f"آپ کی جیب میں رہتے ہیں جو عام طور پر آڑھتی رکھ لیتا ہے۔"
        ),
    }


def rental_estimate(data):
    hours = _num(data, "hours_per_day")
    rate = _num(data, "rate_per_hour")
    days = _num(data, "days_per_month")

    daily = hours * rate
    monthly = daily * days
    # Same 18% middleman comparison: what a broker would usually skim.
    middleman_cut = monthly * MIDDLEMAN_RATE

    amt = f"PKR {_round(monthly):,}"
    return {
        "status": "ok",
        "mode": "rental",
        "engine": "python",
        "inputs": {"hours_per_day": hours, "rate_per_hour": rate, "days_per_month": days},
        "estimated_total": _round(monthly),
        "daily_total": _round(daily),
        "total_hours": _round(hours * days),
        "middleman_savings": _round(middleman_cut),
        "middleman_rate_pct": int(MIDDLEMAN_RATE * 100),
        "tip_en": (
            f"{hours:g} hours a day for {days:g} days can earn about {amt} a month. "
            f"Renting directly to farmers means no broker cut."
        ),
        "tip_ur": (
            f"روزانہ {hours:g} گھنٹے، {days:g} دن کام سے ماہانہ تقریباً {amt} کمائی ہو سکتی ہے۔ "
            f"کسانوں کو براہ راست کرایہ پر دینے سے کوئی دلال کمیشن نہیں۔"
        ),
    }


def compute(data):
    mode = _text(data, "mode").lower()
    if not mode:
        if any(k in data for k in RENTAL_FIELDS):
            mode = "rental"
        elif any(k in data for k in CROP_FIELDS):
            mode = "crop"
    if mode == "crop":
        return crop_estimate(data)
    if mode == "rental":
        return rental_estimate(data)
    raise InputError("mode", "unknown")


class handler(BaseHTTPRequestHandler):
    def _send(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _run(self, data):
        try:
            self._send(200, compute(data))
        except InputError as e:
            self._send(400, {"status": "error", "field": e.field, "code": e.code})
        except Exception:  # never leak a traceback to the client
            self._send(500, {"status": "error", "code": "server_error"})

    def do_OPTIONS(self):
        self._send(200, {"status": "ok"})

    def do_GET(self):
        qs = parse_qs(urlparse(self.path).query)
        if not qs:
            self._send(200, {
                "status": "ok",
                "engine": "python",
                "service": "PakAgriShare Python helper",
                "modes": {"crop": ["crop", *CROP_FIELDS], "rental": list(RENTAL_FIELDS)},
            })
            return
        self._run(qs)

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            self._send(400, {"status": "error", "field": "body", "code": "bad_body"})
            return
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            self._send(400, {"status": "error", "field": "body", "code": "bad_json"})
            return
        if not isinstance(data, dict):
            self._send(400, {"status": "error", "field": "body", "code": "bad_json"})
            return
        self._run(data)

    def log_message(self, *args):  # keep Vercel logs quiet
        pass
