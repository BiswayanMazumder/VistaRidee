import hashlib
import hmac
import ipaddress
import logging
import math
import os
import re
import secrets
import threading
import time

import psycopg2
import requests
from dotenv import load_dotenv
from flask import Flask, g, jsonify, request
from flask_cors import CORS
from upstash_redis import Redis
from werkzeug.security import generate_password_hash

load_dotenv()

logging.basicConfig(
    level=logging.DEBUG,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("vistaride")
logging.getLogger("urllib3").setLevel(logging.INFO)

app = Flask(__name__)

DEFAULT_ORIGINS = (
    "http://localhost:3000,http://127.0.0.1:3000,"
    "http://localhost:5173,http://127.0.0.1:5173"
)
ALLOWED_ORIGINS = [
    o.strip() for o in os.getenv("ALLOWED_ORIGINS", DEFAULT_ORIGINS).split(",") if o.strip()
]
CORS(app, origins=ALLOWED_ORIGINS)
log.info("startup: allowed CORS origins = %s", ALLOWED_ORIGINS)

NOMINATIM_BASE_URL = (
    os.getenv("NOMINATIM_BASE_URL") or "https://nominatim.openstreetmap.org"
).rstrip("/")
NOMINATIM_SEARCH_URL = f"{NOMINATIM_BASE_URL}/search"
NOMINATIM_REVERSE_URL = f"{NOMINATIM_BASE_URL}/reverse"
NOMINATIM_USER_AGENT = (
    os.getenv("NOMINATIM_USER_AGENT") or "VistaRide/1.0 (contact@vistaride.local)"
).strip()
NOMINATIM_EMAIL = (os.getenv("NOMINATIM_EMAIL") or "").strip()
NOMINATIM_COUNTRYCODES = (os.getenv("NOMINATIM_COUNTRYCODES") or "in").strip().lower()
NOMINATIM_LIMIT = max(1, min(int(os.getenv("NOMINATIM_LIMIT") or "6"), 20))
SEARCH_RADIUS_KM = max(1.0, min(float(os.getenv("SEARCH_RADIUS_KM") or "25"), 100.0))

IP_API_URL = "http://ip-api.com/json/{ip}"
IPWHO_URL = "https://ipwho.is/{ip}"

MAX_QUERY_CHARS = 120
TIMEOUT = 8
CACHE_MAX = 500
IP_CACHE_TTL = 600
REVERSE_CACHE = {}
SEARCH_CACHE = {}
PLACE_CACHE = {}
IP_CACHE = {}

EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")
PHONE_RE = re.compile(r"^\+?[0-9\s\-]{7,15}$")
OTP_TTL_SECONDS = int(os.getenv("OTP_TTL_SECONDS") or "300")
OTP_RESEND_COOLDOWN = int(os.getenv("OTP_RESEND_COOLDOWN") or "30")
OTP_EMAIL_TIMEOUT = 10
OTP_REAL_MODE = (os.getenv("OTP_REAL_MODE") or "no").strip().lower() in ("yes", "true", "1", "on")
SAMPLE_OTP = (os.getenv("SAMPLE_OTP") or "123456").strip()
if not re.fullmatch(r"\d{6}", SAMPLE_OTP):
    SAMPLE_OTP = "123456"
OTP_MAX_ATTEMPTS = int(os.getenv("OTP_MAX_ATTEMPTS") or "5")
SIGNUP_TOKEN_TTL = int(os.getenv("SIGNUP_TOKEN_TTL") or "600")
USERNAME_RE = re.compile(r"^[a-z0-9_.]{3,20}$")
NEON_AUTH_URL = (os.getenv("NEON_AUTH_URL") or "").rstrip("/")
_schema_ready = False

_rate_lock = threading.Lock()
_last_nominatim_ts = 0.0
_redis = None


class ConfigError(Exception):
    pass


class PlaceExpired(Exception):
    pass


@app.before_request
def log_request():
    g.started = time.time()
    origin = request.headers.get("Origin")
    log.debug(
        "request: %s %s | origin=%s | remote=%s | xff=%s",
        request.method,
        request.full_path,
        origin,
        request.remote_addr,
        request.headers.get("X-Forwarded-For"),
    )
    if origin and origin not in ALLOWED_ORIGINS:
        log.warning(
            "request: origin %s is NOT in ALLOWED_ORIGINS %s - browser will block the response (CORS)",
            origin,
            ALLOWED_ORIGINS,
        )


@app.after_request
def log_response(response):
    elapsed = (time.time() - getattr(g, "started", time.time())) * 1000
    log.debug(
        "response: %s %s -> %s in %.0fms",
        request.method,
        request.path,
        response.status_code,
        elapsed,
    )
    return response


def error(message, status=400):
    log.error("error response: %s (%s)", message, status)
    return jsonify({"ok": False, "error": message}), status


def valid_coords(lat, lng):
    try:
        lat, lng = float(lat), float(lng)
    except (TypeError, ValueError):
        log.warning("valid_coords: not numeric lat=%r lng=%r", lat, lng)
        return None
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        log.warning("valid_coords: out of range lat=%s lng=%s", lat, lng)
        return None
    return lat, lng


def haversine_km(lat1, lng1, lat2, lng2):
    r = 6371.0088
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lng2 - lng1)
    a = (
        math.sin(d_phi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2) ** 2
    )
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def build_viewbox(lat, lng, radius_km):
    lat_delta = radius_km / 111.32
    cos_lat = max(math.cos(math.radians(lat)), 0.01)
    lng_delta = radius_km / (111.32 * cos_lat)
    min_lng = max(-180.0, lng - lng_delta)
    max_lng = min(180.0, lng + lng_delta)
    min_lat = max(-90.0, lat - lat_delta)
    max_lat = min(90.0, lat + lat_delta)
    return f"{min_lng:.6f},{max_lat:.6f},{max_lng:.6f},{min_lat:.6f}"


def client_ip():
    forwarded = request.headers.get("X-Forwarded-For", "")
    raw = forwarded.split(",")[0].strip() if forwarded else (request.remote_addr or "")
    try:
        parsed = ipaddress.ip_address(raw)
    except ValueError:
        log.warning("client_ip: unparseable address %r, using server public IP", raw)
        return ""
    if not parsed.is_global:
        log.debug("client_ip: %s is not public, using server public IP", raw)
        return ""
    log.debug("client_ip: resolved %s", raw)
    return raw


def join_unique(parts):
    out = []
    for p in parts:
        if p and p not in out:
            out.append(p)
    return out


def remember(cache, key, value):
    cache[key] = value
    while len(cache) > CACHE_MAX:
        cache.pop(next(iter(cache)))


def pick_float(node, *keys):
    for k in keys:
        v = node.get(k)
        if v in (None, ""):
            continue
        try:
            return float(v)
        except (TypeError, ValueError):
            continue
    return None


def get_redis():
    global _redis
    if _redis is None:
        url = os.getenv("UPSTASH_REDIS_REST_URL")
        token = os.getenv("UPSTASH_REDIS_REST_TOKEN")
        if not url or not token:
            raise ConfigError("Upstash Redis is not configured.")
        _redis = Redis(url=url, token=token)
    return _redis


def hash_otp(identifier, code):
    secret = os.getenv("OTP_SECRET")
    if not secret:
        raise ConfigError("OTP_SECRET is not configured.")
    return hmac.new(
        secret.encode(), f"{identifier}:{code}".encode(), hashlib.sha256
    ).hexdigest()


def send_otp_email(to_email, code):
    api_key = os.getenv("RESEND_API_KEY")
    sender = os.getenv("RESEND_FROM") or "Vistaride <onboarding@resend.dev>"
    if not api_key:
        raise ConfigError("RESEND_API_KEY is not configured.")
    minutes = max(1, OTP_TTL_SECONDS // 60)
    html = (
        '<div style="font-family:Arial,sans-serif;max-width:420px;margin:0 auto;padding:24px">'
        '<h2 style="margin:0 0 16px">Your Vistaride verification code</h2>'
        f'<p style="font-size:32px;letter-spacing:8px;font-weight:700;margin:16px 0">{code}</p>'
        f'<p style="color:#555">This code expires in {minutes} minutes. '
        "If you did not request it, you can ignore this email.</p>"
        "</div>"
    )
    res = requests.post(
        "https://api.resend.com/emails",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json={
            "from": sender,
            "to": [to_email],
            "subject": f"{code} is your Vistaride verification code",
            "html": html,
        },
        timeout=OTP_EMAIL_TIMEOUT,
    )
    log.debug("resend: status=%s body=%s", res.status_code, res.text[:300])
    res.raise_for_status()

def db_connect():
    url = os.getenv("DATABASE_URL")
    if not url:
        raise ConfigError("DATABASE_URL is not configured.")
    return psycopg2.connect(url, connect_timeout=10)


def ensure_schema(conn):
    global _schema_ready
    if _schema_ready:
        return
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS app_users (
                id BIGSERIAL PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                username TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                neon_auth_id TEXT,
                email_verified BOOLEAN NOT NULL DEFAULT TRUE,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
    conn.commit()
    _schema_ready = True


def neon_auth_sign_up(email, password, username):
    if not NEON_AUTH_URL:
        return None
    res = requests.post(
        f"{NEON_AUTH_URL}/sign-up/email",
        headers={
            "Content-Type": "application/json",
            "Origin": ALLOWED_ORIGINS[0] if ALLOWED_ORIGINS else "http://localhost:5173",
        },
        json={"email": email, "password": password, "name": username},
        timeout=OTP_EMAIL_TIMEOUT,
    )
    log.debug("neon-auth: status=%s body=%s", res.status_code, res.text[:300])
    try:
        body = res.json() or {}
    except ValueError:
        body = {}
    if res.status_code in (400, 409, 422):
        reason = str(body.get("message") or body.get("error") or "").strip()
        code = str(body.get("code") or "").upper()
        if "EXIST" in code or "already" in reason.lower():
            raise ValueError("An account with this email already exists.")
        raise ValueError(reason or "Your password or details were rejected. Try a different password.")
    res.raise_for_status()
    user = body.get("user") or {}
    return str(user.get("id") or "") or None
def email_exists(email):
    conn = db_connect()
    try:
        ensure_schema(conn)
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM app_users WHERE email = %s", (email,))
            return cur.fetchone() is not None
    finally:
        conn.close()
def nominatim_get(url, params, label):
    global _last_nominatim_ts
    headers = {
        "User-Agent": NOMINATIM_USER_AGENT,
        "Accept": "application/json",
        "Accept-Language": "en",
    }
    query_params = {**params, "format": "jsonv2", "addressdetails": 1}
    if NOMINATIM_EMAIL:
        query_params["email"] = NOMINATIM_EMAIL

    if "nominatim.openstreetmap.org" in url:
        with _rate_lock:
            now = time.monotonic()
            wait_for = 1.05 - (now - _last_nominatim_ts)
            if wait_for > 0:
                time.sleep(wait_for)
            _last_nominatim_ts = time.monotonic()

    res = requests.get(url, params=query_params, headers=headers, timeout=TIMEOUT)
    log.debug("nominatim %s: status=%s body=%s", label, res.status_code, res.text[:400])
    if res.status_code == 204 or not res.content:
        return None
    if not res.ok:
        raise ValueError(f"nominatim {label} {res.status_code}: {res.text[:200]}")
    return res.json()


def parse_nominatim_address(item):
    addr = item.get("address") or {}
    city = str(
        addr.get("city")
        or addr.get("town")
        or addr.get("municipality")
        or addr.get("county")
        or addr.get("state_district")
        or addr.get("village")
        or ""
    ).strip()
    state = str(addr.get("state") or "").strip()
    country = str(addr.get("country") or "India").strip()
    country_code = str(addr.get("country_code") or "in").strip().upper()
    street = " ".join(
        str(p).strip()
        for p in [
            addr.get("house_number"),
            addr.get("road") or addr.get("pedestrian") or addr.get("footway"),
        ]
        if p and str(p).strip()
    ).strip()
    area = str(
        addr.get("neighbourhood")
        or addr.get("suburb")
        or addr.get("quarter")
        or addr.get("residential")
        or ""
    ).strip()

    namedetails = item.get("namedetails") or {}
    name = str(
        item.get("name")
        or namedetails.get("name")
        or addr.get("amenity")
        or addr.get("building")
        or addr.get("shop")
        or addr.get("tourism")
        or addr.get("road")
        or city
        or (str(item.get("display_name") or "").split(",")[0])
        or ""
    ).strip()

    formatted = str(item.get("display_name") or "").strip()
    short_parts = join_unique([name if name != street else "", street, area, city])
    short_address = ", ".join(short_parts) or name or formatted

    return {
        "name": name,
        "formatted": formatted,
        "short_address": short_address,
        "area": area,
        "city": city,
        "state": state,
        "country": country,
        "country_code": country_code,
    }


def build_nominatim_place_id(item):
    place_id = item.get("place_id")
    if place_id is not None:
        return str(place_id)
    osm_type = str(item.get("osm_type") or "N")[0].upper()
    osm_id = item.get("osm_id") or ""
    return f"{osm_type}{osm_id}"


def nominatim_search(q, coords, radius_km=SEARCH_RADIUS_KM, strict_nearby=True):
    if strict_nearby and not coords:
        return []

    fetch_limit = min(NOMINATIM_LIMIT * 2, 20) if (coords and strict_nearby) else NOMINATIM_LIMIT
    params = {
        "q": q[:MAX_QUERY_CHARS],
        "limit": fetch_limit,
        "dedupe": 1,
    }
    if NOMINATIM_COUNTRYCODES:
        params["countrycodes"] = NOMINATIM_COUNTRYCODES
    if coords:
        lat, lng = coords
        params["viewbox"] = build_viewbox(lat, lng, radius_km)
        params["bounded"] = "1" if strict_nearby else "0"

    data = nominatim_get(NOMINATIM_SEARCH_URL, params, "search")
    if not isinstance(data, list):
        return []

    candidates = []
    seen_ids = set()
    for item in data:
        if not isinstance(item, dict):
            continue
        place_id = build_nominatim_place_id(item)
        if not place_id or place_id in seen_ids:
            continue
        seen_ids.add(place_id)

        lat = pick_float(item, "lat", "latitude")
        lng = pick_float(item, "lon", "lng", "longitude")
        distance_km = None

        if coords and strict_nearby:
            if lat is None or lng is None:
                continue
            distance_km = haversine_km(coords[0], coords[1], lat, lng)
            if distance_km > radius_km:
                continue

        parsed = parse_nominatim_address(item)
        secondary_parts = join_unique([parsed["area"], parsed["city"], parsed["state"]])
        secondary = ", ".join(secondary_parts) or parsed["formatted"]

        place = {
            "lat": lat,
            "lng": lng,
            "place_id": place_id,
            "address": parsed["formatted"] or parsed["short_address"],
            "short_address": parsed["short_address"],
            "city": parsed["city"],
            "state": parsed["state"],
            "country": parsed["country"],
            "country_code": parsed["country_code"],
        }
        suggestion = {
            "place_id": place_id,
            "short_address": place["short_address"],
            "secondary": secondary,
            "address": place["address"],
        }
        if distance_km is not None:
            suggestion["distance_km"] = round(distance_km, 2)

        candidates.append((distance_km if distance_km is not None else 0.0, place, suggestion))

    if coords and strict_nearby:
        candidates.sort(key=lambda entry: entry[0])

    out = []
    for _, place, suggestion in candidates[:NOMINATIM_LIMIT]:
        remember(PLACE_CACHE, place["place_id"], place)
        out.append(suggestion)
    return out


def nominatim_place_details(place_id):
    place = PLACE_CACHE.get(place_id)
    if place is None:
        raise PlaceExpired(place_id)
    if place.get("lat") is None or place.get("lng") is None:
        results = nominatim_search(place["address"], None, strict_nearby=False)
        if results and PLACE_CACHE.get(place_id):
            place = PLACE_CACHE[place_id]
        elif results:
            matched = PLACE_CACHE.get(results[0]["place_id"])
            if matched and matched.get("lat") is not None and matched.get("lng") is not None:
                place = {**place, "lat": matched["lat"], "lng": matched["lng"]}
                remember(PLACE_CACHE, place_id, place)
    if place.get("lat") is None or place.get("lng") is None:
        raise ValueError(f"nominatim returned no coordinates for {place['address']!r}")
    return place


def nominatim_reverse(lat, lng):
    data = nominatim_get(
        NOMINATIM_REVERSE_URL,
        {"lat": lat, "lon": lng, "zoom": 18},
        "reverse",
    )
    if not isinstance(data, dict) or data.get("error"):
        raise ValueError("nominatim reverse returned no results")
    parsed = parse_nominatim_address(data)
    return {
        "address": parsed["formatted"],
        "short_address": parsed["short_address"],
        "city": parsed["city"],
        "state": parsed["state"],
        "country": parsed["country"],
        "country_code": parsed["country_code"],
    }


def lookup_ip_api(ip):
    url = IP_API_URL.format(ip=ip)
    log.debug("ip-api: GET %s", url)
    res = requests.get(url, timeout=TIMEOUT)
    log.debug("ip-api: status=%s body=%s", res.status_code, res.text[:300])
    res.raise_for_status()
    d = res.json()
    if d.get("status") != "success":
        raise ValueError(f"ip-api status={d.get('status')} message={d.get('message')}")
    return {
        "lat": d["lat"],
        "lng": d["lon"],
        "city": d.get("city", ""),
        "state": d.get("regionName", ""),
        "country": d.get("country", ""),
        "country_code": d.get("countryCode", ""),
    }


def lookup_ipwho(ip):
    url = IPWHO_URL.format(ip=ip)
    log.debug("ipwho.is: GET %s", url)
    res = requests.get(url, timeout=TIMEOUT)
    log.debug("ipwho.is: status=%s body=%s", res.status_code, res.text[:300])
    res.raise_for_status()
    d = res.json()
    if not d.get("success"):
        raise ValueError(f"ipwho.is failure message={d.get('message')}")
    return {
        "lat": d["latitude"],
        "lng": d["longitude"],
        "city": d.get("city", ""),
        "state": d.get("region", ""),
        "country": d.get("country", ""),
        "country_code": d.get("country_code", ""),
    }


def resolve_ip_location():
    ip = client_ip()
    cache_key = ip or "__server__"
    cached = IP_CACHE.get(cache_key)
    if cached and (time.monotonic() - cached["ts"]) < IP_CACHE_TTL:
        return cached["data"]

    found = None
    for name, fn in (("ip-api", lookup_ip_api), ("ipwho.is", lookup_ipwho)):
        try:
            found = fn(ip)
            log.debug("ip_location: %s succeeded", name)
            break
        except (requests.RequestException, ValueError, KeyError):
            log.exception("ip_location: %s failed", name)

    if found:
        remember(IP_CACHE, cache_key, {"ts": time.monotonic(), "data": found})
    return found


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "provider": "nominatim"})


@app.post("/api/auth/send-otp")
def send_otp():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier") or "").strip().lower()
    log.debug("send_otp: identifier=%r", identifier)

    if not identifier or len(identifier) > 254:
        return error("Enter your email address.")
    if not EMAIL_RE.match(identifier):
        if PHONE_RE.match(identifier):
            return error("Phone sign-in is not available yet. Please use your email.")
        return error("Enter a valid email address.")

    cooldown_key = f"otp:cooldown:{identifier}"
    code_key = f"otp:code:{identifier}"
    attempts_key = f"otp:attempts:{identifier}"

    try:
        if email_exists(identifier):
            return error("An account with this email already exists. Please log in instead.", 409)

        r = get_redis()
        acquired = r.set(cooldown_key, "1", ex=OTP_RESEND_COOLDOWN, nx=True)
        if not acquired:
            wait = r.ttl(cooldown_key)
            wait = wait if isinstance(wait, int) and wait > 0 else OTP_RESEND_COOLDOWN
            return error(f"Please wait {wait}s before requesting another code.", 429)

        if OTP_REAL_MODE:
            code = f"{secrets.randbelow(10 ** 6):06d}"
        else:
            code = SAMPLE_OTP
        r.set(code_key, hash_otp(identifier, code), ex=OTP_TTL_SECONDS)
        r.delete(attempts_key)

        if OTP_REAL_MODE:
            try:
                send_otp_email(identifier, code)
            except Exception:
                r.delete(code_key, cooldown_key)
                raise
        else:
            log.warning("send_otp: OTP_REAL_MODE is off, no email sent. Use sample OTP %s for %s", code, identifier)
    except ConfigError as e:
        log.exception("send_otp: configuration error")
        return error(str(e), 500)
    except psycopg2.OperationalError:
        log.exception("send_otp: database connection failed")
        return error("Could not reach the database right now. Please try again.", 503)
    except requests.RequestException:
        log.exception("send_otp: email provider failed")
        return error("Could not send the code right now. Please try again.", 502)
    except Exception:
        log.exception("send_otp: unexpected failure")
        return error("Something went wrong. Please try again.", 500)

    return jsonify(
        {
            "ok": True,
            "identifier": identifier,
            "expires_in": OTP_TTL_SECONDS,
            "resend_in": OTP_RESEND_COOLDOWN,
        }
    )

@app.post("/api/auth/verify-otp")
def verify_otp():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier") or "").strip().lower()
    code = str(data.get("code") or "").strip()

    if not EMAIL_RE.match(identifier):
        return error("Enter a valid email address.")
    if not re.fullmatch(r"\d{6}", code):
        return error("Enter the 6-digit code.")

    code_key = f"otp:code:{identifier}"
    attempts_key = f"otp:attempts:{identifier}"

    try:
        r = get_redis()
        stored = r.get(code_key)
        if not stored:
            return error("That code has expired. Please request a new one.")

        attempts = r.incr(attempts_key)
        if attempts == 1:
            r.expire(attempts_key, OTP_TTL_SECONDS)
        if attempts > OTP_MAX_ATTEMPTS:
            r.delete(code_key)
            return error("Too many incorrect attempts. Please request a new code.", 429)

        if not hmac.compare_digest(str(stored), hash_otp(identifier, code)):
            return error("Incorrect code. Please try again.")

        r.delete(code_key, attempts_key)
        token = secrets.token_urlsafe(32)
        r.set(f"signup:token:{token}", identifier, ex=SIGNUP_TOKEN_TTL)
    except ConfigError as e:
        log.exception("verify_otp: configuration error")
        return error(str(e), 500)
    except Exception:
        log.exception("verify_otp: unexpected failure")
        return error("Something went wrong. Please try again.", 500)

    return jsonify({"ok": True, "identifier": identifier, "signup_token": token})


@app.post("/api/auth/complete-signup")
def complete_signup():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier") or "").strip().lower()
    token = str(data.get("signup_token") or "").strip()
    username = str(data.get("username") or "").strip().lower()
    password = str(data.get("password") or "")

    if not identifier or not token:
        return error("Your verification has expired. Please start again.", 401)
    if not USERNAME_RE.match(username):
        return error("Username must be 3-20 characters: letters, numbers, dot or underscore.")
    if len(password) < 8:
        return error("Password must be at least 8 characters.")
    if len(password) > 128:
        return error("Password is too long.")

    token_key = f"signup:token:{token}"
    conn = None
    try:
        r = get_redis()
        stored = r.get(token_key)
        if not stored or not hmac.compare_digest(str(stored), identifier):
            return error("Your verification has expired. Please start again.", 401)

        conn = db_connect()
        ensure_schema(conn)
        with conn.cursor() as cur:
            cur.execute(
                "SELECT email, username FROM app_users WHERE email = %s OR username = %s",
                (identifier, username),
            )
            row = cur.fetchone()
        if row:
            if row[0] == identifier:
                return error("An account with this email already exists.", 409)
            return error("That username is already taken.", 409)

        neon_id = neon_auth_sign_up(identifier, password, username)

        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO app_users (email, username, password_hash, neon_auth_id)
                VALUES (%s, %s, %s, %s)
                RETURNING id
                """,
                (identifier, username, generate_password_hash(password), neon_id),
            )
            user_id = cur.fetchone()[0]
        conn.commit()
        r.delete(token_key)
    except ConfigError as e:
        log.exception("complete_signup: configuration error")
        return error(str(e), 500)
    except psycopg2.errors.UniqueViolation:
        if conn:
            conn.rollback()
        return error("That username or email is already in use.", 409)
    except ValueError as e:
        return error(str(e), 409)
    except requests.RequestException:
        log.exception("complete_signup: neon auth failed")
        return error("Could not create your account right now. Please try again.", 502)
    except Exception:
        if conn:
            conn.rollback()
        log.exception("complete_signup: unexpected failure")
        return error("Something went wrong. Please try again.", 500)
    finally:
        if conn:
            conn.close()

    return jsonify({"ok": True, "user": {"id": user_id, "email": identifier, "username": username}})
@app.post("/api/location/reverse")
def reverse_geocode():
    data = request.get_json(silent=True) or {}
    log.debug("reverse: body=%s", data)
    coords = valid_coords(data.get("lat"), data.get("lng"))
    if not coords:
        return error("Valid 'lat' and 'lng' are required.")
    lat, lng = coords

    key = (round(lat, 5), round(lng, 5))
    place = REVERSE_CACHE.get(key)
    if place is not None:
        log.debug("reverse: cache hit for %s", key)
    else:
        try:
            place = nominatim_reverse(lat, lng)
        except ConfigError as e:
            return error(str(e), 500)
        except (requests.RequestException, ValueError, KeyError, IndexError, TypeError):
            log.exception("reverse: nominatim lookup failed")
            return error("Could not look up the address right now.", 502)
        remember(REVERSE_CACHE, key, place)

    result = {
        "ok": True,
        "source": "gps",
        "lat": lat,
        "lng": lng,
        "accuracy": data.get("accuracy"),
        **place,
    }
    log.debug("reverse: result=%s", result)
    return jsonify(result)


@app.get("/api/location/search")
def search_places():
    q = (request.args.get("q") or "").strip()
    log.debug("search: q=%r", q)
    if len(q) < 3:
        return error("Query is too short.")

    coords = valid_coords(request.args.get("lat"), request.args.get("lng"))
    if not coords:
        found = resolve_ip_location()
        if found:
            coords = valid_coords(found.get("lat"), found.get("lng"))
    if not coords:
        return error("Current location ('lat' and 'lng') is required to search nearby places.", 400)

    raw_radius = request.args.get("radius_km")
    radius_km = SEARCH_RADIUS_KM
    if raw_radius not in (None, ""):
        try:
            radius_km = max(1.0, min(float(raw_radius), 100.0))
        except ValueError:
            return error("Invalid 'radius_km' parameter.")

    key = (q.lower(), round(coords[0], 2), round(coords[1], 2), round(radius_km, 1))

    results = SEARCH_CACHE.get(key)
    if results is not None and all(r["place_id"] in PLACE_CACHE for r in results):
        log.debug("search: cache hit for %s", key)
    else:
        try:
            results = nominatim_search(q, coords, radius_km=radius_km, strict_nearby=True)
        except ConfigError as e:
            return error(str(e), 500)
        except (requests.RequestException, ValueError, KeyError, TypeError):
            log.exception("search: nominatim search failed")
            return error("Could not search right now.", 502)
        remember(SEARCH_CACHE, key, results)

    log.debug("search: returning %d nearby results (radius=%.1fkm)", len(results), radius_km)
    return jsonify({"ok": True, "results": results})


@app.get("/api/location/details")
def place_details():
    place_id = (request.args.get("place_id") or "").strip()
    log.debug("details: place_id=%r", place_id)
    if not place_id or len(place_id) > 64:
        return error("A valid 'place_id' is required.")

    try:
        place = nominatim_place_details(place_id)
    except PlaceExpired:
        return error("That suggestion expired. Please search again.", 404)
    except ConfigError as e:
        return error(str(e), 500)
    except (requests.RequestException, ValueError, KeyError, TypeError):
        log.exception("details: nominatim place lookup failed")
        return error("Could not load that place right now.", 502)

    return jsonify({"ok": True, "source": "search", "accuracy": None, **place})


@app.get("/api/location/ip")
def ip_location():
    found = resolve_ip_location()
    if not found:
        return error("Could not detect your location.", 502)

    city = found["city"]
    result = {
        "ok": True,
        "source": "ip",
        "lat": found["lat"],
        "lng": found["lng"],
        "accuracy": 5000,
        "address": ", ".join(p for p in [city, found["state"], found["country"]] if p),
        "short_address": city,
        "city": city,
        "state": found["state"],
        "country": found["country"],
        "country_code": found["country_code"],
    }
    log.debug("ip_location: result=%s", result)
    return jsonify(result)


if __name__ == "__main__":
    port = int(os.getenv("PORT", 5000))
    log.info("startup: listening on 0.0.0.0:%s", port)
    app.run(host="0.0.0.0", port=port, debug=True)