import hashlib
import hmac
import ipaddress
import json
import logging
import math
import os
import re
import secrets
import threading
from concurrent.futures import ThreadPoolExecutor
from functools import wraps
import time

import psycopg2
from psycopg2.extras import Json
import requests
from dotenv import load_dotenv
from google import genai
from google.genai import types
from flask import Flask, g, jsonify, request
from flask_cors import CORS
from upstash_redis import Redis
from datetime import datetime, timedelta, timezone

from werkzeug.security import check_password_hash, generate_password_hash
try:
    import h3
except ImportError:
    h3 = None
load_dotenv()
# CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_vehicle ON driver_vehicles (driver_id) WHERE is_active;
logging.basicConfig(
    level=logging.DEBUG,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("vistaride")
logging.getLogger("urllib3").setLevel(logging.INFO)

app = Flask(__name__)


DEFAULT_ORIGINS = (
    "http://localhost:3000,"
    "http://127.0.0.1:3000,"
    "http://localhost:5173,"
    "http://127.0.0.1:5173,"
    "https://vista-ridee.vercel.app,"
    "https://vistaridee.biswayanmazumder27.workers.dev"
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
DEFAULT_USER_TYPE = "rider"
ALLOWED_SIGNUP_USER_TYPES = {"rider", "driver"}
NEON_AUTH_URL = (os.getenv("NEON_AUTH_URL") or "").rstrip("/")
_schema_ready = False
_login_schema_ready = False
LOGIN_OTP_THRESHOLD = int(os.getenv("LOGIN_OTP_THRESHOLD") or "40")
LOGIN_FORCE_OTP = (os.getenv("LOGIN_FORCE_OTP") or "no").strip().lower() in ("yes", "true", "1", "on")
LOGIN_FAIL_LIMIT = int(os.getenv("LOGIN_FAIL_LIMIT") or "5")
LOGIN_FAIL_WINDOW = int(os.getenv("LOGIN_FAIL_WINDOW") or "900")
LOGIN_CHALLENGE_TTL = int(os.getenv("LOGIN_CHALLENGE_TTL") or "600")
DEVICE_ID_RE = re.compile(r"^[A-Za-z0-9\-_]{8,64}$")
DISPATCH_BROADCAST_RADIUS_KM = float(os.getenv("DISPATCH_BROADCAST_RADIUS_KM") or "2")
DISPATCH_RADIUS_STEP_KM = float(os.getenv("DISPATCH_RADIUS_STEP_KM") or "1")
DISPATCH_MAX_BROADCAST = int(os.getenv("DISPATCH_MAX_BROADCAST") or "10")
QUEUED_DISPATCH_MAX_REM_KM = float(os.getenv("QUEUED_DISPATCH_MAX_REM_KM") or "4.0")
_rate_lock = threading.Lock()
_pool = ThreadPoolExecutor(max_workers=8)
_push_pool = ThreadPoolExecutor(max_workers=2)
_last_nominatim_ts = 0.0
_redis = None


class ConfigError(Exception):
    pass


class PlaceExpired(Exception):
    pass
"""Driver dashboard tables. Safe to run on every restart.

Needs app_users, ride_types and driver_documents to exist first.
Money is in INR, distance in km, week/day grouping in IST.
Note: CREATE TABLE IF NOT EXISTS does not change an existing table. Use ALTER TABLE for later changes.
"""
SCHEMA_SQL = """
ALTER TABLE driver_background_checks ADD COLUMN IF NOT EXISTS aadhaar_last4 TEXT;

ALTER TABLE driver_documents ADD COLUMN IF NOT EXISTS expires_on DATE;
ALTER TABLE driver_documents ADD COLUMN IF NOT EXISTS vehicle_id BIGINT
    REFERENCES driver_vehicles(id) ON DELETE SET NULL;

-- Online toggle and "Time Online"
CREATE TABLE IF NOT EXISTS driver_state (
    driver_id BIGINT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('offline','online','on_trip')),
    lat DOUBLE PRECISION,
    lng DOUBLE PRECISION,
    last_seen TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS driver_online_sessions (
    id BIGSERIAL PRIMARY KEY,
    driver_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ CHECK (ended_at >= started_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_open_session ON driver_online_sessions (driver_id) WHERE ended_at IS NULL;

ALTER TABLE driver_state ADD COLUMN IF NOT EXISTS heading DOUBLE PRECISION;
ALTER TABLE driver_state ADD COLUMN IF NOT EXISTS speed_mps DOUBLE PRECISION;

-- Trips, incoming requests, ratings
CREATE TABLE IF NOT EXISTS trips (
    id BIGSERIAL PRIMARY KEY,
    trip_code TEXT NOT NULL UNIQUE,
    rider_id BIGINT NOT NULL REFERENCES app_users(id),
    driver_id BIGINT REFERENCES app_users(id),
    vehicle_id BIGINT REFERENCES driver_vehicles(id) ON DELETE SET NULL,
    ride_type TEXT NOT NULL REFERENCES ride_types(slug),
    quote_id TEXT,
    status TEXT NOT NULL DEFAULT 'requested'
        CHECK (status IN ('requested','accepted','arrived','in_progress','completed','cancelled')),
    pickup_address TEXT NOT NULL,
    pickup_lat DOUBLE PRECISION NOT NULL,
    pickup_lng DOUBLE PRECISION NOT NULL,
    drop_address TEXT NOT NULL,
    drop_lat DOUBLE PRECISION NOT NULL,
    drop_lng DOUBLE PRECISION NOT NULL,
    distance_km NUMERIC(8,2),
    duration_min NUMERIC(8,1),
    rider_note TEXT,
    surge_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1,
    rider_total NUMERIC(10,2),
    base_fare NUMERIC(10,2) NOT NULL DEFAULT 0,
    distance_time_fare NUMERIC(10,2) NOT NULL DEFAULT 0,
    surge_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
    toll NUMERIC(10,2) NOT NULL DEFAULT 0,
    service_fee NUMERIC(10,2) NOT NULL DEFAULT 0,
    tip NUMERIC(10,2) NOT NULL DEFAULT 0,
    driver_payout NUMERIC(10,2) GENERATED ALWAYS AS
        (base_fare + distance_time_fare + surge_amount + toll + tip - service_fee) STORED,
    cancelled_by TEXT CHECK (cancelled_by IN ('rider','driver','system')),
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    accepted_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_trips_driver ON trips (driver_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_trips_rider ON trips (rider_id, requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_trip_rider ON trips (rider_id)
    WHERE status IN ('requested','accepted','arrived','in_progress');

CREATE TABLE IF NOT EXISTS trip_offers (
    id BIGSERIAL PRIMARY KEY,
    trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    driver_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','accepted','rejected','expired')),
    pickup_distance_km NUMERIC(6,2),
    pickup_eta_min INTEGER,
    estimated_payout NUMERIC(10,2),
    offered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    responded_at TIMESTAMPTZ,
    UNIQUE (trip_id, driver_id)
);
CREATE INDEX IF NOT EXISTS idx_offers_driver ON trip_offers (driver_id, status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_accepted_offer ON trip_offers (trip_id) WHERE status = 'accepted';
ALTER TABLE trip_offers ADD COLUMN IF NOT EXISTS driver_cancelled_at TIMESTAMPTZ;
ALTER TABLE trip_offers DROP CONSTRAINT IF EXISTS trip_offers_status_check;
ALTER TABLE trip_offers ADD CONSTRAINT trip_offers_status_check
    CHECK (status IN ('pending','accepted','rejected','expired','taken'));

CREATE TABLE IF NOT EXISTS trip_ratings (
    trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    rater_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    ratee_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (trip_id, rater_id)
);
CREATE INDEX IF NOT EXISTS idx_ratings_ratee ON trip_ratings (ratee_id);

-- Banking, payouts, wallet. Never store full account or card numbers.
CREATE TABLE IF NOT EXISTS payout_methods (
    id BIGSERIAL PRIMARY KEY,
    driver_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    method_type TEXT NOT NULL CHECK (method_type IN ('bank','card','upi')),
    provider_name TEXT NOT NULL,
    last4 TEXT CHECK (length(last4) <= 4),
    provider_token TEXT,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_default_payout_method ON payout_methods (driver_id) WHERE is_default AND is_active;
ALTER TABLE payout_methods ADD COLUMN IF NOT EXISTS holder_name TEXT;
ALTER TABLE payout_methods ADD COLUMN IF NOT EXISTS ifsc TEXT;
ALTER TABLE payout_methods ADD COLUMN IF NOT EXISTS account_enc TEXT;

CREATE TABLE IF NOT EXISTS payouts (
    id BIGSERIAL PRIMARY KEY,
    driver_id BIGINT NOT NULL REFERENCES app_users(id),
    method_id BIGINT REFERENCES payout_methods(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('weekly','instant')),
    period_start DATE,
    period_end DATE,
    amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
    fee NUMERIC(10,2) NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','paid','failed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    paid_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_payouts_driver ON payouts (driver_id, created_at DESC);

-- Balance = SUM(amount). Credits are positive, payouts and fees negative.
CREATE TABLE IF NOT EXISTS wallet_ledger (
    id BIGSERIAL PRIMARY KEY,
    driver_id BIGINT NOT NULL REFERENCES app_users(id),
    entry_type TEXT NOT NULL
        CHECK (entry_type IN ('trip','tip','bonus','payout','fee','adjustment')),
    amount NUMERIC(10,2) NOT NULL,
    trip_id BIGINT REFERENCES trips(id),
    payout_id BIGINT REFERENCES payouts(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ledger_driver ON wallet_ledger (driver_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_trip ON wallet_ledger (trip_id, entry_type) WHERE trip_id IS NOT NULL;

-- Weekly quest
CREATE TABLE IF NOT EXISTS incentives (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    city TEXT,
    target_trips INTEGER NOT NULL CHECK (target_trips > 0),
    bonus NUMERIC(10,2) NOT NULL,
    starts_at TIMESTAMPTZ NOT NULL,
    ends_at TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at)
);
CREATE TABLE IF NOT EXISTS incentive_awards (
    incentive_id BIGINT NOT NULL REFERENCES incentives(id),
    driver_id BIGINT NOT NULL REFERENCES app_users(id),
    awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (incentive_id, driver_id)
);

-- Tax
CREATE TABLE IF NOT EXISTS tax_profiles (
    driver_id BIGINT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
    legal_name TEXT NOT NULL,
    classification TEXT NOT NULL DEFAULT 'individual',
    pan_last4 TEXT CHECK (length(pan_last4) <= 4),
    gstin TEXT,
    paperless BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS tax_documents (
    id BIGSERIAL PRIMARY KEY,
    driver_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    tax_year TEXT NOT NULL,
    doc_type TEXT NOT NULL,
    month SMALLINT NOT NULL DEFAULT 0 CHECK (month BETWEEN 0 AND 12),
    file_name TEXT NOT NULL,
    content BYTEA,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (driver_id, tax_year, doc_type, month)
);

-- Inbox, support, settings
CREATE TABLE IF NOT EXISTS notifications (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'info',
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    read_at TIMESTAMPTZ,
    dismissed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS support_tickets (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    trip_id BIGINT REFERENCES trips(id) ON DELETE SET NULL,
    subject TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','resolved')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS user_settings (
    user_id BIGINT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
    preferences JSONB NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Views for the dashboard cards and charts
CREATE OR REPLACE VIEW driver_daily_earnings AS
SELECT driver_id,
       (completed_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
       COUNT(*) AS trips,
       SUM(driver_payout) AS earnings,
       SUM(tip) AS tips,
       SUM(surge_amount) AS surge,
       SUM(distance_km) AS distance_km
FROM trips
WHERE status = 'completed' AND driver_id IS NOT NULL
GROUP BY 1, 2;

CREATE OR REPLACE VIEW driver_stats AS
SELECT u.id AS driver_id,
  (SELECT ROUND(AVG(stars), 2) FROM trip_ratings WHERE ratee_id = u.id) AS rating,
  (SELECT COUNT(*) FROM trip_ratings WHERE ratee_id = u.id) AS rated_trips,
  (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'accepted' OR driver_cancelled_at IS NOT NULL)
          / NULLIF(COUNT(*) FILTER (WHERE status NOT IN ('pending','taken')), 0), 1)
     FROM trip_offers WHERE driver_id = u.id) AS acceptance_pct,
  (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE driver_cancelled_at IS NOT NULL)
          / NULLIF(COUNT(*) FILTER (WHERE status = 'accepted' OR driver_cancelled_at IS NOT NULL), 0), 1)
     FROM trip_offers WHERE driver_id = u.id) AS cancellation_pct,
  (SELECT COALESCE(SUM(amount), 0) FROM wallet_ledger WHERE driver_id = u.id) AS balance
FROM app_users u
WHERE u.user_type = 'driver';
"""


def init_driver_schema(conn):
    try:
        with conn.cursor() as cur:
            # stops two processes (e.g. the debug reloader) creating tables at once
            cur.execute("SELECT pg_advisory_xact_lock(727401)")
            print('Table created');
            cur.execute(SCHEMA_SQL)
        conn.commit()
    except Exception:
        conn.rollback()
        raise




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
    sender = os.getenv("RESEND_FROM") or "Support <help@vantedgee.me>"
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

def tables_exist(conn, *names):        # ADD THIS WHOLE FUNCTION
    with conn.cursor() as cur:
        cur.execute(
            "SELECT bool_and(to_regclass(t) IS NOT NULL) FROM unnest(%s::text[]) AS t",
            (list(names),),
        )
        return cur.fetchone()[0]
def ensure_schema(conn):
    global _schema_ready
    if _schema_ready and tables_exist(conn, "app_users"):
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
                user_type TEXT NOT NULL DEFAULT 'rider',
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

class InvalidCredentials(Exception):
    pass


LOGIN_LOG_COLUMNS = (
    "parent_log_id", "user_id", "identifier", "email", "username", "event", "status",
    "auth_method", "risk_score", "risk_level", "risk_reasons", "otp_required", "otp_sent",
    "otp_verified", "otp_attempts", "failure_reason", "neon_user_id", "session_issued",
    "ip_address", "forwarded_for", "ip_is_public", "country", "country_code", "region",
    "city", "latitude", "longitude", "device_id", "device_key", "device_known",
    "new_device", "new_location", "user_agent", "browser", "os", "device_type",
    "accept_language", "origin", "referer", "request_method", "request_path",
    "request_id", "response_status", "duration_ms",
)


def ensure_login_schema(conn):
    global _login_schema_ready
    if _login_schema_ready and tables_exist(conn, "app_users", "user_devices", "login_logs"):
        return
    ensure_schema(conn)
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS user_devices (
                id BIGSERIAL PRIMARY KEY,
                user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
                device_key TEXT NOT NULL,
                device_id TEXT,
                user_agent TEXT,
                browser TEXT,
                os TEXT,
                device_type TEXT,
                first_ip TEXT,
                last_ip TEXT,
                last_country TEXT,
                last_city TEXT,
                login_count INTEGER NOT NULL DEFAULT 1,
                first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (user_id, device_key)
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS login_logs (
                id BIGSERIAL PRIMARY KEY,
                parent_log_id BIGINT,
                user_id BIGINT,
                identifier TEXT,
                email TEXT,
                username TEXT,
                event TEXT NOT NULL,
                status TEXT NOT NULL,
                auth_method TEXT,
                risk_score INTEGER,
                risk_level TEXT,
                risk_reasons JSONB,
                otp_required BOOLEAN,
                otp_sent BOOLEAN,
                otp_verified BOOLEAN,
                otp_attempts INTEGER,
                failure_reason TEXT,
                neon_user_id TEXT,
                session_issued BOOLEAN,
                ip_address TEXT,
                forwarded_for TEXT,
                ip_is_public BOOLEAN,
                country TEXT,
                country_code TEXT,
                region TEXT,
                city TEXT,
                latitude DOUBLE PRECISION,
                longitude DOUBLE PRECISION,
                device_id TEXT,
                device_key TEXT,
                device_known BOOLEAN,
                new_device BOOLEAN,
                new_location BOOLEAN,
                user_agent TEXT,
                browser TEXT,
                os TEXT,
                device_type TEXT,
                accept_language TEXT,
                origin TEXT,
                referer TEXT,
                request_method TEXT,
                request_path TEXT,
                request_id TEXT,
                response_status INTEGER,
                duration_ms INTEGER,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute("CREATE INDEX IF NOT EXISTS idx_login_logs_user ON login_logs (user_id, created_at DESC)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_login_logs_status ON login_logs (user_id, status, created_at DESC)")
    conn.commit()
    _login_schema_ready = True


def parse_user_agent(ua):
    s = ua or ""
    if "Edg/" in s or "Edge/" in s:
        browser = "Edge"
    elif "OPR/" in s or "Opera" in s:
        browser = "Opera"
    elif "Firefox/" in s or "FxiOS" in s:
        browser = "Firefox"
    elif "Chrome/" in s or "CriOS" in s:
        browser = "Chrome"
    elif "Safari/" in s:
        browser = "Safari"
    else:
        browser = "Unknown"
    if "Windows" in s:
        os_name = "Windows"
    elif "Android" in s:
        os_name = "Android"
    elif "iPhone" in s or "iPad" in s or "iPod" in s:
        os_name = "iOS"
    elif "Mac OS X" in s or "Macintosh" in s:
        os_name = "macOS"
    elif "Linux" in s:
        os_name = "Linux"
    else:
        os_name = "Unknown"
    if "iPad" in s or "Tablet" in s or ("Android" in s and "Mobi" not in s):
        device_type = "tablet"
    elif "Mobi" in s or "iPhone" in s or "Android" in s:
        device_type = "mobile"
    else:
        device_type = "desktop"
    return browser, os_name, device_type


def clean_device_id(value):
    value = str(value or "").strip()
    return value if DEVICE_ID_RE.match(value) else ""


def mask_email(email):
    name, _, domain = email.partition("@")
    return f"{name[:1]}***@{domain}"


def build_login_context(device_id):
    forwarded = request.headers.get("X-Forwarded-For", "")
    raw_ip = forwarded.split(",")[0].strip() if forwarded else (request.remote_addr or "")
    try:
        is_public = ipaddress.ip_address(raw_ip).is_global
    except ValueError:
        is_public = False
    ua = (request.headers.get("User-Agent") or "")[:512]
    lang = (request.headers.get("Accept-Language") or "")[:128]
    browser, os_name, device_type = parse_user_agent(ua)
    seed = device_id or f"{ua}|{lang}"
    geo = resolve_ip_location() or {}
    return {
        "ip_address": raw_ip,
        "forwarded_for": forwarded[:512],
        "ip_is_public": is_public,
        "country": geo.get("country", ""),
        "country_code": geo.get("country_code", ""),
        "region": geo.get("state", ""),
        "city": geo.get("city", ""),
        "latitude": geo.get("lat"),
        "longitude": geo.get("lng"),
        "device_id": device_id,
        "device_key": hashlib.sha256(seed.encode()).hexdigest(),
        "user_agent": ua,
        "browser": browser,
        "os": os_name,
        "device_type": device_type,
        "accept_language": lang,
        "origin": (request.headers.get("Origin") or "")[:255],
        "referer": (request.headers.get("Referer") or "")[:512],
        "request_method": request.method,
        "request_path": request.path,
        "request_id": secrets.token_hex(8),
    }


def write_login_log(conn, ctx, **fields):
    row = {**ctx, **fields}
    row.setdefault("duration_ms", int((time.time() - getattr(g, "started", time.time())) * 1000))
    if row.get("risk_reasons") is not None:
        row["risk_reasons"] = Json(row["risk_reasons"])
    cols = [c for c in LOGIN_LOG_COLUMNS if c in row]
    try:
        with conn.cursor() as cur:
            cur.execute(
                f"INSERT INTO login_logs ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))}) RETURNING id",
                [row[c] for c in cols],
            )
            log_id = cur.fetchone()[0]
        conn.commit()
        return log_id
    except Exception:
        conn.rollback()
        log.exception("login_log: failed to write")
        return None


def find_login_user(conn, identifier):
    with conn.cursor() as cur:
        cur.execute(
                "SELECT id, email, username, password_hash, user_type FROM app_users WHERE email = %s OR username = %s LIMIT 1",
            (identifier, identifier),
        )
        row = cur.fetchone()
    if not row:
        return None
    return {"id": row[0], "email": row[1], "username": row[2], "password_hash": row[3], "user_type": row[4]}


def assess_login_risk(conn, user_id, ctx):
    score = 0
    reasons = []
    now = datetime.now(timezone.utc)
    geo_known = bool(ctx["country_code"])
    with conn.cursor() as cur:
        cur.execute(
            "SELECT 1 FROM user_devices WHERE user_id = %s AND device_key = %s",
            (user_id, ctx["device_key"]),
        )
        device_known = cur.fetchone() is not None
        cur.execute(
            """
            SELECT COUNT(*),
                   COUNT(*) FILTER (WHERE ip_address = %s),
                   COUNT(*) FILTER (WHERE country_code = %s),
                   COUNT(*) FILTER (WHERE country_code = %s AND city = %s),
                   MAX(created_at)
            FROM login_logs WHERE user_id = %s AND status = 'success'
            """,
            (ctx["ip_address"], ctx["country_code"], ctx["country_code"], ctx["city"], user_id),
        )
        total, same_ip, same_country, same_city, last_at = cur.fetchone()
        cur.execute(
            """
            SELECT latitude, longitude, created_at FROM login_logs
            WHERE user_id = %s AND status = 'success' AND latitude IS NOT NULL
            ORDER BY created_at DESC LIMIT 1
            """,
            (user_id,),
        )
        last_geo = cur.fetchone()
        cur.execute(
            """
            SELECT COUNT(*) FROM login_logs
            WHERE user_id = %s AND status = 'failed' AND created_at > NOW() - INTERVAL '1 hour'
            """,
            (user_id,),
        )
        recent_failures = cur.fetchone()[0]

    new_location = False
    if total == 0:
        score += 100
        reasons.append("first_login")
    if not device_known:
        score += 40
        reasons.append("new_device")
    if geo_known:
        if total > 0 and same_country == 0:
            score += 40
            reasons.append("new_country")
            new_location = True
        elif total > 0 and same_city == 0:
            score += 15
            reasons.append("new_city")
            new_location = True
        if total > 0 and same_ip == 0:
            score += 10
            reasons.append("new_ip")
    else:
        score += 10
        reasons.append("location_unknown")
    if last_geo and ctx["latitude"] is not None and ctx["longitude"] is not None:
        km = haversine_km(last_geo[0], last_geo[1], ctx["latitude"], ctx["longitude"])
        hours = max((now - last_geo[2]).total_seconds() / 3600, 0.01)
        if km > 300 and km / hours > 900:
            score += 60
            reasons.append("impossible_travel")
            new_location = True
    if recent_failures >= 3:
        score += 30
        reasons.append("repeated_failures")
    if last_at and (now - last_at).days > 30:
        score += 20
        reasons.append("dormant_account")
    if LOGIN_FORCE_OTP:
        score = max(score, LOGIN_OTP_THRESHOLD)
        reasons.append("policy_forced")

    if score >= 70:
        level = "high"
    elif score >= LOGIN_OTP_THRESHOLD:
        level = "medium"
    else:
        level = "low"
    return {
        "score": score,
        "level": level,
        "reasons": reasons,
        "otp_required": score >= LOGIN_OTP_THRESHOLD,
        "device_known": device_known,
        "new_device": not device_known,
        "new_location": new_location,
    }


def record_device(conn, user_id, ctx):
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO user_devices
                    (user_id, device_key, device_id, user_agent, browser, os, device_type,
                     first_ip, last_ip, last_country, last_city)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (user_id, device_key) DO UPDATE SET
                    last_seen = NOW(),
                    login_count = user_devices.login_count + 1,
                    last_ip = EXCLUDED.last_ip,
                    last_country = EXCLUDED.last_country,
                    last_city = EXCLUDED.last_city
                """,
                (
                    user_id, ctx["device_key"], ctx["device_id"], ctx["user_agent"],
                    ctx["browser"], ctx["os"], ctx["device_type"], ctx["ip_address"],
                    ctx["ip_address"], ctx["country"], ctx["city"],
                ),
            )
        conn.commit()
    except Exception:
        conn.rollback()
        log.exception("record_device: failed")


def neon_auth_sign_in(email, password):
    if not NEON_AUTH_URL:
        return {"token": None, "user_id": None}
    res = requests.post(
        f"{NEON_AUTH_URL}/sign-in/email",
        headers={
            "Content-Type": "application/json",
            "Origin": ALLOWED_ORIGINS[0] if ALLOWED_ORIGINS else "http://localhost:5173",
        },
        json={"email": email, "password": password},
        timeout=OTP_EMAIL_TIMEOUT,
    )
    log.debug("neon-auth sign-in: status=%s body=%s", res.status_code, res.text[:300])
    if res.status_code in (400, 401, 403, 404, 422):
        raise InvalidCredentials("Incorrect email or password.")
    res.raise_for_status()
    try:
        body = res.json() or {}
    except ValueError:
        body = {}
    user = body.get("user") or {}
    token = res.headers.get("set-auth-token") or body.get("token")
    return {"token": token, "user_id": str(user.get("id") or "") or None}


def issue_login_otp(r, email):
    code_key = f"login:otp:code:{email}"
    attempts_key = f"login:otp:attempts:{email}"
    code = f"{secrets.randbelow(10 ** 6):06d}" if OTP_REAL_MODE else SAMPLE_OTP
    r.set(code_key, hash_otp(f"login:{email}", code), ex=OTP_TTL_SECONDS)
    r.delete(attempts_key)
    if OTP_REAL_MODE:
        try:
            send_otp_email(email, code)
        except Exception:
            r.delete(code_key)
            raise
    else:
        log.warning("login otp: OTP_REAL_MODE is off, no email sent. Use sample OTP %s for %s", code, email)


def load_challenge(r, token, email, ctx):
    if not token:
        return None
    raw = r.get(f"login:challenge:{token}")
    if not raw:
        return None
    challenge = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    if challenge.get("email") != email or challenge.get("device_key") != ctx["device_key"]:
        return None
    return challenge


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

SESSION_TTL = int(os.getenv("SESSION_TTL") or "604800")


def session_key(token):
    return f"session:{hashlib.sha256(token.encode()).hexdigest()}"


def create_session(r, user, neon):
    token = secrets.token_urlsafe(32)
    r.set(
        session_key(token),
        json.dumps(
            {
                "user_id": user["id"],
                "email": user["email"],
                "user_type": user.get("user_type", "rider"),
                "username": user["username"],
                "neon_token": neon.get("token"),
            }
        ),
        ex=SESSION_TTL,
    )
    return token

def body_dict():
    data = request.get_json(silent=True)
    if isinstance(data, str):
        try:
            data = json.loads(data)
        except ValueError:
            data = None
    return data if isinstance(data, dict) else {}


def driver_only(fn):
    """
    1. Requires a valid Bearer session token (via session_required).
    2. Requires user_type == 'driver'.
    3. Opens a DB connection and calls fn(conn, uid, *args, **kwargs).
    """
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if g.session_user.get("user_type") != "driver":
            return error("Only driver accounts can use this.", 403)

        conn = None
        try:
            uid = int(g.session_user["user_id"])
            conn = db_connect()
            return fn(conn, uid, *args, **kwargs)
        except ConfigError as e:
            log.exception("driver_only: configuration error")
            if conn:
                conn.rollback()
            return error(str(e), 500)
        except psycopg2.OperationalError:
            log.exception("driver_only: database connection failed")
            return error("Could not reach the database right now. Please try again.", 503)
        except Exception:
            log.exception("driver_only: unexpected failure")
            if conn:
                conn.rollback()
            return error("Something went wrong. Please try again.", 500)
        finally:
            if conn:
                conn.close()

    # session_required runs first: missing/expired token -> 401 before the driver check
    return session_required(wrapper)
def session_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        auth = request.headers.get("Authorization", "")
        token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        if not token:
            return error("Please login.", 401)
        try:
            raw = get_redis().get(session_key(token))
        except ConfigError as e:
            return error(str(e), 500)
        except Exception:
            log.exception("session_required: redis failed")
            return error("Could not verify your session right now.", 502)
        if not raw:
            return error("Session expired. Please log in again.", 401)
        try:
            data = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
        except ValueError:
            return error("Session expired. Please log in again.", 401)
        g.session_user = data
        g.session_token = token
        return fn(*args, **kwargs)

    return wrapper


IST = timezone(timedelta(hours=5, minutes=30))
PRICING_QUOTE_TTL = int(os.getenv("PRICING_QUOTE_TTL") or "300")
PRICING_MAX_SURGE = max(1.0, float(os.getenv("PRICING_MAX_SURGE") or "2.0"))
PRICING_DEMAND_BASELINE = max(1.0, float(os.getenv("PRICING_DEMAND_BASELINE") or "6"))
PRICING_RATE_LIMIT = int(os.getenv("PRICING_RATE_LIMIT") or "60")
PRICING_AIRPORT_FEE = float(os.getenv("PRICING_AIRPORT_FEE") or "50")
PRICING_GST_RATE = float(os.getenv("PRICING_GST_RATE") or "0.05")
PRICING_EVENT_DATES = {
    d.strip() for d in (os.getenv("PRICING_EVENT_DATES") or "").split(",") if d.strip()
}
WEATHER_CACHE = {}

PRICING_WEEKDAY_SURGE = (
    [0.15] * 5 + [0.0, 0.0, 0.1] + [0.3] * 3 + [0.0] * 6 + [0.2, 0.4, 0.4, 0.3, 0.15, 0.2, 0.2]
)
PRICING_WEEKEND_SURGE = (
    [0.2] * 4 + [0.0] * 5 + [0.05] * 2 + [0.0] + [0.05] * 3 + [0.0] * 2 + [0.25] * 7
)

PRICING_PRODUCTS = [
    {"id": "go", "base": 40.0, "per_km": 12.0, "per_min": 1.0, "min_fare": 80.0,
     "booking_fee": 5.0, "surge_sensitivity": 1.0, "time_factor": 1.0, "base_eta": 3},
    {"id": "bike", "base": 15.0, "per_km": 5.5, "per_min": 0.6, "min_fare": 30.0,
     "booking_fee": 3.0, "surge_sensitivity": 0.7, "time_factor": 0.85, "base_eta": 2},
    {"id": "auto", "base": 25.0, "per_km": 9.0, "per_min": 0.8, "min_fare": 45.0,
     "booking_fee": 3.0, "surge_sensitivity": 0.8, "time_factor": 1.0, "base_eta": 1},
    {"id": "premier", "base": 55.0, "per_km": 15.0, "per_min": 1.3, "min_fare": 110.0,
     "booking_fee": 7.0, "surge_sensitivity": 1.15, "time_factor": 1.0, "base_eta": 4},
]

PRICING_CITIES = [
    ("Bhubaneswar", 20.2961, 85.8245, 1.0),
    ("Kolkata", 22.5726, 88.3639, 1.0),
    ("Delhi", 28.6139, 77.2090, 1.1),
    ("Mumbai", 19.0760, 72.8777, 1.15),
    ("Bengaluru", 12.9716, 77.5946, 1.1),
    ("Chennai", 13.0827, 80.2707, 1.0),
    ("Hyderabad", 17.3850, 78.4867, 1.05),
    ("Pune", 18.5204, 73.8567, 1.0),
    ("Ahmedabad", 23.0225, 72.5714, 0.95),
]

PRICING_AIRPORTS = [
    ("Biju Patnaik International", 20.2444, 85.8178),
    ("Netaji Subhas Chandra Bose International", 22.6547, 88.4467),
    ("Indira Gandhi International", 28.5562, 77.1000),
    ("Chhatrapati Shivaji Maharaj International", 19.0896, 72.8656),
    ("Kempegowda International", 13.1986, 77.7066),
    ("Chennai International", 12.9941, 80.1709),
    ("Rajiv Gandhi International", 17.2403, 78.4294),
    ("Pune International", 18.5793, 73.9089),
    ("Sardar Vallabhbhai Patel International", 23.0772, 72.6347),
]

RIDE_IMG_BASE = "https://d1a3f4spazzrp4.cloudfront.net/car-types/haloProductImages/Regular/"
SEC_TOP = "Rides we think you'll like"
SEC_ECO = "Economy"

RIDE_PRODUCT_COLUMNS = (
    "slug", "name", "description", "seats", "section", "image_url", "tag", "is_parcel",
    "sort_order", "base", "per_km", "per_min", "min_fare", "booking_fee",
    "surge_sensitivity", "time_factor", "base_eta",
)

RIDE_PRODUCT_SEED = [
    ("bike", "Bike", "Affordable 2 wheeler rides", 1, SEC_TOP,
     RIDE_IMG_BASE + "MotorcycleOrangeYellowplate-079-0.png", None, False,
     10, 15.0, 5.5, 0.6, 30.0, 3.0, 0.7, 0.85, 2),
    ("auto", "Auto", "Quick auto rides", 3, SEC_TOP,
     RIDE_IMG_BASE + "TuktukGreenYellow-003-0.png", "Faster", False,
     20, 25.0, 9.0, 0.8, 45.0, 3.0, 0.8, 1.0, 1),
    ("parcel_bike", "Parcel Bike", "Send packages to loved ones", 0, SEC_TOP,
     RIDE_IMG_BASE + "MotorcycleCourier-037-0.png", None, True,
     30, 18.0, 6.0, 0.6, 35.0, 3.0, 0.7, 0.85, 3),
    ("parcel_scooter", "Parcel Scooter", "Send packages to loved ones", 0, SEC_TOP,
     RIDE_IMG_BASE + "VespaCourier-298-0.png", None, True,
     40, 18.0, 5.8, 0.6, 35.0, 3.0, 0.7, 0.9, 3),
    ("go", "Vistaride Go", "Affordable compact AC rides", 4, SEC_ECO,
     RIDE_IMG_BASE + "HatchbackMini-Snowflake-520.png", None, False,
     50, 40.0, 12.0, 1.0, 80.0, 5.0, 1.0, 1.0, 3),
    ("premier", "Premier", "Comfortable sedans, top-quality drivers", 4, SEC_ECO,
     RIDE_IMG_BASE + "SedanComfort-Sparkles-523.png", None, False,
     60, 55.0, 15.0, 1.3, 110.0, 7.0, 1.15, 1.0, 4),
    ("non_ac_saver", "Non AC Saver", "Not in a rush? Save with a longer wait", 4, SEC_ECO,
     RIDE_IMG_BASE + "HatchbackMini-433-0.png", None, False,
     70, 35.0, 10.5, 0.9, 70.0, 4.0, 0.9, 1.0, 5),
    ("parcel_mini_3w", "Parcel Mini 3W", "Send packages up to 50 kg", 0, SEC_ECO,
     RIDE_IMG_BASE + "TuktukCourier-038-0.png", None, True,
     80, 30.0, 8.0, 0.7, 60.0, 4.0, 0.8, 1.0, 2),
    ("xl", "Vistaride XL", "Affordable rides for groups up to 6", 6, SEC_ECO,
     RIDE_IMG_BASE + "MinivanLuggage-169-0.png", None, False,
     90, 70.0, 19.0, 1.6, 140.0, 8.0, 1.2, 1.0, 5),
    ("go_priority", "Go Priority", "Priority pickup", 4, SEC_ECO,
     RIDE_IMG_BASE + "HatchbackMini-Lightning-435-0.png", None, False,
     100, 48.0, 13.5, 1.15, 95.0, 6.0, 1.1, 1.0, 2),
]

_ride_schema_ready = False
RIDE_TYPES_CACHE = {"ts": 0.0, "rows": None}
RIDE_TYPES_TTL = 60  # in-process memory, seconds
RIDE_TYPES_REDIS_KEY = "ride_types:v1"
RIDE_TYPES_REDIS_TTL = int(os.getenv("RIDE_TYPES_REDIS_TTL") or "3600")
RIDE_TYPES_HTTP_MAX_AGE = int(os.getenv("RIDE_TYPES_HTTP_MAX_AGE") or "300")


def ensure_ride_schema(conn):
    global _ride_schema_ready
    if _ride_schema_ready:
        return
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS ride_types (
                id BIGSERIAL PRIMARY KEY,
                slug TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                seats INTEGER NOT NULL DEFAULT 0,
                section TEXT NOT NULL DEFAULT 'Economy',
                image_url TEXT NOT NULL DEFAULT '',
                tag TEXT,
                is_parcel BOOLEAN NOT NULL DEFAULT FALSE,
                is_active BOOLEAN NOT NULL DEFAULT TRUE,
                sort_order INTEGER NOT NULL DEFAULT 100,
                base DOUBLE PRECISION NOT NULL,
                per_km DOUBLE PRECISION NOT NULL,
                per_min DOUBLE PRECISION NOT NULL,
                min_fare DOUBLE PRECISION NOT NULL,
                booking_fee DOUBLE PRECISION NOT NULL,
                surge_sensitivity DOUBLE PRECISION NOT NULL DEFAULT 1.0,
                time_factor DOUBLE PRECISION NOT NULL DEFAULT 1.0,
                base_eta INTEGER NOT NULL DEFAULT 3,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cols = ", ".join(RIDE_PRODUCT_COLUMNS)
        marks = ", ".join(["%s"] * len(RIDE_PRODUCT_COLUMNS))
        cur.executemany(
            f"INSERT INTO ride_types ({cols}) VALUES ({marks}) ON CONFLICT (slug) DO NOTHING",
            RIDE_PRODUCT_SEED,
        )
    conn.commit()
    _ride_schema_ready = True


def query_ride_types_from_db():
    conn = db_connect()
    try:
        ensure_ride_schema(conn)
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT {', '.join(RIDE_PRODUCT_COLUMNS)} FROM ride_types "
                "WHERE is_active ORDER BY sort_order, id"
            )
            return [dict(zip(RIDE_PRODUCT_COLUMNS, r)) for r in cur.fetchall()]
    finally:
        conn.close()


def load_ride_types(force=False):
    local = RIDE_TYPES_CACHE
    if not force and local["rows"] is not None and (time.monotonic() - local["ts"]) < RIDE_TYPES_TTL:
        return local["rows"]

    try:
        r = get_redis()
    except ConfigError:
        r = None

    rows = None
    if r is not None and not force:
        try:
            raw = r.get(RIDE_TYPES_REDIS_KEY)
            if raw:
                parsed = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
                if isinstance(parsed, list) and parsed:
                    rows = parsed
        except Exception:
            log.exception("ride_types: redis read failed, falling back to db")

    if rows is None:
        try:
            rows = query_ride_types_from_db()
        except Exception:
            if local["rows"] is not None:
                log.exception("ride_types: db failed, serving stale in-memory copy")
                return local["rows"]
            raise
        if r is not None and rows:
            try:
                r.set(RIDE_TYPES_REDIS_KEY, json.dumps(rows), ex=RIDE_TYPES_REDIS_TTL)
            except Exception:
                log.exception("ride_types: redis write failed")

    local["rows"] = rows
    local["ts"] = time.monotonic()
    return rows


def get_pricing_products():
    try:
        rows = load_ride_types()
    except Exception:
        log.exception("pricing: could not load ride_types, using built-in defaults")
        return PRICING_PRODUCTS
    if not rows:
        return PRICING_PRODUCTS
    return [{**r, "id": r["slug"]} for r in rows]


@app.get("/api/rides/types")
@session_required
def ride_types():
    try:
        rows = load_ride_types()
    except ConfigError as e:
        return error(str(e), 500)
    except psycopg2.OperationalError:
        log.exception("ride_types: database connection failed")
        return error("Could not reach the database right now. Please try again.", 503)
    except Exception:
        log.exception("ride_types: unexpected failure")
        return error("Could not load ride types.", 500)
    resp = jsonify(
        {
            "ok": True,
            "types": [
                {
                    "id": r["slug"],
                    "name": r["name"],
                    "desc": r["description"],
                    "seats": r["seats"],
                    "section": r["section"],
                    "image": r["image_url"],
                    "tag": r["tag"],
                    "is_parcel": r["is_parcel"],
                }
                for r in rows
            ],
        }
    )
    resp.headers["Cache-Control"] = f"private, max-age={RIDE_TYPES_HTTP_MAX_AGE}"
    return resp


@app.post("/api/rides/types/refresh")
def ride_types_refresh():
    token = os.getenv("RIDE_ADMIN_TOKEN") or ""
    supplied = request.headers.get("X-Admin-Token", "")
    if not token or not hmac.compare_digest(supplied.encode(), token.encode()):
        return error("Not allowed.", 403)
    try:
        rows = load_ride_types(force=True)
    except Exception:
        log.exception("ride_types_refresh: failed")
        return error("Could not refresh ride types.", 500)
    return jsonify({"ok": True, "count": len(rows)})
def pricing_city(lat, lng):
    best = None
    for name, clat, clng, mult in PRICING_CITIES:
        dist = haversine_km(lat, lng, clat, clng)
        if dist <= 60 and (best is None or dist < best[0]):
            best = (dist, name, mult)
    if best:
        return best[1], best[2]
    return None, 1.0


def pricing_airport(lat, lng):
    for name, alat, alng in PRICING_AIRPORTS:
        if haversine_km(lat, lng, alat, alng) <= 3.0:
            return name
    return None


def pricing_time_surge(now):
    table = PRICING_WEEKEND_SURGE if now.weekday() >= 5 else PRICING_WEEKDAY_SURGE
    value = table[now.hour]
    if value <= 0:
        return 0.0, None
    if now.hour >= 22 or now.hour < 5:
        return value, "Late night"
    if now.weekday() < 5 and value >= 0.2:
        return value, "Rush hour"
    return value, "Busy time"


def pricing_weather(lat, lng):
    key = (round(lat, 1), round(lng, 1))
    cached = WEATHER_CACHE.get(key)
    if cached and (time.monotonic() - cached["ts"]) < 600:
        return cached["data"]
    data = None
    try:
        res = requests.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": lat,
                "longitude": lng,
                "current": "temperature_2m,precipitation,weather_code",
                "timezone": "auto",
            },
            timeout=1.5,
        )
        res.raise_for_status()
        cur = (res.json() or {}).get("current") or {}
        data = {
            "temperature": cur.get("temperature_2m"),
            "precipitation": cur.get("precipitation") or 0.0,
            "weather_code": cur.get("weather_code"),
        }
    except Exception:
        log.exception("pricing: weather lookup failed")
    remember(WEATHER_CACHE, key, {"ts": time.monotonic(), "data": data})
    return data


def pricing_weather_surge(w):
    if not w:
        return 0.0, None
    precip = float(w.get("precipitation") or 0)
    code = w.get("weather_code")
    temp = w.get("temperature")
    if code in (95, 96, 99) or precip >= 7.5:
        return 0.4, "Thunderstorm or heavy rain"
    if precip >= 2.5 or code in (65, 82):
        return 0.25, "Rain"
    if precip >= 0.2 or code in (51, 53, 55, 61, 63, 80, 81):
        return 0.1, "Light rain"
    if code in (45, 48):
        return 0.08, "Fog"
    if temp is not None and temp >= 41:
        return 0.05, "Extreme heat"
    return 0.0, None


def pricing_demand(r, lat, lng, fingerprint):
    if r is None:
        return 0.0, 0.0
    cell = f"{round(lat / 0.05)}:{round(lng / 0.05)}"
    bucket = int(time.time() // 300)
    cur_key = f"pricing:demand:{cell}:{bucket}"
    prev_key = f"pricing:demand:{cell}:{bucket - 1}"
    try:
        r.sadd(cur_key, fingerprint)
        r.expire(cur_key, 900)
        current = int(r.scard(cur_key) or 0)
        previous = int(r.scard(prev_key) or 0)
    except Exception:
        log.exception("pricing: demand lookup failed")
        return 0.0, 0.0
    active = current + 0.5 * previous
    return active, active / PRICING_DEMAND_BASELINE


def pricing_rate_limited(r, ip):
    if r is None:
        return False
    key = f"pricing:rl:{ip}:{int(time.time() // 60)}"
    try:
        count = r.incr(key)
        if count == 1:
            r.expire(key, 90)
        return count > PRICING_RATE_LIMIT
    except Exception:
        return False

H3_RESOLUTION = 8               # ~0.74 km² per hex (~460m edge) for urban micro-surge
DEMAND_WINDOW_SEC = 300         # 5-min rolling window for rider requests ("eyeballs")
SUPPLY_TTL_SEC = 90             # Driver GPS heartbeat considered "available" for 90s
SURGE_CACHE_TTL_SEC = 60        # Recompute published cell surge every 60s
SURGE_PREV_TTL_SEC = 180        # Memory window for temporal EMA smoothing
SURGE_MAX_STEP = 0.2            # Max surge delta per update tick
SURGE_CURVE_K = 0.65            # Concavity of market-clearing curve
TARGET_CONVERSION = 0.35        # Expected quote -> booking conversion rate
MIN_DYNAMIC_MULT = 0.80         # MVAG 2025 permits down to 0.50 during off-peak
DEFAULT_MAX_SURGE = 2.0         # MVAG 2025 central cap (set 1.5 for states like MH/AS)
MIN_BILLABLE_KM = 3.0           # MVAG 2025 3 km minimum distance base


# ---------------------------------------------------------------------------
# 1. H3 Geospatial Indexing (v4, v3, and graceful fallback)
# ---------------------------------------------------------------------------
def latlng_to_cell(lat: float, lng: float, res: int = H3_RESOLUTION) -> str:
    if h3 is not None:
        if hasattr(h3, "latlng_to_cell"):
            return h3.latlng_to_cell(lat, lng, res)
        return h3.geo_to_h3(lat, lng, res)
    # Fallback ~1 km square bucket if h3 is unavailable
    return f"grid:{round(lat, 2)}:{round(lng, 2)}"


def cell_neighbors(cell: str) -> list[str]:
    if h3 is not None and not cell.startswith("grid:"):
        ring = h3.grid_disk(cell, 1) if hasattr(h3, "grid_disk") else h3.k_ring(cell, 1)
        return [c for c in ring if c != cell]
    return []


# ---------------------------------------------------------------------------
# 2. Telemetry Hooks (call from driver GPS socket & booking confirmation API)
# ---------------------------------------------------------------------------
def record_driver_heartbeat(r, driver_id: str, product_id: str, lat: float, lng: float, available: bool = True):
    """Call every 10-30s from driver app to maintain real-time supply per H3 cell."""
    if r is None:
        return
    cell = latlng_to_cell(lat, lng)
    key = f"mp:supply:{product_id}:{cell}"
    now_ts = time.time()
    pipe = r.pipeline()
    if available:
        pipe.zadd(key, {driver_id: now_ts})
        pipe.zremrangebyscore(key, 0, now_ts - SUPPLY_TTL_SEC)
        pipe.expire(key, SUPPLY_TTL_SEC * 2)
    else:
        pipe.zrem(key, driver_id)
    pipe.exec()


def record_booking_conversion(r, pickup_lat: float, pickup_lng: float, product_id: str):
    """Call when a rider confirms a quoted ride to feed the elasticity loop."""
    if r is None:
        return
    cell = latlng_to_cell(pickup_lat, pickup_lng)
    key = f"mp:books:{product_id}:{cell}"
    now_ts = time.time()
    pipe = r.pipeline()
    pipe.zadd(key, {secrets.token_hex(6): now_ts})
    pipe.zremrangebyscore(key, 0, now_ts - 900)  # 15-min window
    pipe.expire(key, 1200)
    pipe.exec()

def record_booking_conversion_cell(r, cell: str, product_id: str):
    if r is None:
        return
    key = f"mp:books:{product_id}:{cell}"
    now_ts = time.time()
    pipe = r.pipeline()
    pipe.zadd(key, {secrets.token_hex(6): now_ts})
    pipe.zremrangebyscore(key, 0, now_ts - 900)
    pipe.expire(key, 1200)
    pipe.exec()
# ---------------------------------------------------------------------------
# 3. Real-Time Marketplace State (Supply, Demand, Conversion)
# ---------------------------------------------------------------------------
def record_rider_eyeball(r, cell: str, fingerprint: str) -> int:
    """Logs a unique active requester in the pickup hex over a 5-min rolling window."""
    if r is None:
        return 1
    key = f"mp:demand:{cell}"
    now_ts = time.time()
    pipe = r.pipeline()
    pipe.zadd(key, {fingerprint: now_ts})
    pipe.zremrangebyscore(key, 0, now_ts - DEMAND_WINDOW_SEC)
    pipe.zcard(key)
    pipe.expire(key, DEMAND_WINDOW_SEC * 2)
    _, _, count, _ = pipe.exec()
    return int(count)


def record_quote_impression(r, cell: str, product_id: str):
    if r is None:
        return
    key = f"mp:quotes:{product_id}:{cell}"
    now_ts = time.time()
    pipe = r.pipeline()
    pipe.zadd(key, {secrets.token_hex(6): now_ts})
    pipe.zremrangebyscore(key, 0, now_ts - 900)
    pipe.expire(key, 1200)
    pipe.exec()


def _cell_supply_demand(r, cell: str, product_id: str, env_pressure: float) -> tuple[float, float]:
    """
    Returns (effective_demand, effective_supply) for a cell & product.
    Uses Bayesian priors so sparse/cold-start cells degrade gracefully instead of spiking.
    """
    now_ts = time.time()
    live_demand = 0.0
    live_supply = 0.0

    if r is not None:
        pipe = r.pipeline()
        pipe.zcount(f"mp:demand:{cell}", now_ts - DEMAND_WINDOW_SEC, "+inf")
        pipe.zcount(f"mp:supply:{product_id}:{cell}", now_ts - SUPPLY_TTL_SEC, "+inf")
        d_cnt, s_cnt = pipe.exec()
        live_demand = float(d_cnt)
        live_supply = float(s_cnt)

    # Prior baseline (used when live fleet telemetry is still sparse).
    # env_pressure > 1.0 during rain/rush-hour/events shifts expected demand up and supply down.
    prior_demand = 3.0 * env_pressure
    prior_supply = 3.5 / max(0.7, math.sqrt(env_pressure))

    # Blend live telemetry with priors; as live counts grow, priors become negligible.
    effective_demand = live_demand + prior_demand
    effective_supply = live_supply + prior_supply
    return effective_demand, effective_supply


def _conversion_damping(r, cell: str, product_id: str) -> float:
    """
    Feedback loop: if conversion collapses while surging, reduce surge excess
    so the marketplace settles at the true clearing price.
    """
    if r is None:
        return 1.0
    now_ts = time.time()
    pipe = r.pipeline()
    pipe.zcount(f"mp:quotes:{product_id}:{cell}", now_ts - 900, "+inf")
    pipe.zcount(f"mp:books:{product_id}:{cell}", now_ts - 900, "+inf")
    quotes, books = pipe.exec()
    if quotes < 10:
        return 1.0
    conv_rate = books / float(quotes)
    if conv_rate >= TARGET_CONVERSION:
        return 1.0
    # Smoothly damp surge excess down to 50% if riders are abandoning quotes
    return max(0.5, conv_rate / TARGET_CONVERSION)


def _ratio_to_multiplier(ratio: float, max_surge: float, min_mult: float) -> float:
    """
    Market-clearing curve:
      - ratio < 0.75: oversupply -> off-peak dynamic discount down to min_mult
      - 0.75 <= ratio <= 1.05: balanced -> 1.0x
      - ratio > 1.05: shortage -> concave curve asymptotically approaching max_surge
    """
    if ratio < 0.75:
        discount = (0.75 - ratio) * 0.4
        return max(min_mult, 1.0 - discount)
    if ratio <= 1.05:
        return 1.0
    excess = ratio - 1.05
    return 1.0 + (max_surge - 1.0) * (1.0 - math.exp(-SURGE_CURVE_K * excess))


def compute_h3_surge(
    r,
    pickup_cell: str,
    product_id: str,
    env_pressure: float,
    surge_sensitivity: float,
    max_surge: float = DEFAULT_MAX_SURGE,
    min_mult: float = MIN_DYNAMIC_MULT,
) -> tuple[float, float, float]:
    """
    Computes spatially & temporally smoothed surge multiplier for (pickup_cell, product_id).
    Returns: (multiplier, demand_supply_ratio, local_supply_density)
    """
    cache_key = f"mp:surge:{product_id}:{pickup_cell}"
    prev_key = f"mp:surge_prev:{product_id}:{pickup_cell}"

    # Fast path: serve 60s cached surge snapshot (matches Uber's periodic tick model)
    if r is not None:
        cached = r.get(cache_key)
        if cached:
            obj = json.loads(cached)
            return obj["mult"], obj["ratio"], obj["supply"]

    # Center cell + ring-1 neighbors for spatial smoothing
    c_dem, c_sup = _cell_supply_demand(r, pickup_cell, product_id, env_pressure)
    c_ratio = c_dem / max(0.5, c_sup)
    c_mult = _ratio_to_multiplier(c_ratio, max_surge, min_mult)

    neighbors = cell_neighbors(pickup_cell)
    if neighbors:
        n_mults = []
        n_sup_total = 0.0
        for n_cell in neighbors:
            nd, ns = _cell_supply_demand(r, n_cell, product_id, env_pressure)
            n_mults.append(_ratio_to_multiplier(nd / max(0.5, ns), max_surge, min_mult))
            n_sup_total += ns
        # 55% center hex + 45% ring-1 average removes sharp hexagon boundary jumps
        spatial_mult = 0.55 * c_mult + 0.45 * (sum(n_mults) / len(n_mults))
        effective_supply = c_sup + 0.35 * n_sup_total
    else:
        spatial_mult = c_mult
        effective_supply = c_sup

    # Apply product elasticity & quote-to-book conversion feedback
    damping = _conversion_damping(r, pickup_cell, product_id)
    if spatial_mult > 1.0:
        target_mult = 1.0 + (spatial_mult - 1.0) * surge_sensitivity * damping
    else:
        target_mult = spatial_mult

    # Temporal smoothing (EMA) + step-size clamp to prevent jarring price flicker
    if r is not None:
        prev_raw = r.get(prev_key)
        if prev_raw is not None:
            prev_mult = float(prev_raw)
            ema_mult = 0.6 * target_mult + 0.4 * prev_mult
            target_mult = max(prev_mult - SURGE_MAX_STEP, min(prev_mult + SURGE_MAX_STEP, ema_mult))

    final_mult = round(max(min_mult, min(max_surge, target_mult)), 1)

    if r is not None:
        pipe = r.pipeline()
        pipe.set(
            cache_key,
            json.dumps({"mult": final_mult, "ratio": round(c_ratio, 2), "supply": round(effective_supply, 2)}),
            ex=SURGE_CACHE_TTL_SEC,
        )
        pipe.set(prev_key, str(final_mult), ex=SURGE_PREV_TTL_SEC)
        pipe.exec()

    return final_mult, round(c_ratio, 2), round(effective_supply, 2)


def compute_od_adjustment(r, drop_cell: str, product_id: str, distance_km: float, env_pressure: float) -> float:
    """
    Uber Upfront Pricing Origin-Destination factor:
      - Dropping into a low-demand dead zone on a long trip -> small deadhead premium (up to +8%)
      - Dropping into a high-demand zone -> small liquidity credit (up to -5%)
    """
    if distance_km < 4.0:
        return 1.0
    d_dem, d_sup = _cell_supply_demand(r, drop_cell, product_id, env_pressure)
    drop_ratio = d_dem / max(0.5, d_sup)
    if drop_ratio < 0.55:
        return round(1.0 + min(0.08, (0.55 - drop_ratio) * 0.2), 3)
    if drop_ratio > 1.4:
        return round(1.0 - min(0.05, (drop_ratio - 1.4) * 0.04), 3)
    return 1.0
def _blend(live_d, live_s, env_pressure):
    """Same Bayesian-prior blend as _cell_supply_demand, but with counts already fetched."""
    return (float(live_d) + 3.0 * env_pressure,
            float(live_s) + 3.5 / max(0.7, math.sqrt(env_pressure)))


def compute_all_surge(r, pickup_cell, products, env_pressure, max_surge, min_mult):
    """Surge for ALL products using 2-3 Redis round trips instead of ~110."""
    def priors_only():
        return {
            p["id"]: compute_h3_surge(None, pickup_cell, p["id"], env_pressure,
                                      p["surge_sensitivity"], max_surge, min_mult)
            for p in products
        }

    if r is None:
        return priors_only()
    try:
        now_ts = time.time()
        results = {}

        # Round trip 1: cached surge for every product + record quote impressions
        pipe = r.pipeline()
        for p in products:
            pipe.get(f"mp:surge:{p['id']}:{pickup_cell}")
        for p in products:
            k = f"mp:quotes:{p['id']}:{pickup_cell}"
            pipe.zadd(k, {secrets.token_hex(6): now_ts})
            pipe.zremrangebyscore(k, 0, now_ts - 900)
            pipe.expire(k, 1200)
        out = pipe.exec()
        cached = out[: len(products)]

        miss = []
        for p, c in zip(products, cached):
            if c:
                obj = json.loads(c) if isinstance(c, (str, bytes)) else c
                results[p["id"]] = (obj["mult"], obj["ratio"], obj["supply"])
            else:
                miss.append(p)
        if not miss:
            return results

        # Round trip 2: every count needed for the missed products
        cells = [pickup_cell] + cell_neighbors(pickup_cell)
        n = len(cells)
        pipe = r.pipeline()
        for cell in cells:
            pipe.zcount(f"mp:demand:{cell}", now_ts - DEMAND_WINDOW_SEC, "+inf")
        for p in miss:
            pid = p["id"]
            for cell in cells:
                pipe.zcount(f"mp:supply:{pid}:{cell}", now_ts - SUPPLY_TTL_SEC, "+inf")
            pipe.zcount(f"mp:quotes:{pid}:{pickup_cell}", now_ts - 900, "+inf")
            pipe.zcount(f"mp:books:{pid}:{pickup_cell}", now_ts - 900, "+inf")
            pipe.get(f"mp:surge_prev:{pid}:{pickup_cell}")
        out = pipe.exec()
        demand = out[:n]
        idx = n

        wpipe = r.pipeline()
        for p in miss:
            pid = p["id"]
            sup = out[idx: idx + n]
            quotes = int(out[idx + n] or 0)
            books = int(out[idx + n + 1] or 0)
            prev_raw = out[idx + n + 2]
            idx += n + 3

            ratios, mults, sups = [], [], []
            for i in range(n):
                dd, ss = _blend(demand[i], sup[i], env_pressure)
                ratios.append(dd / max(0.5, ss))
                sups.append(ss)
                mults.append(_ratio_to_multiplier(ratios[i], max_surge, min_mult))

            if n > 1:
                spatial = 0.55 * mults[0] + 0.45 * (sum(mults[1:]) / (n - 1))
                eff_sup = sups[0] + 0.35 * sum(sups[1:])
            else:
                spatial, eff_sup = mults[0], sups[0]

            damping = 1.0
            if quotes >= 10:
                conv = books / float(quotes)
                if conv < TARGET_CONVERSION:
                    damping = max(0.5, conv / TARGET_CONVERSION)

            if spatial > 1.0:
                target = 1.0 + (spatial - 1.0) * p["surge_sensitivity"] * damping
            else:
                target = spatial

            if prev_raw is not None:
                prev = float(prev_raw)
                ema = 0.6 * target + 0.4 * prev
                target = max(prev - SURGE_MAX_STEP, min(prev + SURGE_MAX_STEP, ema))

            final = round(max(min_mult, min(max_surge, target)), 1)
            results[pid] = (final, round(ratios[0], 2), round(eff_sup, 2))
            wpipe.set(f"mp:surge:{pid}:{pickup_cell}",
                      json.dumps({"mult": final, "ratio": round(ratios[0], 2), "supply": round(eff_sup, 2)}),
                      ex=SURGE_CACHE_TTL_SEC)
            wpipe.set(f"mp:surge_prev:{pid}:{pickup_cell}", str(final), ex=SURGE_PREV_TTL_SEC)

        # Round trip 3: write back (cheap, one request)
        try:
            wpipe.exec()
        except Exception:
            log.exception("surge: cache write failed")
        return results
    except Exception:
        log.exception("surge: batched redis failed, using priors")
        return priors_only()


def compute_all_od(r, drop_cell, products, distance_km, env_pressure):
    """O-D factor for all products in ONE Redis round trip."""
    if distance_km < 4.0:
        return {p["id"]: 1.0 for p in products}
    live_d, live_s = 0.0, [0.0] * len(products)
    if r is not None:
        try:
            now_ts = time.time()
            pipe = r.pipeline()
            pipe.zcount(f"mp:demand:{drop_cell}", now_ts - DEMAND_WINDOW_SEC, "+inf")
            for p in products:
                pipe.zcount(f"mp:supply:{p['id']}:{drop_cell}", now_ts - SUPPLY_TTL_SEC, "+inf")
            out = pipe.exec()
            live_d = float(out[0])
            live_s = [float(x) for x in out[1:]]
        except Exception:
            log.exception("od: redis failed, using priors")
    result = {}
    for p, ls in zip(products, live_s):
        dd, ss = _blend(live_d, ls, env_pressure)
        ratio = dd / max(0.5, ss)
        if ratio < 0.55:
            f = round(1.0 + min(0.08, (0.55 - ratio) * 0.2), 3)
        elif ratio > 1.4:
            f = round(1.0 - min(0.05, (ratio - 1.4) * 0.04), 3)
        else:
            f = 1.0
        result[p["id"]] = f
    return result


def _load_supply(lat, lng):
    conn = None
    try:
        conn = db_connect()
        return live_supply_by_type(conn, lat, lng, NEARBY_RADIUS_KM)
    except Exception:
        log.exception("pricing: live driver supply lookup failed")
        return {}
    finally:
        if conn:
            conn.close()

def estimate_pickup_eta_min(base_eta: int, supply_density: float, traffic_ratio: float) -> int:
    """
    Spatial dispatch queueing approximation: pickup distance scales with 1 / sqrt(driver_density).
    """
    density_factor = math.sqrt(5.0 / max(1.0, supply_density))
    eta = base_eta * density_factor * max(1.0, min(1.8, traffic_ratio))
    return max(2, min(25, int(round(eta))))


# ---------------------------------------------------------------------------
# 4. Upgraded Flask Endpoint
# ---------------------------------------------------------------------------
@app.post("/api/pricing/quote")
@session_required
def pricing_quote():
    data = request.get_json(silent=True) or {}
    pickup = data.get("pickup") or {}
    drop = data.get("drop") or {}
    p = valid_coords(pickup.get("lat"), pickup.get("lng"))
    d = valid_coords(drop.get("lat"), drop.get("lng"))
    if not p or not d:
        return error("Valid pickup and drop coordinates are required.")

    try:
        distance_km = float(data.get("distance_m")) / 1000.0
        free_s = float(data.get("duration_s"))
        traffic_s = float(data.get("traffic_duration_s") or free_s)
        toll = float(data.get("toll") or 0)
    except (TypeError, ValueError):
        return error("distance_m and duration_s must be numbers.")
    if not all(math.isfinite(v) for v in (distance_km, free_s, traffic_s, toll)):
        return error("distance_m and duration_s must be valid numbers.")

    straight_km = haversine_km(p[0], p[1], d[0], d[1])
    if straight_km < 0.05:
        return error("Pickup and dropoff are too close together.")
    if distance_km <= 0 or distance_km > 1500:
        return error("Route distance is out of range.")
    if distance_km < straight_km * 0.9 - 0.2 or distance_km > straight_km * 4 + 3:
        return error("Route distance does not match the selected locations.")

    free_s = max(60.0, min(free_s, 86400.0))
    traffic_s = max(free_s * 0.8, min(traffic_s, free_s * 4.0))
    toll = max(0.0, min(toll, 1500.0))

    try:
        r = get_redis()
    except ConfigError:
        r = None

    ip = client_ip() or request.remote_addr or "unknown"
    if pricing_rate_limited(r, ip):
        return error("Too many price requests. Please wait a moment.", 429)

    fingerprint = hashlib.sha256(
        f"{ip}|{request.headers.get('User-Agent', '')}".encode()
    ).hexdigest()[:16]

    # Map pickup and dropoff to H3 hexagons
    pickup_cell = latlng_to_cell(p[0], p[1])
    drop_cell = latlng_to_cell(d[0], d[1])
    # run the DB supply lookup and the eyeball write in parallel with everything else
    f_supply = _pool.submit(_load_supply, p[0], p[1])
    f_eyes = _pool.submit(record_rider_eyeball, r, pickup_cell, fingerprint)

    # Environmental context acts ONLY as a prior when live driver telemetry is sparse,
    # and as human-readable context for why supply/demand is imbalanced.
    now = datetime.now(IST)
    time_s, time_reason = pricing_time_surge(now)
    weather = pricing_weather(p[0], p[1])
    weather_s, weather_reason = pricing_weather_surge(weather)
    event_s = 0.15 if now.strftime("%Y-%m-%d") in PRICING_EVENT_DATES else 0.0
    env_pressure = 1.0 + time_s + weather_s + event_s

    city_name, city_mult = pricing_city(p[0], p[1])
    airport = pricing_airport(p[0], p[1]) or pricing_airport(d[0], d[1])
    airport_fee = PRICING_AIRPORT_FEE if airport else 0.0

    # Traffic classification + route congestion uncertainty risk
    traffic_ratio = traffic_s / free_s
    if traffic_ratio >= 1.5:
        traffic_level = "heavy"
    elif traffic_ratio >= 1.2:
        traffic_level = "moderate"
    else:
        traffic_level = "light"

    # Regulatory cap (override per city/state if needed, e.g., 1.5 in Maharashtra)
    state_max_surge = min(PRICING_MAX_SURGE, DEFAULT_MAX_SURGE)

    # MVAG 2025 minimum 3 km billable distance rule
    billable_km = max(distance_km, MIN_BILLABLE_KM)
    near_km = min(billable_km, 20.0)
    far_km = max(0.0, billable_km - 20.0)

    products = get_pricing_products()
    surge_map = compute_all_surge(r, pickup_cell, products, env_pressure,
                                  state_max_surge, MIN_DYNAMIC_MULT)
    od_map = compute_all_od(r, drop_cell, products, distance_km, env_pressure)

    try:
        supply = f_supply.result(timeout=6)
    except Exception:
        log.exception("pricing: supply future failed")
        supply = {}
    try:
        active_eyeballs = f_eyes.result(timeout=6)
    except Exception:
        active_eyeballs = 1

    rides = []
    headline_surge = 0.0
    headline_ratio = 0.0

    for prod in products:
        pid = prod["id"]
        eff_surge, ds_ratio, supply_density = surge_map[pid]
        od_factor = od_map[pid]

        # Combine multiplier + O-D factor while strictly honoring legal bounds
        upfront_mult = max(MIN_DYNAMIC_MULT, min(state_max_surge, round(eff_surge * od_factor, 2)))

        headline_surge = max(headline_surge, eff_surge)
        headline_ratio = max(headline_ratio, ds_ratio)

        # 3. Upfront fare calculation
        minutes = (traffic_s / 60.0) * prod["time_factor"]
        distance_charge = prod["per_km"] * (near_km + 0.85 * far_km)
        time_charge = prod["per_min"] * minutes
        metered = (prod["base"] + distance_charge + time_charge) * city_mult

        dynamic_metered = metered * upfront_mult
        floor_fare = prod["min_fare"] * city_mult
        final_metered = max(dynamic_metered, floor_fare)

        subtotal = final_metered + prod["booking_fee"] + airport_fee + toll
        gst = subtotal * PRICING_GST_RATE
        total = subtotal + gst

        dists = supply.get(pid, [])
        available = bool(dists)
        eta_min = pickup_eta_from_distance(pid, dists[0], traffic_ratio) if available else None

        rides.append(
            {
                "id": pid,
                "fare": round(total, 2),
                "available": available,
                "pickup_eta_min": eta_min,
                "nearest_driver_km": round(dists[0], 2) if available else None,
                "drivers_nearby": len(dists),
                "surge_multiplier": eff_surge,
                "upfront_multiplier": upfront_mult,
                "breakdown": {
                    "base": round(prod["base"] * city_mult, 2),
                    "distance": round(distance_charge * city_mult, 2),
                    "time": round(time_charge * city_mult, 2),
                    "surge": round(dynamic_metered - metered, 2),
                    "od_factor": od_factor,
                    "minimum_fare_adjustment": round(max(0.0, floor_fare - dynamic_metered), 2),
                    "booking_fee": prod["booking_fee"],
                    "airport_fee": airport_fee,
                    "toll": round(toll, 2),
                    "gst": round(gst, 2),
                },
            }
        )
    if not rides:
        headline_surge, headline_ratio = 1.0, 1.0
    live_rides = [x for x in rides if x["available"]]
    fastest_id = None
    if len(live_rides) > 1:
        fastest_id = min(
            live_rides, key=lambda x: (x["pickup_eta_min"], x["nearest_driver_km"])
        )["id"]
    reasons = []
    if headline_ratio > 1.15:
        reasons.append("High rider demand relative to nearby drivers")
    if time_reason and headline_surge > 1.0:
        reasons.append(time_reason)
    if weather_reason and headline_surge > 1.0:
        reasons.append(weather_reason)
    if event_s > 0 and headline_surge > 1.0:
        reasons.append("High demand due to local event or festival")
    if headline_surge < 1.0:
        reasons.append("Off-peak discount applied")

    quote_id = secrets.token_urlsafe(9)
    valid_until = int(time.time()) + PRICING_QUOTE_TTL
    payload = {
        "ok": True,
        "quote_id": quote_id,
        "currency": "INR",
        "valid_for_seconds": PRICING_QUOTE_TTL,
        "valid_until": valid_until,
        "route": {
            "distance_km": round(distance_km, 2),
            "duration_min": round(free_s / 60.0, 1),
            "traffic_duration_min": round(traffic_s / 60.0, 1),
            "traffic": traffic_level,
            "city": city_name,
            "airport": airport,
            "pickup_h3": pickup_cell,
            "drop_h3": drop_cell,
        },
        "surge": {
            "multiplier": headline_surge,
            "level": (
                "high" if headline_surge >= 1.5
                else "moderate" if headline_surge > 1.0
                else "discounted" if headline_surge < 1.0
                else "normal"
            ),
            "demand_supply_ratio": headline_ratio,
            "factors": {"time": time_s, "weather": weather_s, "event": event_s},
            "reasons": reasons,
            "active_requesters": active_eyeballs,
        },
        "weather": (
            {
                "summary": weather_reason or "Clear",
                "temperature_c": weather.get("temperature"),
                "precipitation_mm": weather.get("precipitation"),
            }
            if weather
            else None
        ),
        "rides": rides,
        "fastest_id": fastest_id,
        "locked": False,
    }

    if r is not None:
        try:
            r.set(
                f"pricing:quote:{quote_id}",
                json.dumps({**payload, "locked": True}),
                ex=PRICING_QUOTE_TTL,
            )
            payload["locked"] = True
        except Exception:
            log.exception("pricing: could not store quote")

    return jsonify(payload)
@app.get("/api/pricing/quote/<quote_id>")
@session_required
def pricing_quote_lookup(quote_id):
    if not re.fullmatch(r"[A-Za-z0-9_\-]{8,32}", quote_id):
        return error("Invalid quote id.")
    try:
        raw = get_redis().get(f"pricing:quote:{quote_id}")
    except ConfigError as e:
        return error(str(e), 500)
    except Exception:
        log.exception("pricing: quote lookup failed")
        return error("Could not load that price right now.", 502)
    if not raw:
        return error("This price has expired. Please search again.", 404)
    try:
        data = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    except ValueError:
        return error("This price has expired. Please search again.", 404)
    return jsonify(data)
@app.post("/api/driver/heartbeat")
@driver_only
def driver_heartbeat(conn, uid):
    loc = parse_location(body_dict())
    if not loc:
        return error("Valid 'lat' and 'lng' are required.")
    status = save_live_location(uid, loc)
    if status is None:
        return error("You are offline.", 409)
    if status == "dues":
        return error("Please pay your pending commission dues to go online.", 403)
    return jsonify({"ok": True})


@app.post("/api/pricing/quote/<quote_id>/confirm")
@session_required
def pricing_quote_confirm(quote_id):
    if not re.fullmatch(r"[A-Za-z0-9_\-]{8,32}", quote_id):
        return error("Invalid quote id.")
    ride_id = str((request.get_json(silent=True) or {}).get("ride_id") or "").strip()
    try:
        r = get_redis()
        raw = r.get(f"pricing:quote:{quote_id}")
    except Exception:
        log.exception("confirm: redis failed")
        return error("Could not confirm right now.", 502)
    if not raw:
        return error("This price has expired. Please search again.", 404)
    quote = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    chosen = next((x for x in quote.get("rides", []) if x["id"] == ride_id), None)
    if not chosen or not chosen.get("available"):
        return error("No drivers are available for this ride type right now.", 409)
    cell = (quote.get("route") or {}).get("pickup_h3")
    if cell and ride_id:
        record_booking_conversion_cell(r, cell, ride_id)
    return jsonify({"ok": True})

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
    user_type = str(data.get("user_type") or DEFAULT_USER_TYPE).strip().lower()

    if not identifier or not token:
        return error("Your verification has expired. Please start again.", 401)
    if not USERNAME_RE.match(username):
        return error("Username must be 3-20 characters: letters, numbers, dot or underscore.")
    if len(password) < 8:
        return error("Password must be at least 8 characters.")
    if len(password) > 128:
        return error("Password is too long.")
    if user_type not in ALLOWED_SIGNUP_USER_TYPES:
        return error("Invalid account type.")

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
                INSERT INTO app_users (email, username, password_hash, neon_auth_id, user_type)
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id
                """,
                (identifier, username, generate_password_hash(password), neon_id, user_type),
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

    return jsonify({
        "ok": True,
        "user": {"id": user_id, "email": identifier, "username": username, "user_type": user_type},
    })
def login_success_payload(r, user, neon):
    return {
        "ok": True,
        "otp_required": False,
        "user": {"id": user["id"], "email": user["email"], "username": user["username"], "user_type": user.get("user_type", "rider")},
        "session_token": create_session(r, user, neon),
    }


@app.post("/api/auth/login")
def login():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier") or "").strip().lower()
    password = str(data.get("password") or "")
    device_id = clean_device_id(data.get("device_id"))

    if not identifier or len(identifier) > 254:
        return error("Enter your email or username.")
    if not password or len(password) > 128:
        return error("Enter your password.")

    ctx = build_login_context(device_id)
    fail_key = f"login:fail:{identifier}"
    conn = None
    try:
        r = get_redis()
        conn = db_connect()
        ensure_login_schema(conn)

        fails = r.get(fail_key)
        if fails and int(fails) >= LOGIN_FAIL_LIMIT:
            write_login_log(
                conn, ctx, identifier=identifier, event="login_attempt", status="blocked",
                failure_reason="too_many_attempts", response_status=429,
            )
            return error("Too many failed attempts. Please try again in a few minutes.", 429)

        user = find_login_user(conn, identifier)
        if not user or not check_password_hash(user["password_hash"], password):
            count = r.incr(fail_key)
            if count == 1:
                r.expire(fail_key, LOGIN_FAIL_WINDOW)
            write_login_log(
                conn, ctx, identifier=identifier,
                user_id=user["id"] if user else None,
                email=user["email"] if user else None,
                username=user["username"] if user else None,
                event="login_attempt", status="failed", auth_method="password",
                failure_reason="wrong_password" if user else "unknown_user", response_status=401,
            )
            return error("Incorrect email, username or password.", 401)

        risk = assess_login_risk(conn, user["id"], ctx)
        base = {
            "identifier": identifier,
            "user_id": user["id"],
            "email": user["email"],
            "username": user["username"],
            "risk_score": risk["score"],
            "risk_level": risk["level"],
            "risk_reasons": risk["reasons"],
            "otp_required": risk["otp_required"],
            "device_known": risk["device_known"],
            "new_device": risk["new_device"],
            "new_location": risk["new_location"],
        }

        if risk["otp_required"]:
            cooldown_key = f"login:otp:cooldown:{user['email']}"
            if not r.set(cooldown_key, "1", ex=OTP_RESEND_COOLDOWN, nx=True):
                wait = r.ttl(cooldown_key)
                wait = wait if isinstance(wait, int) and wait > 0 else OTP_RESEND_COOLDOWN
                return error(f"Please wait {wait}s before requesting another code.", 429)
            try:
                issue_login_otp(r, user["email"])
            except Exception:
                r.delete(cooldown_key)
                raise
            log_id = write_login_log(
                conn, ctx, **base, event="login_attempt", status="otp_sent",
                auth_method="password+otp", otp_sent=True, otp_verified=False, response_status=200,
            )
            token = secrets.token_urlsafe(32)
            r.set(
                f"login:challenge:{token}",
                json.dumps(
                    {
                        "email": user["email"],
                        "device_key": ctx["device_key"],
                        "risk": risk,
                        "log_id": log_id,
                    }
                ),
                ex=LOGIN_CHALLENGE_TTL,
            )
            return jsonify(
                {
                    "ok": True,
                    "otp_required": True,
                    "challenge_token": token,
                    "identifier": user["email"],
                    "masked_email": mask_email(user["email"]),
                    "length": 6,
                    "expires_in": OTP_TTL_SECONDS,
                    "resend_in": OTP_RESEND_COOLDOWN,
                }
            )

        try:
            neon = neon_auth_sign_in(user["email"], password)
        except InvalidCredentials:
            count = r.incr(fail_key)
            if count == 1:
                r.expire(fail_key, LOGIN_FAIL_WINDOW)
            write_login_log(
                conn, ctx, **base, event="login_attempt", status="failed", auth_method="password",
                otp_sent=False, failure_reason="neon_rejected", response_status=401,
            )
            return error("Incorrect email, username or password.", 401)

        r.delete(fail_key)
        record_device(conn, user["id"], ctx)
        write_login_log(
            conn, ctx, **base, event="login_attempt", status="success", auth_method="password",
            otp_sent=False, neon_user_id=neon.get("user_id"),
            session_issued=bool(neon.get("token")), response_status=200,
        )
        return jsonify(login_success_payload(r, user, neon))
    except ConfigError as e:
        log.exception("login: configuration error")
        return error(str(e), 500)
    except psycopg2.OperationalError:
        log.exception("login: database connection failed")
        return error("Could not reach the database right now. Please try again.", 503)
    except requests.RequestException:
        log.exception("login: upstream service failed")
        return error("Could not sign you in right now. Please try again.", 502)
    except Exception:
        log.exception("login: unexpected failure")
        return error("Something went wrong. Please try again.", 500)
    finally:
        if conn:
            conn.close()


@app.post("/api/auth/login/resend-otp")
def login_resend_otp():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier") or "").strip().lower()
    token = str(data.get("challenge_token") or "").strip()
    ctx = build_login_context(clean_device_id(data.get("device_id")))
    conn = None
    try:
        r = get_redis()
        challenge = load_challenge(r, token, identifier, ctx)
        if not challenge:
            return error("Your login session has expired. Please sign in again.", 401)

        cooldown_key = f"login:otp:cooldown:{identifier}"
        if not r.set(cooldown_key, "1", ex=OTP_RESEND_COOLDOWN, nx=True):
            wait = r.ttl(cooldown_key)
            wait = wait if isinstance(wait, int) and wait > 0 else OTP_RESEND_COOLDOWN
            return error(f"Please wait {wait}s before requesting another code.", 429)
        try:
            issue_login_otp(r, identifier)
        except Exception:
            r.delete(cooldown_key)
            raise

        conn = db_connect()
        ensure_login_schema(conn)
        risk = challenge.get("risk") or {}
        write_login_log(
            conn, ctx, parent_log_id=challenge.get("log_id"), identifier=identifier, email=identifier,
            event="otp_resend", status="otp_sent", auth_method="password+otp",
            risk_score=risk.get("score"), risk_level=risk.get("level"),
            risk_reasons=risk.get("reasons"), otp_required=True, otp_sent=True, response_status=200,
        )
    except ConfigError as e:
        log.exception("login_resend_otp: configuration error")
        return error(str(e), 500)
    except requests.RequestException:
        log.exception("login_resend_otp: email provider failed")
        return error("Could not send the code right now. Please try again.", 502)
    except Exception:
        log.exception("login_resend_otp: unexpected failure")
        return error("Something went wrong. Please try again.", 500)
    finally:
        if conn:
            conn.close()

    return jsonify({"ok": True, "length": 6, "expires_in": OTP_TTL_SECONDS, "resend_in": OTP_RESEND_COOLDOWN})


@app.post("/api/auth/login/verify-otp")
def login_verify_otp():
    data = request.get_json(silent=True) or {}
    identifier = str(data.get("identifier") or "").strip().lower()
    code = str(data.get("code") or "").strip()
    token = str(data.get("challenge_token") or "").strip()
    password = str(data.get("password") or "")
    device_id = clean_device_id(data.get("device_id"))

    if not EMAIL_RE.match(identifier):
        return error("Enter a valid email address.")
    if not re.fullmatch(r"\d{6}", code):
        return error("Enter the 6-digit code.")
    if not password or len(password) > 128:
        return error("Enter your password.")

    ctx = build_login_context(device_id)
    code_key = f"login:otp:code:{identifier}"
    attempts_key = f"login:otp:attempts:{identifier}"
    conn = None
    try:
        r = get_redis()
        conn = db_connect()
        ensure_login_schema(conn)

        challenge = load_challenge(r, token, identifier, ctx)
        if not challenge:
            return error("Your login session has expired. Please sign in again.", 401)

        risk = challenge.get("risk") or {}
        user = find_login_user(conn, identifier)
        base = {
            "parent_log_id": challenge.get("log_id"),
            "identifier": identifier,
            "user_id": user["id"] if user else None,
            "email": identifier,
            "username": user["username"] if user else None,
            "risk_score": risk.get("score"),
            "risk_level": risk.get("level"),
            "risk_reasons": risk.get("reasons"),
            "otp_required": True,
            "device_known": risk.get("device_known"),
            "new_device": risk.get("new_device"),
            "new_location": risk.get("new_location"),
            "auth_method": "password+otp",
        }

        stored = r.get(code_key)
        if not stored:
            write_login_log(
                conn, ctx, **base, event="otp_verify", status="failed", otp_verified=False,
                failure_reason="otp_expired", response_status=400,
            )
            return error("That code has expired. Please request a new one.")

        attempts = r.incr(attempts_key)
        if attempts == 1:
            r.expire(attempts_key, OTP_TTL_SECONDS)
        if attempts > OTP_MAX_ATTEMPTS:
            r.delete(code_key, f"login:challenge:{token}")
            write_login_log(
                conn, ctx, **base, event="otp_verify", status="blocked", otp_verified=False,
                otp_attempts=attempts, failure_reason="too_many_otp_attempts", response_status=429,
            )
            return error("Too many incorrect attempts. Please sign in again.", 429)

        if not hmac.compare_digest(str(stored), hash_otp(f"login:{identifier}", code)):
            write_login_log(
                conn, ctx, **base, event="otp_verify", status="failed", otp_verified=False,
                otp_attempts=attempts, failure_reason="otp_incorrect", response_status=400,
            )
            return error("Incorrect code. Please try again.")

        if not user or not check_password_hash(user["password_hash"], password):
            write_login_log(
                conn, ctx, **base, event="otp_verify", status="failed", otp_verified=True,
                otp_attempts=attempts, failure_reason="wrong_password", response_status=401,
            )
            return error("Incorrect email, username or password.", 401)

        try:
            neon = neon_auth_sign_in(identifier, password)
        except InvalidCredentials:
            write_login_log(
                conn, ctx, **base, event="otp_verify", status="failed", otp_verified=True,
                otp_attempts=attempts, failure_reason="neon_rejected", response_status=401,
            )
            return error("Incorrect email, username or password.", 401)

        r.delete(code_key, attempts_key, f"login:challenge:{token}", f"login:fail:{identifier}")
        record_device(conn, user["id"], ctx)
        write_login_log(
            conn, ctx, **base, event="otp_verify", status="success", otp_sent=True,
            otp_verified=True, otp_attempts=attempts, neon_user_id=neon.get("user_id"),
            session_issued=bool(neon.get("token")), response_status=200,
        )
        return jsonify(login_success_payload(r, user, neon))
    except ConfigError as e:
        log.exception("login_verify_otp: configuration error")
        return error(str(e), 500)
    except psycopg2.OperationalError:
        log.exception("login_verify_otp: database connection failed")
        return error("Could not reach the database right now. Please try again.", 503)
    except requests.RequestException:
        log.exception("login_verify_otp: upstream service failed")
        return error("Could not sign you in right now. Please try again.", 502)
    except Exception:
        log.exception("login_verify_otp: unexpected failure")
        return error("Something went wrong. Please try again.", 500)
    finally:
        if conn:
            conn.close()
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

@app.get("/api/auth/profile")
@session_required
def auth_profile():
    data = g.session_user
    image = ""
    neon_token = data.get("neon_token")
    if NEON_AUTH_URL and neon_token:
        try:
            res = requests.get(
                f"{NEON_AUTH_URL}/get-session",
                headers={
                    "Authorization": f"Bearer {neon_token}",
                    "Origin": ALLOWED_ORIGINS[0] if ALLOWED_ORIGINS else "http://localhost:5173",
                },
                timeout=5,
            )
            if res.ok:
                body = res.json() or {}
                image = str((body.get("user") or {}).get("image") or "").strip()
        except Exception:
            log.debug("auth_profile: neon image lookup skipped")
    return jsonify(
        {
            "ok": True,
            "name": str(data.get("username") or "").strip(),
            "email": str(data.get("email") or "").strip(),
            "user_type": data.get("user_type", "rider"),
            "image": image,
        }
    )
from datetime import date
from cryptography.fernet import Fernet
from flask import Response

ONBOARDING_DOC_TYPES = ("license", "insurance", "rc", "puc")
ONBOARDING_MAX_FILE_BYTES = 5 * 1024 * 1024
ONBOARDING_LOCKED_STATUSES = ("under_review", "approved", "active")
ONBOARDING_DRAFT_LIMIT = int(os.getenv("ONBOARDING_DRAFT_LIMIT") or "120")
ONBOARDING_UPLOAD_LIMIT = int(os.getenv("ONBOARDING_UPLOAD_LIMIT") or "20")
_onboarding_schema_ready = False

ONBOARDING_CITIES = [
    "Ahmedabad", "Bengaluru", "Bhopal", "Chandigarh", "Chennai", "Coimbatore", "Delhi NCR",
    "Hyderabad", "Indore", "Jaipur", "Kochi", "Kolkata", "Lucknow", "Mumbai", "Nagpur",
    "Pune", "Surat", "Visakhapatnam",
]

ONBOARDING_STATES = [
    "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat",
    "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh",
    "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab",
    "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh",
    "Uttarakhand", "West Bengal", "Andaman and Nicobar Islands", "Chandigarh",
    "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Jammu and Kashmir", "Ladakh",
    "Lakshadweep", "Puducherry",
]

ONBOARDING_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z .'-]*$")
ONBOARDING_PHONE_RE = re.compile(r"^[6-9]\d{9}$")
ONBOARDING_REFERRAL_RE = re.compile(r"^[A-Z0-9]{4,12}$")
ONBOARDING_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 .\-/()]*$")
ONBOARDING_PLATE_RE = re.compile(r"^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$")
ONBOARDING_BH_RE = re.compile(r"^\d{2}BH\d{4}[A-Z]{1,2}$")
ONBOARDING_DL_RE = re.compile(r"^[A-Z]{2}\d{2}(19|20)\d{2}\d{7}$")

ONBOARDING_WRITABLE = {
    "status", "current_step", "full_name", "email", "phone", "city", "referral",
    "vehicle_type", "vehicle_model", "plate", "terms_accepted", "account_completed",
    "documents_completed", "aadhaar_enc", "aadhaar_last4", "dob", "license_number",
    "issuing_state", "consent_check", "consent_rights", "consent_electronic", "signature",
    "consented_at", "consent_ip", "background_completed", "training_watched",
    "app_downloaded", "review_note", "submitted_at", "reviewed_at",
}

_VERHOEFF_D = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
]

_VERHOEFF_P = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
]


def verhoeff_valid(num):
    c = 0
    for i, ch in enumerate(reversed(num)):
        c = _VERHOEFF_D[c][_VERHOEFF_P[i % 8][int(ch)]]
    return c == 0


def onboarding_years_ago(n):
    today = datetime.now(IST).date()
    try:
        return today.replace(year=today.year - n)
    except ValueError:
        return today.replace(year=today.year - n, day=28)


def normalize_person_name(value):
    return " ".join(str(value or "").split()).lower()


def ensure_onboarding_schema(conn):
    global _onboarding_schema_ready
    if _onboarding_schema_ready and tables_exist(conn, "app_users", "driver_onboarding", "driver_documents"):
        return
    ensure_schema(conn)
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS driver_onboarding (
                user_id BIGINT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
                status TEXT NOT NULL DEFAULT 'in_progress',
                current_step INTEGER NOT NULL DEFAULT 0,
                full_name TEXT,
                email TEXT,
                phone TEXT,
                city TEXT,
                referral TEXT,
                vehicle_type TEXT,
                vehicle_model TEXT,
                plate TEXT,
                terms_accepted BOOLEAN NOT NULL DEFAULT FALSE,
                account_completed BOOLEAN NOT NULL DEFAULT FALSE,
                documents_completed BOOLEAN NOT NULL DEFAULT FALSE,
                aadhaar_enc TEXT,
                aadhaar_last4 TEXT,
                dob DATE,
                license_number TEXT,
                issuing_state TEXT,
                consent_check BOOLEAN NOT NULL DEFAULT FALSE,
                consent_rights BOOLEAN NOT NULL DEFAULT FALSE,
                consent_electronic BOOLEAN NOT NULL DEFAULT FALSE,
                signature TEXT,
                consented_at TIMESTAMPTZ,
                consent_ip TEXT,
                background_completed BOOLEAN NOT NULL DEFAULT FALSE,
                training_watched BOOLEAN NOT NULL DEFAULT FALSE,
                app_downloaded BOOLEAN NOT NULL DEFAULT FALSE,
                review_note TEXT,
                submitted_at TIMESTAMPTZ,
                reviewed_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS driver_documents (
                id BIGSERIAL PRIMARY KEY,
                user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
                doc_type TEXT NOT NULL,
                file_name TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                content BYTEA NOT NULL,
                status TEXT NOT NULL DEFAULT 'uploaded',
                review_note TEXT,
                uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (user_id, doc_type)
            )
            """
        )
        cur.execute("CREATE INDEX IF NOT EXISTS idx_driver_onboarding_plate ON driver_onboarding (plate)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_driver_onboarding_license ON driver_onboarding (license_number)")
        cur.execute("CREATE INDEX IF NOT EXISTS idx_driver_onboarding_status ON driver_onboarding (status, submitted_at)")
    conn.commit()
    _onboarding_schema_ready = True


def onboarding_conn():
    conn = db_connect()
    try:
        ensure_onboarding_schema(conn)
    except Exception:
        conn.close()
        raise
    return conn


def onboarding_endpoint(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        conn = None
        try:
            conn = onboarding_conn()
            return fn(conn, *args, **kwargs)
        except ConfigError as e:
            log.exception("onboarding: configuration error")
            if conn:
                conn.rollback()
            return error(str(e), 500)
        except psycopg2.errors.UniqueViolation:
            log.exception("onboarding: unique violation")
            if conn:
                conn.rollback()
            return error("Some of these details are already linked to another driver.", 409)
        except psycopg2.OperationalError:
            log.exception("onboarding: database connection failed")
            return error("Could not reach the database right now. Please try again.", 503)
        except Exception:
            log.exception("onboarding: unexpected failure")
            if conn:
                conn.rollback()
            return error("Something went wrong. Please try again.", 500)
        finally:
            if conn:
                conn.close()

    return wrapper


def driver_required(fn):
    @wraps(fn)
    @session_required
    def wrapper(*args, **kwargs):
        if g.session_user.get("user_type") != "driver":
            return error("Only driver accounts can use onboarding.", 403)
        return fn(*args, **kwargs)

    return wrapper


def onboarding_user():
    user = g.session_user
    return int(user["user_id"]), str(user.get("email") or "")


def onboarding_rate_limited(bucket, user_id, limit):
    try:
        r = get_redis()
    except ConfigError:
        return False
    key = f"onboarding:rl:{bucket}:{user_id}:{int(time.time() // 60)}"
    try:
        count = r.incr(key)
        if count == 1:
            r.expire(key, 90)
        return count > limit
    except Exception:
        return False


def onboarding_fernet():
    key = os.getenv("AADHAAR_ENC_KEY")
    if not key:
        raise ConfigError("AADHAAR_ENC_KEY is not configured.")
    try:
        return Fernet(key.encode())
    except (ValueError, TypeError):
        raise ConfigError("AADHAAR_ENC_KEY is invalid.")


def encrypt_aadhaar(digits):
    return onboarding_fernet().encrypt(digits.encode()).decode()


def aadhaar_error(digits):
    if len(digits) != 12:
        return "Aadhaar number must be 12 digits"
    if digits[0] in "01":
        return "Aadhaar number cannot start with 0 or 1"
    if not verhoeff_valid(digits):
        return "This Aadhaar number is not valid"
    return ""


def fetch_onboarding(cur, user_id):
    cur.execute("SELECT * FROM driver_onboarding WHERE user_id = %s", (user_id,))
    row = cur.fetchone()
    if not row:
        return None
    return dict(zip([c[0] for c in cur.description], row))


def fetch_documents(cur, user_id):
    cur.execute(
        """
        SELECT doc_type, file_name, content_type, size_bytes, status, review_note, uploaded_at
        FROM driver_documents WHERE user_id = %s
        """,
        (user_id,),
    )
    docs = {}
    for doc_type, name, content_type, size, status, note, uploaded_at in cur.fetchall():
        docs[doc_type] = serialize_document(name, content_type, size, status, note, uploaded_at)
    return docs


def serialize_document(name, content_type, size, status, note, uploaded_at):
    return {
        "name": name,
        "contentType": content_type,
        "size": size,
        "status": status,
        "reviewNote": note or "",
        "uploadedAt": uploaded_at.isoformat() if uploaded_at else None,
    }


def save_onboarding(cur, user_id, email, fields):
    cur.execute(
        "INSERT INTO driver_onboarding (user_id, email) VALUES (%s, %s) ON CONFLICT (user_id) DO NOTHING",
        (user_id, email),
    )
    cols = [c for c in fields if c in ONBOARDING_WRITABLE]
    if not cols:
        return
    sets = ", ".join(f"{c} = %s" for c in cols)
    cur.execute(
        f"UPDATE driver_onboarding SET {sets}, updated_at = NOW() WHERE user_id = %s",
        [fields[c] for c in cols] + [user_id],
    )


def onboarding_locked(row):
    return bool(row) and row.get("status") in ONBOARDING_LOCKED_STATUSES


def reopen_fields(row):
    if row and row.get("status") == "rejected":
        return {"status": "in_progress", "current_step": 0}
    return {}


def base_step(row):
    if not row or row.get("status") == "rejected":
        return 0
    return int(row.get("current_step") or 0)


def serialize_onboarding(row, docs):
    def text(key):
        return row.get(key) or ""

    def flag(key):
        return bool(row.get(key))

    status = row.get("status") or "in_progress"
    step = max(0, min(int(row.get("current_step") or 0), 3))
    if status in ONBOARDING_LOCKED_STATUSES or status == "rejected":
        step = 3
    dob = row.get("dob")
    return {
        "ok": True,
        "status": status,
        "current_step": step,
        "completed": {
            "account": flag("account_completed"),
            "documents": flag("documents_completed"),
            "background": flag("background_completed"),
        },
        "account": {
            "fullName": text("full_name"),
            "email": text("email"),
            "phone": text("phone"),
            "city": text("city"),
            "referral": text("referral"),
            "vehicleType": text("vehicle_type"),
            "vehicleModel": text("vehicle_model"),
            "plate": text("plate"),
            "terms": flag("terms_accepted"),
        },
        "documents": docs,
        "background": {
            "dob": dob.isoformat() if dob else "",
            "licenseNumber": text("license_number"),
            "issuingState": text("issuing_state"),
            "consentCheck": flag("consent_check"),
            "consentRights": flag("consent_rights"),
            "consentElectronic": flag("consent_electronic"),
            "signature": text("signature"),
            "aadhaarSaved": bool(row.get("aadhaar_enc")),
            "aadhaarLast4": text("aadhaar_last4"),
        },
        "activation": {
            "trainingWatched": flag("training_watched"),
            "appDownloaded": flag("app_downloaded"),
        },
        "reviewNote": text("review_note"),
        "submittedAt": row["submitted_at"].isoformat() if row.get("submitted_at") else None,
        "updatedAt": row["updated_at"].isoformat() if row.get("updated_at") else None,
    }


def draft_text(d, key, limit):
    return " ".join(str(d.get(key) or "").split())[:limit]


def sanitize_account_draft(d):
    out = {}
    if "fullName" in d:
        out["full_name"] = draft_text(d, "fullName", 60)
    if "email" in d:
        out["email"] = str(d.get("email") or "").strip().lower()[:254]
    if "phone" in d:
        out["phone"] = re.sub(r"\D", "", str(d.get("phone") or ""))[:10]
    if "city" in d:
        city = str(d.get("city") or "")
        out["city"] = city if city in ONBOARDING_CITIES else ""
    if "referral" in d:
        out["referral"] = re.sub(r"[^A-Z0-9]", "", str(d.get("referral") or "").upper())[:12]
    if "vehicleType" in d:
        out["vehicle_type"] = str(d.get("vehicleType") or "").strip()[:40]
    if "vehicleModel" in d:
        out["vehicle_model"] = draft_text(d, "vehicleModel", 40)
    if "plate" in d:
        out["plate"] = re.sub(r"[^A-Z0-9 -]", "", str(d.get("plate") or "").upper())[:13]
    if "terms" in d:
        out["terms_accepted"] = d.get("terms") is True
    return out


def sanitize_background_draft(d):
    out = {}
    digits = re.sub(r"\D", "", str(d.get("aadhaar") or ""))
    if len(digits) == 12 and not aadhaar_error(digits):
        out["aadhaar_enc"] = encrypt_aadhaar(digits)
        out["aadhaar_last4"] = digits[-4:]
    if "dob" in d:
        try:
            out["dob"] = date.fromisoformat(str(d.get("dob") or ""))
        except ValueError:
            out["dob"] = None
    if "licenseNumber" in d:
        out["license_number"] = re.sub(r"[^A-Z0-9 -]", "", str(d.get("licenseNumber") or "").upper())[:20]
    if "issuingState" in d:
        state = str(d.get("issuingState") or "")
        out["issuing_state"] = state if state in ONBOARDING_STATES else ""
    if "consentCheck" in d:
        out["consent_check"] = d.get("consentCheck") is True
    if "consentRights" in d:
        out["consent_rights"] = d.get("consentRights") is True
    if "consentElectronic" in d:
        out["consent_electronic"] = d.get("consentElectronic") is True
    if "signature" in d:
        out["signature"] = draft_text(d, "signature", 60)
    return out


def validate_account_payload(d, type_ids):
    e = {}
    clean = {}

    name = " ".join(str(d.get("fullName") or "").split())
    if not name:
        e["fullName"] = "Full name is required"
    elif len(name) < 3:
        e["fullName"] = "Enter at least 3 characters"
    elif len(name) > 60:
        e["fullName"] = "Name can have at most 60 characters"
    elif not ONBOARDING_NAME_RE.match(name):
        e["fullName"] = "Use only letters, spaces, dots, hyphens and apostrophes"
    elif len(name.split(" ")) < 2:
        e["fullName"] = "Enter your first and last name"
    clean["full_name"] = name

    email = str(d.get("email") or "").strip().lower()
    if not email:
        e["email"] = "Email address is required"
    elif len(email) > 254 or not EMAIL_RE.match(email):
        e["email"] = "Enter a valid email address"
    clean["email"] = email

    phone = re.sub(r"\D", "", str(d.get("phone") or ""))
    if not phone:
        e["phone"] = "Mobile number is required"
    elif not ONBOARDING_PHONE_RE.match(phone):
        e["phone"] = "Enter a valid 10-digit mobile number starting with 6, 7, 8 or 9"
    clean["phone"] = phone

    city = str(d.get("city") or "")
    if not city or city not in ONBOARDING_CITIES:
        e["city"] = "Select the city you will drive in"
    clean["city"] = city

    referral = re.sub(r"[^A-Z0-9]", "", str(d.get("referral") or "").upper())
    if referral and not ONBOARDING_REFERRAL_RE.match(referral):
        e["referral"] = "Referral code must be 4 to 12 letters or numbers"
    clean["referral"] = referral

    vehicle_type = str(d.get("vehicleType") or "").strip()
    if not vehicle_type or vehicle_type not in type_ids:
        e["vehicleType"] = "Choose how you want to earn"
    clean["vehicle_type"] = vehicle_type

    model = " ".join(str(d.get("vehicleModel") or "").split())
    if not model:
        e["vehicleModel"] = "Vehicle make and model is required"
    elif len(model) < 3:
        e["vehicleModel"] = "Enter at least 3 characters"
    elif len(model) > 40:
        e["vehicleModel"] = "Use at most 40 characters"
    elif not ONBOARDING_MODEL_RE.match(model):
        e["vehicleModel"] = "Remove special characters"
    clean["vehicle_model"] = model

    plate = re.sub(r"[\s-]", "", str(d.get("plate") or "").upper())
    if not plate:
        e["plate"] = "Vehicle number is required"
    elif not ONBOARDING_PLATE_RE.match(plate) and not ONBOARDING_BH_RE.match(plate):
        e["plate"] = "Enter a valid number, for example KA01AB1234"
    clean["plate"] = plate

    if d.get("terms") is not True:
        e["terms"] = "You must accept the terms to continue"
    clean["terms_accepted"] = d.get("terms") is True
    return e, clean


def validate_background_payload(d, row):
    e = {}
    clean = {}

    digits = re.sub(r"\D", "", str(d.get("aadhaar") or ""))
    if digits:
        problem = aadhaar_error(digits)
        if problem:
            e["aadhaar"] = problem
        else:
            clean["aadhaar_enc"] = encrypt_aadhaar(digits)
            clean["aadhaar_last4"] = digits[-4:]
    elif not row.get("aadhaar_enc"):
        e["aadhaar"] = "Aadhaar number is required"

    raw_dob = str(d.get("dob") or "")
    if not raw_dob:
        e["dob"] = "Date of birth is required"
    else:
        try:
            dob = date.fromisoformat(raw_dob)
        except ValueError:
            dob = None
            e["dob"] = "Enter a valid date"
        if dob is not None:
            if dob > onboarding_years_ago(18):
                e["dob"] = "You must be at least 18 years old"
            elif dob < onboarding_years_ago(70):
                e["dob"] = "Drivers must be 70 years old or younger"
            else:
                clean["dob"] = dob

    licence = re.sub(r"[\s-]", "", str(d.get("licenseNumber") or "").upper())
    if not licence:
        e["licenseNumber"] = "Driving licence number is required"
    elif not ONBOARDING_DL_RE.match(licence):
        e["licenseNumber"] = "Enter a valid licence number, for example KA0120110012345"
    else:
        clean["license_number"] = licence

    state = str(d.get("issuingState") or "")
    if not state or state not in ONBOARDING_STATES:
        e["issuingState"] = "Select the issuing state"
    else:
        clean["issuing_state"] = state

    if d.get("consentCheck") is not True:
        e["consentCheck"] = "Authorisation is required to continue"
    if d.get("consentRights") is not True:
        e["consentRights"] = "Please confirm you have read the disclosure"
    if d.get("consentElectronic") is not True:
        e["consentElectronic"] = "Electronic consent is required"
    clean["consent_check"] = d.get("consentCheck") is True
    clean["consent_rights"] = d.get("consentRights") is True
    clean["consent_electronic"] = d.get("consentElectronic") is True

    signature = " ".join(str(d.get("signature") or "").split())
    if not signature:
        e["signature"] = "Type your full legal name to sign"
    elif normalize_person_name(signature) != normalize_person_name(row.get("full_name")):
        e["signature"] = "Signature must match the name entered in Step 1"
    else:
        clean["signature"] = signature
    return e, clean


def sniff_document_type(data):
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    return ""


def clean_upload_name(name, content_type):
    base = os.path.basename(str(name or "")).strip()
    base = re.sub(r"[^A-Za-z0-9._ \-()]", "", base)[:120].strip()
    if base:
        return base
    return {"image/jpeg": "document.jpg", "image/png": "document.png", "application/pdf": "document.pdf"}[content_type]


def field_errors_response(message, fields):
    log.warning("onboarding validation: %s %s", message, list(fields))
    return jsonify({"ok": False, "error": message, "fields": fields}), 422


@app.get("/api/driver/onboarding/status")
@driver_required
@onboarding_endpoint
def onboarding_status(conn):
    uid, _ = onboarding_user()
    with conn.cursor() as cur:
        row = fetch_onboarding(cur, uid)
        docs = fetch_documents(cur, uid)
    if row is None:
        row = {"status": "in_progress", "current_step": 0, "email": str(g.session_user.get("email") or "")}
    resp = jsonify(serialize_onboarding(row, docs))
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.patch("/api/driver/onboarding/draft")
@driver_required
@onboarding_endpoint
def onboarding_save_draft(conn):
    uid, email = onboarding_user()
    if onboarding_rate_limited("draft", uid, ONBOARDING_DRAFT_LIMIT):
        return error("Too many save requests. Please slow down.", 429)
    body = request.get_json(silent=True) or {}
    step = body.get("step")
    payload = body.get("data")
    if not isinstance(payload, dict):
        return error("Nothing to save.")
    if step == 0:
        fields = sanitize_account_draft(payload)
    elif step == 2:
        fields = sanitize_background_draft(payload)
    else:
        return error("Nothing to save for this step.")
    if not fields:
        return jsonify({"ok": True, "saved_at": datetime.now(timezone.utc).isoformat()})
    with conn.cursor() as cur:
        row = fetch_onboarding(cur, uid)
        if onboarding_locked(row):
            return error("Your application is already under review.", 409)
        save_onboarding(cur, uid, email, {**reopen_fields(row), **fields})
    conn.commit()
    return jsonify({"ok": True, "saved_at": datetime.now(timezone.utc).isoformat()})


@app.put("/api/driver/onboarding/account")
@driver_required
@onboarding_endpoint
def onboarding_save_account(conn):
    uid, email = onboarding_user()
    data = request.get_json(silent=True) or {}
    with conn.cursor() as cur:
        row = fetch_onboarding(cur, uid)
    if onboarding_locked(row):
        return error("Your application is already under review.", 409)
    try:
        type_ids = {r["slug"] for r in load_ride_types()}
    except Exception:
        log.exception("onboarding: could not load ride types")
        return error("Could not verify vehicle types right now. Please try again.", 502)
    errors, clean = validate_account_payload(data, type_ids)
    if errors:
        return field_errors_response("Please fix the highlighted fields.", errors)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT 1 FROM driver_onboarding WHERE plate = %s AND user_id <> %s AND status <> 'rejected' LIMIT 1",
            (clean["plate"], uid),
        )
        if cur.fetchone():
            return field_errors_response(
                "Please fix the highlighted fields.",
                {"plate": "This vehicle number is already registered with another driver"},
            )
        save_onboarding(
            cur, uid, email,
            {**reopen_fields(row), **clean, "account_completed": True, "current_step": max(base_step(row), 1)},
        )
    conn.commit()
    return jsonify({"ok": True, "current_step": max(base_step(row), 1)})


@app.post("/api/driver/onboarding/documents/<doc_type>")
@driver_required
@onboarding_endpoint
def onboarding_upload_document(conn, doc_type):
    if doc_type not in ONBOARDING_DOC_TYPES:
        return error("Unknown document type.", 404)
    uid, email = onboarding_user()
    if onboarding_rate_limited("upload", uid, ONBOARDING_UPLOAD_LIMIT):
        return error("Too many uploads. Please wait a moment.", 429)
    if request.content_length and request.content_length > ONBOARDING_MAX_FILE_BYTES + 512 * 1024:
        return error("File must be 5 MB or smaller.", 413)
    upload = request.files.get("file")
    if upload is None:
        return error("Choose a file to upload.")
    data = upload.read(ONBOARDING_MAX_FILE_BYTES + 1)
    if not data:
        return error("This file is empty.")
    if len(data) > ONBOARDING_MAX_FILE_BYTES:
        return error("File must be 5 MB or smaller.", 413)
    content_type = sniff_document_type(data)
    if not content_type:
        return error("Only JPG, PNG or PDF files are allowed.", 415)
    file_name = clean_upload_name(upload.filename, content_type)

    with conn.cursor() as cur:
        row = fetch_onboarding(cur, uid)
        if not row or not row.get("account_completed"):
            return error("Complete your account and vehicle details first.", 409)
        if onboarding_locked(row):
            return error("Your application is already under review.", 409)
        cur.execute(
            """
            INSERT INTO driver_documents (user_id, doc_type, file_name, content_type, size_bytes, content)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (user_id, doc_type) DO UPDATE SET
                file_name = EXCLUDED.file_name,
                content_type = EXCLUDED.content_type,
                size_bytes = EXCLUDED.size_bytes,
                content = EXCLUDED.content,
                status = 'uploaded',
                review_note = NULL,
                uploaded_at = NOW()
            RETURNING uploaded_at
            """,
            (uid, doc_type, file_name, content_type, len(data), psycopg2.Binary(data)),
        )
        uploaded_at = cur.fetchone()[0]
        reopen = reopen_fields(row)
        if reopen:
            save_onboarding(cur, uid, email, reopen)
    conn.commit()
    return jsonify(
        {
            "ok": True,
            "document": serialize_document(file_name, content_type, len(data), "uploaded", None, uploaded_at),
        }
    )


@app.delete("/api/driver/onboarding/documents/<doc_type>")
@driver_required
@onboarding_endpoint
def onboarding_delete_document(conn, doc_type):
    if doc_type not in ONBOARDING_DOC_TYPES:
        return error("Unknown document type.", 404)
    uid, email = onboarding_user()
    with conn.cursor() as cur:
        row = fetch_onboarding(cur, uid)
        if onboarding_locked(row):
            return error("Your application is already under review.", 409)
        cur.execute("DELETE FROM driver_documents WHERE user_id = %s AND doc_type = %s", (uid, doc_type))
        if row and row.get("documents_completed"):
            save_onboarding(
                cur, uid, email,
                {"documents_completed": False, "current_step": min(int(row.get("current_step") or 0), 1)},
            )
    conn.commit()
    return jsonify({"ok": True})


@app.post("/api/driver/onboarding/complete-documents")
@driver_required
@onboarding_endpoint
def onboarding_complete_documents(conn):
    uid, email = onboarding_user()
    with conn.cursor() as cur:
        row = fetch_onboarding(cur, uid)
        if not row or not row.get("account_completed"):
            return error("Complete your account and vehicle details first.", 409)
        if onboarding_locked(row):
            return error("Your application is already under review.", 409)
        cur.execute("SELECT doc_type, status FROM driver_documents WHERE user_id = %s", (uid,))
        have = {doc_type: status for doc_type, status in cur.fetchall()}
        missing = {t: "This document is required" for t in ONBOARDING_DOC_TYPES if t not in have}
        if missing:
            return field_errors_response("Upload all required documents to continue.", missing)
        rejected = {t: "Replace this rejected document" for t, s in have.items() if s == "rejected"}
        if rejected:
            return field_errors_response("Replace the rejected documents to continue.", rejected)
        save_onboarding(
            cur, uid, email,
            {**reopen_fields(row), "documents_completed": True, "current_step": max(base_step(row), 2)},
        )
    conn.commit()
    return jsonify({"ok": True, "current_step": max(base_step(row), 2)})


@app.put("/api/driver/onboarding/background")
@driver_required
@onboarding_endpoint
def onboarding_submit_background(conn):
    uid, email = onboarding_user()
    data = request.get_json(silent=True) or {}
    with conn.cursor() as cur:
        row = fetch_onboarding(cur, uid)
        if not row or not row.get("account_completed") or not row.get("documents_completed"):
            return error("Complete the previous steps first.", 409)
        if onboarding_locked(row):
            return error("Your application is already under review.", 409)
        errors, clean = validate_background_payload(data, row)
        if errors:
            return field_errors_response("Please fix the highlighted fields.", errors)
        cur.execute(
            """
            SELECT 1 FROM driver_onboarding
            WHERE license_number = %s AND user_id <> %s AND status <> 'rejected' LIMIT 1
            """,
            (clean["license_number"], uid),
        )
        if cur.fetchone():
            return field_errors_response(
                "Please fix the highlighted fields.",
                {"licenseNumber": "This licence number is already linked to another driver"},
            )
        now = datetime.now(timezone.utc)
        save_onboarding(
            cur, uid, email,
            {
                **clean,
                "background_completed": True,
                "status": "under_review",
                "current_step": 3,
                "submitted_at": now,
                "consented_at": now,
                "consent_ip": client_ip() or request.remote_addr or "",
                "review_note": None,
                "reviewed_at": None,
            },
        )
    conn.commit()
    return jsonify({"ok": True, "status": "under_review", "current_step": 3})


@app.patch("/api/driver/onboarding/activation")
@driver_required
@onboarding_endpoint
def onboarding_save_activation(conn):
    uid, email = onboarding_user()
    data = request.get_json(silent=True) or {}
    fields = {}
    if "trainingWatched" in data:
        fields["training_watched"] = data.get("trainingWatched") is True
    if "appDownloaded" in data:
        fields["app_downloaded"] = data.get("appDownloaded") is True
    if not fields:
        return error("Nothing to save.")
    with conn.cursor() as cur:
        row = fetch_onboarding(cur, uid)
        if not row or not row.get("background_completed"):
            return error("Submit your background check first.", 409)
        save_onboarding(cur, uid, email, fields)
    conn.commit()
    return jsonify({"ok": True})


def onboarding_admin_allowed():
    return g.session_user.get("user_type") == "admin" #change to rider/driver when running

BG_CHECK_PROVIDER = "internal"
BG_CHECK_STATUS = "clear"   # allowed: submitted, in_review, clear, consider, failed


def license_hash(value):
    key = os.getenv("LICENSE_HASH_KEY") or os.getenv("AADHAAR_ENC_KEY") or ""
    return hmac.new(key.encode(), value.encode(), hashlib.sha256).hexdigest()


def update_or_insert(cur, table, key_col, key_val, cols):
    """UPDATE the row for key_val; if none exists, INSERT it."""
    sets = ", ".join(f"{c} = %s" for c in cols)
    cur.execute(
        f"UPDATE {table} SET {sets}, updated_at = NOW() WHERE {key_col} = %s",
        list(cols.values()) + [key_val],
    )
    if cur.rowcount == 0:
        names = [key_col] + list(cols)
        cur.execute(
            f"INSERT INTO {table} ({', '.join(names)}, created_at, updated_at) "
            f"VALUES ({', '.join(['%s'] * len(names))}, NOW(), NOW())",
            [key_val] + list(cols.values()),
        )


def ensure_driver_application(cur, uid, row):
    """Create or update the driver_applications row and return its id."""
    now = datetime.now(timezone.utc)
    cur.execute(
        """
        INSERT INTO driver_applications
            (user_id, current_step, status,
             step1_completed_at, step2_completed_at, step3_completed_at, approved_at,
             checklist_profile_done, checklist_video_watched, checklist_app_downloaded,
             created_at, updated_at)
        VALUES (%s, 4, 'approved', %s, %s, %s, %s, %s, %s, %s, NOW(), NOW())
        ON CONFLICT (user_id) DO UPDATE SET
            current_step = 4,
            status = 'approved',
            approved_at = EXCLUDED.approved_at,
            rejected_reason = NULL,
            step1_completed_at = COALESCE(driver_applications.step1_completed_at, EXCLUDED.step1_completed_at),
            step2_completed_at = COALESCE(driver_applications.step2_completed_at, EXCLUDED.step2_completed_at),
            step3_completed_at = COALESCE(driver_applications.step3_completed_at, EXCLUDED.step3_completed_at),
            updated_at = NOW()
        RETURNING id
        """,
        (
            uid, now, now, now, now,
            bool(row.get("account_completed")),
            bool(row.get("training_watched")),
            bool(row.get("app_downloaded")),
        ),
    )
    return cur.fetchone()[0]


def push_approved_driver_data(cur, uid):
    row = fetch_onboarding(cur, uid)
    if not row:
        raise ValueError(f"no onboarding row for user {uid}")

    app_id = ensure_driver_application(cur, uid, row)

    # 1) driver_profile (keyed by user_id)
    update_or_insert(cur, "driver_profile", "user_id", uid, {
        "full_name": row.get("full_name") or "",
        "email": row.get("email"),
        "phone": row.get("phone"),
        "city": row.get("city"),
        "referral_code": row.get("referral") or None,
        "ride_type": row.get("vehicle_type"),
        "approved_at": datetime.now(timezone.utc),
    })

    # 2) driver_vehicles (keyed by driver_applications.id)
    update_or_insert(cur, "driver_vehicles", "application_id", app_id, {
        "make_model": row.get("vehicle_model") or "",
        "license_plate": row.get("plate") or "",
    })

    # 3) driver_background_checks (keyed by driver_applications.id)
    lic = row.get("license_number") or ""
    update_or_insert(cur, "driver_background_checks", "application_id", app_id, {
        "provider": BG_CHECK_PROVIDER,
        "aadhaar_last4": row.get("aadhaar_last4"),
        "date_of_birth": row.get("dob"),
        "license_number_last4": lic[-4:] if lic else None,
        "license_number_hash": license_hash(lic) if lic else None,
        "license_state": row.get("issuing_state") or "",
        "consent_background_check": bool(row.get("consent_check")),
        "consent_fcra_disclosure": bool(row.get("consent_rights")),
        "consent_electronic": bool(row.get("consent_electronic")),
        "signature_name": row.get("signature") or "",
        "signed_at": row.get("consented_at") or datetime.now(timezone.utc),
        "signed_ip": row.get("consent_ip"),
        "status": BG_CHECK_STATUS,
        "submitted_at": row.get("submitted_at") or datetime.now(timezone.utc),
        "completed_at": datetime.now(timezone.utc),
    })
    
    # 4) driver_documents: link vehicle documents to the new vehicle row
    cur.execute("SELECT id FROM driver_vehicles WHERE application_id = %s", (app_id,))
    vehicle = cur.fetchone()
    if vehicle:
        cur.execute(
            """
            UPDATE driver_documents SET vehicle_id = %s
            WHERE user_id = %s AND doc_type IN ('insurance', 'rc', 'puc')
            """,
            (vehicle[0], uid),
        )
@app.post("/api/driver/onboarding/admin/review")
@session_required
@onboarding_endpoint
def onboarding_admin_review(conn):
    # if not onboarding_admin_allowed():
    #     return error("Not allowed.", 403)
    data = request.get_json(silent=True) or {}
    try:
        target = int(data.get("user_id"))
    except (TypeError, ValueError):
        return error("A valid user_id is required.")
    decision = str(data.get("decision") or "").strip().lower()
    if decision not in ("approved", "rejected"):
        return error("decision must be 'approved' or 'rejected'.")
    note = str(data.get("note") or "").strip()[:500] or None
    if decision == "rejected" and not note:
        return error("A note is required when rejecting an application.")
    with conn.cursor() as cur:
        if decision == "approved":
            cur.execute(
                """
                UPDATE driver_onboarding
                SET status = 'approved', review_note = %s, reviewed_at = NOW(), updated_at = NOW()
                WHERE user_id = %s AND status = 'under_review' RETURNING user_id
                """,
                (note, target),
            )
        else:
            cur.execute(
                """
                UPDATE driver_onboarding
                SET status = 'rejected', review_note = %s, reviewed_at = NOW(), updated_at = NOW(),
                    documents_completed = FALSE, background_completed = FALSE
                WHERE user_id = %s AND status = 'under_review' RETURNING user_id
                """,
                (note, target),
            )
        if not cur.fetchone():
            return error("No application under review for that user.", 404)
        cur.execute(
            "UPDATE driver_documents SET status = %s, review_note = %s WHERE user_id = %s",
            ("verified" if decision == "approved" else "rejected", note, target),
        )
        if decision == "approved":
            push_approved_driver_data(cur, target)
    conn.commit()
    return jsonify({"ok": True, "status": decision})


@app.get("/api/driver/onboarding/admin/<int:target>/documents/<doc_type>")
@session_required
@onboarding_endpoint
def onboarding_admin_document(conn, target, doc_type):
    if not onboarding_admin_allowed():
        return error("Not allowed.", 403)
    if doc_type not in ONBOARDING_DOC_TYPES:
        return error("Unknown document type.", 404)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT content, content_type, file_name FROM driver_documents WHERE user_id = %s AND doc_type = %s",
            (target, doc_type),
        )
        row = cur.fetchone()
    if not row:
        return error("Document not found.", 404)
    content, content_type, file_name = row
    return Response(
        bytes(content),
        mimetype=content_type,
        headers={"Content-Disposition": f'inline; filename="{file_name}"', "Cache-Control": "no-store"},
    )
# ---------------------------------------------------------------------------
# Driver header: profile, rating, online status, notifications, logout
# ---------------------------------------------------------------------------
@app.get("/api/driver/header")
@driver_only
def driver_header(conn, uid):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT u.username, u.email,
                   p.full_name, p.avatar_url, p.city,
                   COALESCE(ds.status, 'offline'),
                   st.rating, st.rated_trips,
                   ob.status,
                   (SELECT COUNT(*) FROM notifications n
                     WHERE n.user_id = u.id AND n.read_at IS NULL AND n.dismissed_at IS NULL)
            FROM app_users u
            LEFT JOIN driver_profile p ON p.user_id = u.id
            LEFT JOIN driver_state ds ON ds.driver_id = u.id
            LEFT JOIN driver_stats st ON st.driver_id = u.id
            LEFT JOIN driver_onboarding ob ON ob.user_id = u.id
            WHERE u.id = %s
            """,
            (uid,),
        )
        row = cur.fetchone()
    if not row:
        return error("Driver not found.", 404)
    (username, email, full_name, avatar_url, city, status,
     rating, rated_trips, onboarding_status, unread) = row
    resp = jsonify(
        {
            "ok": True,
            "name": (full_name or username or "").strip(),
            "email": email,
            "city": city or "",
            "avatar_url": avatar_url or "",
            "status": status,  # offline | online | on_trip
            "can_go_online": onboarding_status == "approved",
            "rating": float(rating) if rating is not None else None,
            "rated_trips": int(rated_trips or 0),
            "unread_notifications": int(unread or 0),
        }
    )
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/driver/status")
@driver_only
def driver_set_status(conn, uid):
    data = body_dict()
    if not isinstance(data.get("online"), bool):
        return error("'online' must be true or false.")
    want_online = data["online"]
    coords = valid_coords(data.get("lat"), data.get("lng")) if data.get("lat") is not None else None
    lat, lng = coords if coords else (None, None)

    with conn.cursor() as cur:
        cur.execute("SELECT status FROM driver_onboarding WHERE user_id = %s", (uid,))
        ob = cur.fetchone()
        if want_online and (not ob or ob[0] != "approved"):
            return error("Your application has not been approved yet.", 403)

        cur.execute(
            "INSERT INTO driver_state (driver_id) VALUES (%s) ON CONFLICT (driver_id) DO NOTHING",
            (uid,),
        )
        cur.execute("SELECT status, lat, lng FROM driver_state WHERE driver_id = %s FOR UPDATE", (uid,))
        current, last_lat, last_lng = cur.fetchone()

        if current == "on_trip":
            conn.rollback()
            if want_online:
                return jsonify({"ok": True, "status": "on_trip"})
            return error("Finish your current trip before going offline.", 409)

        if want_online and driver_due(cur, uid) > DRIVER_MAX_DUES:
            conn.rollback()
            return error("Please pay your pending commission dues to go online.", 403)

        new_status = "online" if want_online else "offline"
        cur.execute(
            """
            UPDATE driver_state
            SET status = %s, lat = COALESCE(%s, lat), lng = COALESCE(%s, lng),
                last_seen = NOW(), updated_at = NOW()
            WHERE driver_id = %s
            """,
            (new_status, lat, lng, uid),
        )
        if want_online:
            cur.execute(
                """
                INSERT INTO driver_online_sessions (driver_id) VALUES (%s)
                ON CONFLICT (driver_id) WHERE ended_at IS NULL DO NOTHING
                """,
                (uid,),
            )
        else:
            cur.execute(
                "UPDATE driver_online_sessions SET ended_at = NOW() WHERE driver_id = %s AND ended_at IS NULL",
                (uid,),
            )
        cur.execute("SELECT ride_type FROM driver_profile WHERE user_id = %s", (uid,))
        prof = cur.fetchone()
    conn.commit()

    # Best effort: add/remove the driver from the surge supply index
    ride_type = prof[0] if prof else None
    pos = (lat, lng) if lat is not None else (last_lat, last_lng)
    if ride_type and pos[0] is not None:
        try:
            record_driver_heartbeat(get_redis(), str(uid), ride_type, pos[0], pos[1], available=want_online)
        except Exception:
            log.exception("driver_set_status: supply heartbeat skipped")

    return jsonify({"ok": True, "status": new_status})


@app.get("/api/driver/notifications")
@driver_only
def driver_notifications(conn, uid):
    try:
        limit = max(1, min(int(request.args.get("limit") or 20), 50))
    except ValueError:
        limit = 20
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, kind, title, body, read_at, created_at
            FROM notifications
            WHERE user_id = %s AND dismissed_at IS NULL
            ORDER BY created_at DESC LIMIT %s
            """,
            (uid, limit),
        )
        items = [
            {
                "id": r[0], "kind": r[1], "title": r[2], "body": r[3],
                "read": r[4] is not None, "created_at": r[5].isoformat(),
            }
            for r in cur.fetchall()
        ]
    return jsonify({"ok": True, "notifications": items})


@app.post("/api/driver/notifications/read")
@driver_only
def driver_notifications_read(conn, uid):
    data = body_dict()
    ids = data.get("ids")
    with conn.cursor() as cur:
        if isinstance(ids, list) and ids:
            clean = [int(i) for i in ids if str(i).isdigit()]
            cur.execute(
                "UPDATE notifications SET read_at = NOW() WHERE user_id = %s AND read_at IS NULL AND id = ANY(%s)",
                (uid, clean),
            )
        else:
            cur.execute(
                "UPDATE notifications SET read_at = NOW() WHERE user_id = %s AND read_at IS NULL",
                (uid,),
            )
    conn.commit()
    return jsonify({"ok": True})


@app.post("/api/auth/logout")
@session_required
def logout():
    try:
        get_redis().delete(session_key(g.session_token))
    except Exception:
        log.exception("logout: could not delete session")
    return jsonify({"ok": True})
STATEMENT_AUTO_SETTLE_DAYS = int(os.getenv("STATEMENT_AUTO_SETTLE_DAYS") or "2")
STATEMENT_WEEKS_BACK = 52


def parse_iso_date(raw):
    try:
        return date.fromisoformat(str(raw or "").strip())
    except ValueError:
        return None


def monday_of(d):
    return d - timedelta(days=d.weekday())


def week_label(ws):
    we = ws + timedelta(days=6)
    return f"{ws:%d %b} – {we:%d %b %Y}"


def week_bounds(ws):
    start = datetime(ws.year, ws.month, ws.day, tzinfo=IST)
    return start, start + timedelta(days=7)


def blank_week():
    return {
        "trips": 0, "fares": Decimal(0), "tips": Decimal(0), "surge": Decimal(0),
        "tolls": Decimal(0), "fees": Decimal(0), "bonus": Decimal(0),
    }


def finalize_week(w):
    promos = w["surge"] + w["bonus"]
    gross = w["fares"] + w["tips"] + promos + w["tolls"]
    return {
        "trips": int(w["trips"]),
        "fares": money(w["fares"]),
        "tips": money(w["tips"]),
        "promos": money(promos),
        "tolls": money(w["tolls"]),
        "gross": money(gross),
        "fees": money(w["fees"]),
        "net": money(gross - w["fees"]),
    }


def weekly_aggregates(cur, uid, d_from, d_to):
    out = {}
    cur.execute(
        """
        SELECT date_trunc('week', completed_at AT TIME ZONE 'Asia/Kolkata')::date,
               COUNT(*),
               COALESCE(SUM(CASE WHEN commission_rate IS NULL THEN base_fare + distance_time_fare
                                 ELSE rider_total - surge_amount - toll END), 0),
               COALESCE(SUM(tip), 0),
               COALESCE(SUM(surge_amount), 0),
               COALESCE(SUM(toll), 0),
               COALESCE(SUM(CASE WHEN commission_rate IS NULL THEN service_fee
                                 ELSE rider_total + tip - driver_payout END), 0)
        FROM trips
        WHERE driver_id = %s AND status = 'completed'
          AND (completed_at AT TIME ZONE 'Asia/Kolkata') >= %s
          AND (completed_at AT TIME ZONE 'Asia/Kolkata') < %s
        GROUP BY 1
        """,
        (uid, d_from, d_to),
    )
    for ws, trips, fares, tips, surge, tolls, fees in cur.fetchall():
        w = blank_week()
        w.update(trips=trips, fares=fares, tips=tips, surge=surge, tolls=tolls, fees=fees)
        out[ws] = w
    cur.execute(
        """
        SELECT date_trunc('week', created_at AT TIME ZONE 'Asia/Kolkata')::date,
               COALESCE(SUM(amount), 0)
        FROM wallet_ledger
        WHERE driver_id = %s AND entry_type = 'bonus'
          AND (created_at AT TIME ZONE 'Asia/Kolkata') >= %s
          AND (created_at AT TIME ZONE 'Asia/Kolkata') < %s
        GROUP BY 1
        """,
        (uid, d_from, d_to),
    )
    for ws, bonus in cur.fetchall():
        out.setdefault(ws, blank_week())["bonus"] = bonus
    return out


def online_seconds_by_week(cur, uid, week_starts):
    if not week_starts:
        return {}
    cur.execute(
        """
        SELECT d.ws,
               COALESCE(SUM(CASE WHEN s.id IS NULL THEN 0 ELSE GREATEST(EXTRACT(EPOCH FROM (
                   LEAST(COALESCE(s.ended_at, NOW()), w.wend) - GREATEST(s.started_at, w.wstart))), 0) END), 0)
        FROM unnest(%s::date[]) AS d(ws)
        CROSS JOIN LATERAL (
            SELECT d.ws::timestamp AT TIME ZONE 'Asia/Kolkata' AS wstart,
                   (d.ws + 7)::timestamp AT TIME ZONE 'Asia/Kolkata' AS wend
        ) w
        LEFT JOIN driver_online_sessions s
               ON s.driver_id = %s AND s.started_at < w.wend AND COALESCE(s.ended_at, NOW()) > w.wstart
        GROUP BY d.ws
        """,
        (list(week_starts), uid),
    )
    return {r[0]: int(float(r[1] or 0)) for r in cur.fetchall()}


def weekly_payout_status(cur, uid, d_from, d_to):
    cur.execute(
        """
        SELECT period_start, status FROM payouts
        WHERE driver_id = %s AND kind = 'weekly' AND period_start >= %s AND period_start < %s
        ORDER BY created_at
        """,
        (uid, d_from, d_to),
    )
    return {r[0]: r[1] for r in cur.fetchall()}


def statement_status(ws, cur_ws, today, payout_status):
    if payout_status:
        return payout_status
    if ws >= cur_ws:
        return "processing"
    ended = ws + timedelta(days=7)
    return "paid" if (today - ended).days >= STATEMENT_AUTO_SETTLE_DAYS else "processing"


@app.get("/api/driver/earnings/summary")
@driver_only
def driver_earnings_summary(conn, uid):
    today = datetime.now(IST).date()
    cur_ws = monday_of(today)
    oldest = cur_ws - timedelta(weeks=STATEMENT_WEEKS_BACK)
    ws = monday_of(parse_iso_date(request.args.get("week_start")) or cur_ws)
    ws = max(oldest, min(ws, cur_ws))
    month_start = today.replace(day=1)
    month_end = (month_start + timedelta(days=32)).replace(day=1)

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT COALESCE(NULLIF(p.full_name, ''), u.username)
            FROM app_users u LEFT JOIN driver_profile p ON p.user_id = u.id
            WHERE u.id = %s
            """,
            (uid,),
        )
        row = cur.fetchone()
        driver_name = (row[0] if row else "") or "Driver"

        aggs = weekly_aggregates(cur, uid, oldest, cur_ws + timedelta(days=7))
        aggs.setdefault(cur_ws, blank_week())
        aggs.setdefault(ws, blank_week())

        selected = finalize_week(aggs[ws])
        current = finalize_week(aggs[cur_ws])
        secs = online_seconds_by_week(cur, uid, [ws]).get(ws, 0)
        statuses = weekly_payout_status(cur, uid, oldest, cur_ws + timedelta(days=7))
        sel_status = statement_status(ws, cur_ws, today, statuses.get(ws))

        cur.execute(
            """
            SELECT COALESCE(SUM(driver_payout), 0) FROM trips
            WHERE driver_id = %s AND status = 'completed'
              AND (completed_at AT TIME ZONE 'Asia/Kolkata') >= %s
              AND (completed_at AT TIME ZONE 'Asia/Kolkata') < %s
            """,
            (uid, month_start, month_end),
        )
        month_total = cur.fetchone()[0]
        cur.execute(
            """
            SELECT COALESCE(SUM(amount), 0) FROM wallet_ledger
            WHERE driver_id = %s AND entry_type = 'bonus'
              AND (created_at AT TIME ZONE 'Asia/Kolkata') >= %s
              AND (created_at AT TIME ZONE 'Asia/Kolkata') < %s
            """,
            (uid, month_start, month_end),
        )
        month_total += cur.fetchone()[0]
        month_statements = sum(
            1 for w in aggs
            if w.year == today.year and w.month == today.month
            and w + timedelta(days=6) < today and aggs[w]["trips"] > 0
        )

        cur.execute(
            """
            SELECT amount, fee, status, COALESCE(paid_at, created_at)
            FROM payouts WHERE driver_id = %s ORDER BY created_at DESC LIMIT 1
            """,
            (uid,),
        )
        last = cur.fetchone()

        cur.execute("SELECT COALESCE(SUM(amount), 0) FROM wallet_ledger WHERE driver_id = %s", (uid,))
        balance = Decimal(cur.fetchone()[0])

        cur.execute(
            """
            SELECT id, provider_name, last4, holder_name, ifsc FROM payout_methods
            WHERE driver_id = %s AND is_default AND is_active LIMIT 1
            """,
            (uid,),
        )
        method_row = cur.fetchone()

        cur.execute(
            "SELECT COUNT(*) FROM tax_documents WHERE driver_id = %s AND tax_year = %s",
            (uid, str(today.year)),
        )
        tax_docs = int(cur.fetchone()[0])

    method = payout_method_json(method_row) if method_row else None
    available = max(balance, Decimal(0))
    fee = (available * INSTANT_PAY_FEE_PCT / Decimal(100)).quantize(Decimal("0.01"), ROUND_HALF_UP)
    hours = secs / 3600.0
    week_options = sorted(aggs.keys(), reverse=True)

    resp = jsonify(
        {
            "ok": True,
            "driver_name": driver_name,
            "selected": {
                "week_start": ws.isoformat(),
                "week_end": (ws + timedelta(days=6)).isoformat(),
                "label": week_label(ws),
                "is_current": ws == cur_ws,
                "payout_date": (ws + timedelta(days=7)).isoformat(),
                "status": sel_status,
                "online_seconds": secs,
                "goal_hours": DRIVER_WEEKLY_ONLINE_GOAL_HOURS,
                "progress_pct": min(100, round(100.0 * hours / DRIVER_WEEKLY_ONLINE_GOAL_HOURS)),
                "trips_per_hour": round(selected["trips"] / hours, 1) if hours > 0 else None,
                **selected,
            },
            "weeks": [
                {"week_start": w.isoformat(), "label": week_label(w), "is_current": w == cur_ws}
                for w in week_options
            ],
            "next_payout": {
                "amount": money(max(balance, Decimal(0))),
                "status": "processing",
                "date": (cur_ws + timedelta(days=7)).isoformat(),
            },
            "month": {
                "label": today.strftime("%b"),
                "earnings": money(month_total),
                "statements": month_statements,
            },
            "last_payout": (
                {
                    "amount": money(last[0] - last[1]),
                    "status": last[2],
                    "at": last[3].isoformat() if last[3] else None,
                }
                if last
                else None
            ),
            "instant_pay": {
                "available": money(available),
                "min_amount": money(INSTANT_PAY_MIN),
                "fee": money(fee),
                "fee_pct": float(INSTANT_PAY_FEE_PCT),
                "can_cash_out": method is not None and available >= INSTANT_PAY_MIN,
            },
            "payout_method": method,
            "tax": {
                "year": today.year,
                "title": f"{today.year} Annual Tax Summary (Form 16A)",
                "available_on": f"January {today.year + 1}",
                "monthly_available": tax_docs > 0,
            },
        }
    )
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/api/driver/earnings/statements")
@driver_only
def driver_earnings_statements(conn, uid):
    today = datetime.now(IST).date()
    cur_ws = monday_of(today)
    try:
        year = int(request.args.get("year") or today.year)
    except ValueError:
        year = today.year
    year = max(2000, min(year, today.year))
    try:
        page = max(1, int(request.args.get("page") or 1))
    except ValueError:
        page = 1
    try:
        per_page = max(1, min(int(request.args.get("per_page") or 5), 50))
    except ValueError:
        per_page = 5
    q = (request.args.get("q") or "").strip().lower()[:60]

    with conn.cursor() as cur:
        aggs = weekly_aggregates(
            cur, uid, date(year, 1, 1) - timedelta(days=7), date(year + 1, 1, 1) + timedelta(days=7)
        )
        if year == today.year:
            aggs.setdefault(cur_ws, blank_week())
        statuses = weekly_payout_status(cur, uid, date(year, 1, 1), date(year + 1, 1, 1))
        cur.execute(
            "SELECT MIN(completed_at) FROM trips WHERE driver_id = %s AND status = 'completed'",
            (uid,),
        )
        first = cur.fetchone()[0]

    rows = []
    for w in sorted((w for w in aggs if w.year == year), reverse=True):
        status = statement_status(w, cur_ws, today, statuses.get(w))
        label = week_label(w)
        if q and q not in f"{label} {status}".lower():
            continue
        rows.append((w, label, status))

    total = len(rows)
    pages = max(1, math.ceil(total / per_page))
    page = min(page, pages)
    chunk = rows[(page - 1) * per_page: page * per_page]

    with conn.cursor() as cur:
        secs = online_seconds_by_week(cur, uid, [r[0] for r in chunk])

    items = []
    for w, label, status in chunk:
        fin = finalize_week(aggs[w])
        items.append(
            {
                "week_start": w.isoformat(),
                "label": label,
                "trips": fin["trips"],
                "online_seconds": secs.get(w, 0),
                "net": fin["net"],
                "status": status,
            }
        )

    first_year = first.astimezone(IST).year if first else today.year
    resp = jsonify(
        {
            "ok": True,
            "year": year,
            "years": list(range(today.year, min(first_year, today.year) - 1, -1)),
            "total": total,
            "page": page,
            "per_page": per_page,
            "pages": pages,
            "items": items,
        }
    )
    resp.headers["Cache-Control"] = "no-store"
    return resp


def build_statement_pdf(s):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    grey = colors.HexColor("#6b6b6b")
    line = colors.HexColor("#e5e5e5")
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
        topMargin=14 * mm, bottomMargin=14 * mm,
        title=f"Vistaride earnings statement {s['label']}", author="Vistaride",
    )
    brand = ParagraphStyle("brand", fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=colors.white)
    title = ParagraphStyle("title", fontName="Helvetica-Bold", fontSize=18, leading=22)
    muted = ParagraphStyle("muted", fontName="Helvetica", fontSize=10, leading=14, textColor=grey)
    h2 = ParagraphStyle("h2", fontName="Helvetica-Bold", fontSize=12, leading=16)

    header = Table([[Paragraph("Vistaride", brand)]], colWidths=[doc.width])
    header.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.black),
        ("LEFTPADDING", (0, 0), (-1, -1), 14),
        ("TOPPADDING", (0, 0), (-1, -1), 12),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 12),
    ]))

    def kv_table(rows, bold_last=False):
        t = Table(rows, colWidths=[doc.width * 0.55, doc.width * 0.45])
        style = [
            ("FONTNAME", (0, 0), (0, -1), "Helvetica"),
            ("FONTNAME", (1, 0), (1, -1), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 10),
            ("TEXTCOLOR", (0, 0), (0, -1), grey),
            ("ALIGN", (1, 0), (1, -1), "RIGHT"),
            ("LINEBELOW", (0, 0), (-1, -2), 0.5, line),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]
        if bold_last:
            style += [("LINEABOVE", (0, -1), (-1, -1), 1, colors.black), ("FONTSIZE", (0, -1), (-1, -1), 12)]
        t.setStyle(TableStyle(style))
        return t

    hours = s["online_seconds"] // 3600
    minutes = (s["online_seconds"] % 3600) // 60
    b = s["breakdown"]
    info = kv_table([
        ["Statement period", s["label"]],
        ["Driver", s["driver_name"]],
        ["Completed trips", str(b["trips"])],
        ["Time online", f"{hours}h {minutes:02d}m"],
        ["Payout status", s["status"].capitalize()],
        ["Payout account", s["method_label"]],
    ])
    breakdown = kv_table([
        ["Trip fares", _rupees(b["fares"], "Rs. ")],
        ["Rider tips", _rupees(b["tips"], "Rs. ")],
        ["Promotions and incentives", _rupees(b["promos"], "Rs. ")],
        ["Tolls and surcharges", _rupees(b["tolls"], "Rs. ")],
        ["Gross earnings", _rupees(b["gross"], "Rs. ")],
        ["Platform fees and deductions", f"- {_rupees(b['fees'], 'Rs. ')}"],
        ["Net earnings", _rupees(b["net"], "Rs. ")],
    ], bold_last=True)

    story = [
        header, Spacer(1, 14),
        Paragraph("Earnings statement", title), Spacer(1, 4),
        Paragraph(f"Weekly statement for {escape(s['driver_name'])}", muted),
        Spacer(1, 14), info, Spacer(1, 16),
        Paragraph("Earnings breakdown", h2), Spacer(1, 6), breakdown, Spacer(1, 16),
    ]

    if s["trips"]:
        data = [["Trip", "Date", "Route", "Fare", "Tip", "Net"]]
        for t in s["trips"]:
            data.append([
                t["code"], t["date"],
                f"{t['pickup'][:18]} > {t['drop'][:18]}",
                _rupees(t["fare"], "Rs. "), _rupees(t["tip"], "Rs. "), _rupees(t["net"], "Rs. "),
            ])
        w = doc.width
        table = Table(data, colWidths=[w * 0.13, w * 0.14, w * 0.33, w * 0.14, w * 0.12, w * 0.14], repeatRows=1)
        table.setStyle(TableStyle([
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTNAME", (0, 1), (-1, -1), "Helvetica"),
            ("FONTSIZE", (0, 0), (-1, -1), 8),
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f2f2f2")),
            ("LINEBELOW", (0, 0), (-1, -1), 0.4, line),
            ("ALIGN", (3, 0), (-1, -1), "RIGHT"),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]))
        story += [Paragraph("Trips this week", h2), Spacer(1, 6), table, Spacer(1, 14)]

    story.append(Paragraph(
        "This is a system generated statement and does not need a signature. "
        "Keep it for your records and tax filing.",
        muted,
    ))
    doc.build(story)
    return buf.getvalue()


@app.get("/api/driver/earnings/statements/<week_start>/pdf")
@driver_only
def driver_statement_pdf(conn, uid, week_start):
    d = parse_iso_date(week_start)
    if d is None:
        return error("Invalid week.", 400)
    today = datetime.now(IST).date()
    cur_ws = monday_of(today)
    ws = monday_of(d)
    if ws > cur_ws:
        return error("That week has not started yet.", 400)
    start, end = week_bounds(ws)

    with conn.cursor() as cur:
        agg = weekly_aggregates(cur, uid, ws, ws + timedelta(days=7)).get(ws) or blank_week()
        secs = online_seconds_by_week(cur, uid, [ws]).get(ws, 0)
        status = statement_status(
            ws, cur_ws, today, weekly_payout_status(cur, uid, ws, ws + timedelta(days=7)).get(ws)
        )
        cur.execute(
            """
            SELECT COALESCE(NULLIF(p.full_name, ''), u.username)
            FROM app_users u LEFT JOIN driver_profile p ON p.user_id = u.id WHERE u.id = %s
            """,
            (uid,),
        )
        row = cur.fetchone()
        cur.execute(
            """
            SELECT id, provider_name, last4, holder_name, ifsc FROM payout_methods
            WHERE driver_id = %s AND is_default AND is_active LIMIT 1
            """,
            (uid,),
        )
        method_row = cur.fetchone()
        cur.execute(
            """
            SELECT trip_code, completed_at, pickup_address, drop_address,
                   COALESCE(rider_total, base_fare + distance_time_fare + surge_amount + toll), tip, driver_payout
            FROM trips
            WHERE driver_id = %s AND status = 'completed' AND completed_at >= %s AND completed_at < %s
            ORDER BY completed_at LIMIT 500
            """,
            (uid, start, end),
        )
        trips = [
            {
                "code": r[0], "date": r[1].astimezone(IST).strftime("%d %b"),
                "pickup": r[2] or "", "drop": r[3] or "",
                "fare": money(r[4]), "tip": money(r[5]), "net": money(r[6]),
            }
            for r in cur.fetchall()
        ]

    pdf = build_statement_pdf(
        {
            "label": week_label(ws),
            "driver_name": (row[0] if row else "") or "Driver",
            "status": status,
            "online_seconds": secs,
            "method_label": payout_method_json(method_row)["label"] if method_row else "Not added",
            "breakdown": finalize_week(agg),
            "trips": trips,
        }
    )
    return jsonify(
        {
            "ok": True,
            "filename": f"Vistaride-statement-{ws.isoformat()}.pdf",
            "pdf": base64.b64encode(pdf).decode(),
        }
    )
def init_db():
    conn = None
    try:
        conn = db_connect()
        ensure_login_schema(conn)
        ensure_onboarding_schema(conn)
        ensure_ride_schema(conn)
        init_driver_schema(conn)
        ensure_audio_schema(conn)
        ensure_payment_schema(conn)
        ensure_chat_schema(conn)
        log.info("startup: database schema ready")
    except Exception:
        log.exception("startup: database schema setup failed")
    finally:
        if conn:
            conn.close()

from decimal import Decimal, ROUND_HALF_UP

DRIVER_OVERVIEW_TTL = int(os.getenv("DRIVER_OVERVIEW_TTL") or "30")
DRIVER_WEEKLY_ONLINE_GOAL_HOURS = max(1.0, float(os.getenv("DRIVER_WEEKLY_ONLINE_GOAL_HOURS") or "40"))
INSTANT_PAY_MIN = Decimal(os.getenv("INSTANT_PAY_MIN") or "100")
INSTANT_PAY_FEE_PCT = Decimal(os.getenv("INSTANT_PAY_FEE_PCT") or "0")
PAYOUT_SIMULATE = (os.getenv("PAYOUT_SIMULATE") or "no").strip().lower() in ("yes", "true", "1", "on")
DOC_EXPIRY_WARN_DAYS = int(os.getenv("DOC_EXPIRY_WARN_DAYS") or "30")
DRIVER_DOC_LABELS = (
    ("license", "Driving Licence"),
    ("insurance", "Vehicle Insurance"),
    ("rc", "Vehicle Registration"),
    ("puc", "PUC Certificate"),
)
BG_STATUS_STATE = {
    "clear": "approved",
    "submitted": "pending",
    "in_review": "pending",
    "consider": "pending",
    "failed": "rejected",
}


def money(value):
    return round(float(value or 0), 2)


def pct(value):
    return None if value is None else round(float(value), 1)


def overview_cache_key(uid):
    return f"driver:overview:v1:{uid}"


def invalidate_driver_overview(uid):
    try:
        get_redis().delete(overview_cache_key(uid))
    except Exception:
        log.exception("driver_overview: cache invalidate skipped")


def ist_week_start(offset=0):
    now = datetime.now(IST)
    monday = (now - timedelta(days=now.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    return monday - timedelta(weeks=offset)


def doc_state(status, expires_on, today):
    left = None
    if status == "rejected":
        return "rejected", left
    if expires_on is not None:
        left = (expires_on - today).days
        if left < 0:
            return "expired", left
        if left <= DOC_EXPIRY_WARN_DAYS:
            return "expiring", left
    if status == "verified":
        return "approved", left
    return "pending", left


def build_driver_overview(conn, uid):
    now = datetime.now(IST)
    today = now.date()
    week_start = ist_week_start(0)
    week_end = week_start + timedelta(days=7)
    prev_start = ist_week_start(1)

    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT u.username, COALESCE(p.full_name, ''), COALESCE(p.city, ''),
                   COALESCE(ds.status, 'offline'), ob.status,
                   st.rating, COALESCE(st.rated_trips, 0), st.acceptance_pct, st.cancellation_pct,
                   COALESCE(st.balance, 0)
            FROM app_users u
            LEFT JOIN driver_profile p ON p.user_id = u.id
            LEFT JOIN driver_state ds ON ds.driver_id = u.id
            LEFT JOIN driver_stats st ON st.driver_id = u.id
            LEFT JOIN driver_onboarding ob ON ob.user_id = u.id
            WHERE u.id = %s
            """,
            (uid,),
        )
        prof = cur.fetchone()
        if not prof:
            return None
        (username, full_name, city, status, ob_status,
         rating, rated_trips, acceptance_pct, cancellation_pct, balance) = prof

        cur.execute(
            """
            SELECT day, trips, earnings, tips
            FROM driver_daily_earnings
            WHERE driver_id = %s AND day >= %s AND day < %s
            """,
            (uid, prev_start.date(), week_end.date()),
        )
        daily = {r[0]: r for r in cur.fetchall()}

        cur.execute(
            """
            SELECT COALESCE(SUM(GREATEST(EXTRACT(EPOCH FROM (
                       LEAST(COALESCE(ended_at, NOW()), %s) - GREATEST(started_at, %s))), 0)), 0)
            FROM driver_online_sessions
            WHERE driver_id = %s AND started_at < %s AND COALESCE(ended_at, NOW()) > %s
            """,
            (week_end, week_start, uid, week_end, week_start),
        )
        online_seconds = int(float(cur.fetchone()[0] or 0))

        cur.execute(
            """
            SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE stars = 5) / NULLIF(COUNT(*), 0), 0)
            FROM trip_ratings WHERE ratee_id = %s
            """,
            (uid,),
        )
        five_star = cur.fetchone()[0]

        cur.execute(
            """
            SELECT dv.id, dv.make_model, dv.license_plate
            FROM driver_vehicles dv
            JOIN driver_applications da ON da.id = dv.application_id
            WHERE da.user_id = %s
            ORDER BY dv.id DESC LIMIT 1
            """,
            (uid,),
        )
        veh = cur.fetchone()

        cur.execute("SELECT doc_type, status, expires_on FROM driver_documents WHERE user_id = %s", (uid,))
        doc_rows = {t: (s, e) for t, s, e in cur.fetchall()}

        cur.execute(
            """
            SELECT bc.status FROM driver_background_checks bc
            JOIN driver_applications da ON da.id = bc.application_id
            WHERE da.user_id = %s LIMIT 1
            """,
            (uid,),
        )
        bg = cur.fetchone()

        cur.execute(
            """
            SELECT method_type, provider_name, last4, holder_name, ifsc FROM payout_methods
            WHERE driver_id = %s AND is_default AND is_active LIMIT 1
            """,
            (uid,),
        )
        method = cur.fetchone()

        cur.execute(
            """
            SELECT amount, fee, status, COALESCE(paid_at, created_at)
            FROM payouts WHERE driver_id = %s ORDER BY created_at DESC LIMIT 1
            """,
            (uid,),
        )
        last_payout = cur.fetchone()

        cur.execute(
            """
            SELECT id, title, target_trips, bonus, starts_at, ends_at
            FROM incentives
            WHERE starts_at <= NOW() AND ends_at > NOW()
              AND (city IS NULL OR LOWER(city) = LOWER(%s))
            ORDER BY ends_at LIMIT 1
            """,
            (city,),
        )
        quest_row = cur.fetchone()
        quest = None
        if quest_row:
            cur.execute(
                """
                SELECT COUNT(*) FROM trips
                WHERE driver_id = %s AND status = 'completed'
                  AND completed_at >= %s AND completed_at < %s
                """,
                (uid, quest_row[4], quest_row[5]),
            )
            done = int(cur.fetchone()[0])
            cur.execute(
                "SELECT 1 FROM incentive_awards WHERE incentive_id = %s AND driver_id = %s",
                (quest_row[0], uid),
            )
            awarded = cur.fetchone() is not None
            target = int(quest_row[2])
            quest = {
                "id": quest_row[0],
                "title": quest_row[1],
                "target": target,
                "done": done,
                "bonus": money(quest_row[3]),
                "progress_pct": min(100, round(100.0 * done / target)) if target else 0,
                "ends_at": quest_row[5].isoformat(),
                "awarded": awarded,
            }

        cur.execute(
            """
            SELECT t.id, t.trip_code, COALESCE(t.completed_at, t.cancelled_at, t.requested_at),
                   t.pickup_address, t.drop_address, t.distance_km, dv.make_model,
                   COALESCE(t.rider_total, t.base_fare + t.distance_time_fare + t.surge_amount + t.toll),
                   t.tip, t.driver_payout, t.status, t.payment_method
            FROM trips t
            LEFT JOIN driver_vehicles dv ON dv.id = t.vehicle_id
            WHERE t.driver_id = %s AND t.status IN ('completed', 'cancelled')
            ORDER BY COALESCE(t.completed_at, t.cancelled_at, t.requested_at) DESC
            LIMIT 5
            """,
            (uid,),
        )
        recent = [
            {
                "id": r[0],
                "code": r[1],
                "at": r[2].isoformat() if r[2] else None,
                "pickup": r[3],
                "drop": r[4],
                "distance_km": money(r[5]),
                "vehicle": r[6] or "",
                "fare": money(r[7]),
                "tip": money(r[8]),
                "total": money(r[9]) if r[10] == "completed" else 0.0,
                "status": r[10],
                "payment_method": r[11],
            }
            for r in cur.fetchall()
        ]

    def trend(start):
        out = []
        for i in range(7):
            d = (start + timedelta(days=i)).date()
            rec = daily.get(d)
            out.append(
                {
                    "date": d.isoformat(),
                    "label": d.strftime("%a"),
                    "amount": money(rec[2]) if rec else 0.0,
                    "trips": int(rec[1]) if rec else 0,
                    "future": d > today,
                }
            )
        return out

    this_week = trend(week_start)
    last_week = trend(prev_start)
    week_total = round(sum(d["amount"] for d in this_week), 2)
    prev_total = round(sum(d["amount"] for d in last_week), 2)
    week_trips = sum(d["trips"] for d in this_week)
    week_tips = money(sum(float(daily[k][3] or 0) for k in daily if week_start.date() <= k < week_end.date()))
    change_pct = round((week_total - prev_total) / prev_total * 100, 1) if prev_total > 0 else None

    online_hours = online_seconds / 3600.0
    items = []
    alerts = []
    for key, label in DRIVER_DOC_LABELS:
        if key in doc_rows:
            doc_status, exp = doc_rows[key]
            state, left = doc_state(doc_status, exp, today)
        else:
            exp, state, left = None, "missing", None
        item = {
            "key": key,
            "label": label,
            "state": state,
            "expires_on": exp.isoformat() if exp else None,
            "days_left": left,
        }
        items.append(item)
        if state in ("expiring", "expired"):
            alerts.append(item)
    items.append(
        {
            "key": "background",
            "label": "Background Check",
            "state": BG_STATUS_STATE.get(bg[0], "pending") if bg else "missing",
            "expires_on": None,
            "days_left": None,
        }
    )
    alerts.sort(key=lambda a: a["days_left"])
    upcoming = sum(1 for i in items if i["state"] in ("expiring", "expired", "rejected"))

    available = max(Decimal(balance or 0), Decimal(0))
    method_payload = None
    if method:
        label = method[1] + (f" ••{method[2]}" if method[2] else "")
        method_payload = {
            "type": method[0],
            "label": label,
            "bank_name": method[1],
            "last4": method[2] or "",
            "holder_name": method[3] or "",
            "ifsc": method[4] or "",
        }

    return {
        "ok": True,
        "generated_at": now.isoformat(),
        "week": {
            "start": week_start.date().isoformat(),
            "end": (week_end - timedelta(days=1)).date().isoformat(),
            "next_payout": week_end.date().isoformat(),
        },
        "driver": {
            "name": (full_name or username or "").strip(),
            "city": city,
            "status": status,
            "can_go_online": ob_status == "approved",
        },
        "earnings": {
            "total": week_total,
            "previous_total": prev_total,
            "change_pct": change_pct,
            "trips": week_trips,
            "tips": week_tips,
        },
        "time_online": {
            "seconds": online_seconds,
            "goal_hours": DRIVER_WEEKLY_ONLINE_GOAL_HOURS,
            "progress_pct": min(100, round(100.0 * online_hours / DRIVER_WEEKLY_ONLINE_GOAL_HOURS)),
            "trips_per_hour": round(week_trips / online_hours, 1) if online_hours > 0 else None,
        },
        "rating": {
            "value": float(rating) if rating is not None else None,
            "rated_trips": int(rated_trips or 0),
            "acceptance_pct": pct(acceptance_pct),
            "cancellation_pct": pct(cancellation_pct),
            "five_star_pct": int(five_star) if five_star is not None else None,
        },
        "vehicle": (
            {"id": veh[0], "name": veh[1], "plate": veh[2], "approved": ob_status == "approved"}
            if veh
            else None
        ),
        "documents": {"items": items, "upcoming_tasks": upcoming},
        "alerts": alerts,
        "instant_pay": {
            "available": money(available),
            "method": method_payload,
            "min_amount": money(INSTANT_PAY_MIN),
            "fee_pct": float(INSTANT_PAY_FEE_PCT),
            "fee": money((available * INSTANT_PAY_FEE_PCT / Decimal(100)).quantize(Decimal("0.01"), ROUND_HALF_UP)),
            "can_cash_out": method_payload is not None and available >= INSTANT_PAY_MIN,
            "last_payout": (
                {
                    "amount": money(last_payout[0]),
                    "status": last_payout[2],
                    "at": last_payout[3].isoformat() if last_payout[3] else None,
                }
                if last_payout
                else None
            ),
        },
        "quest": quest,
        "trend": {"this_week": this_week, "last_week": last_week},
        "recent_trips": recent,
    }


@app.get("/api/driver/overview")
@driver_only
def driver_overview(conn, uid):
    key = overview_cache_key(uid)
    try:
        r = get_redis()
    except ConfigError:
        r = None

    if r is not None and request.args.get("refresh") != "1":
        try:
            raw = r.get(key)
            if raw:
                cached = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
                cached["cached"] = True
                resp = jsonify(cached)
                resp.headers["Cache-Control"] = "no-store"
                return resp
        except Exception:
            log.exception("driver_overview: cache read failed, falling back to db")

    data = build_driver_overview(conn, uid)
    if data is None:
        return error("Driver not found.", 404)

    if r is not None:
        try:
            r.set(key, json.dumps(data), ex=DRIVER_OVERVIEW_TTL)
        except Exception:
            log.exception("driver_overview: cache write failed")

    data["cached"] = False
    resp = jsonify(data)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/driver/payouts/instant")
@driver_only
def driver_instant_payout(conn, uid):
    with conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(%s)", (7274020000000 + uid,))
        cur.execute(
            """
            SELECT id, provider_name, last4 FROM payout_methods
            WHERE driver_id = %s AND is_default AND is_active LIMIT 1
            """,
            (uid,),
        )
        method = cur.fetchone()
        if not method:
            conn.rollback()
            return error("Add a bank account or UPI ID before cashing out.", 409)
        cur.execute("SELECT COALESCE(SUM(amount), 0) FROM wallet_ledger WHERE driver_id = %s", (uid,))
        balance = Decimal(cur.fetchone()[0])
        if balance < INSTANT_PAY_MIN:
            conn.rollback()
            return error(f"Minimum cash out is ₹{INSTANT_PAY_MIN:.0f}.", 409)
        fee = (balance * INSTANT_PAY_FEE_PCT / Decimal(100)).quantize(Decimal("0.01"), ROUND_HALF_UP)
        pstatus = "paid" if PAYOUT_SIMULATE else "processing"
        cur.execute(
            """
            INSERT INTO payouts (driver_id, method_id, kind, amount, fee, status, paid_at)
            VALUES (%s, %s, 'instant', %s, %s, %s, CASE WHEN %s = 'paid' THEN NOW() END)
            RETURNING id
            """,
            (uid, method[0], balance, fee, pstatus, pstatus),
        )
        payout_id = cur.fetchone()[0]
        cur.execute(
            "INSERT INTO wallet_ledger (driver_id, entry_type, amount, payout_id) VALUES (%s, 'payout', %s, %s)",
            (uid, -balance, payout_id),
        )
    conn.commit()
    invalidate_driver_overview(uid)
    return jsonify(
        {
            "ok": True,
            "payout_id": payout_id,
            "amount": money(balance),
            "fee": money(fee),
            "net": money(balance - fee),
            "method": method[1] + (f" ••{method[2]}" if method[2] else ""),
            "status": pstatus,
        }
    )
# ===========================================================================
# PAYOUT METHOD (bank account) for cash out
# ===========================================================================
HOLDER_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z .'-]{2,59}$")
BANK_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 .&'()\-]{1,59}$")
ACCOUNT_NO_RE = re.compile(r"^\d{9,18}$")
IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")


def payout_fernet():
    key = os.getenv("PAYOUT_ENC_KEY") or os.getenv("AADHAAR_ENC_KEY")
    if not key:
        raise ConfigError("PAYOUT_ENC_KEY is not configured.")
    try:
        return Fernet(key.encode())
    except (ValueError, TypeError):
        raise ConfigError("PAYOUT_ENC_KEY is invalid.")


def payout_method_json(row):
    # row = (id, provider_name, last4, holder_name, ifsc)
    return {
        "id": row[0],
        "bank_name": row[1],
        "last4": row[2] or "",
        "holder_name": row[3] or "",
        "ifsc": row[4] or "",
        "label": row[1] + (f" ••{row[2]}" if row[2] else ""),
    }


@app.get("/api/driver/payout-method")
@driver_only
def driver_payout_method_get(conn, uid):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, provider_name, last4, holder_name, ifsc FROM payout_methods
            WHERE driver_id = %s AND is_default AND is_active LIMIT 1
            """,
            (uid,),
        )
        row = cur.fetchone()
    resp = jsonify({"ok": True, "method": payout_method_json(row) if row else None})
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.put("/api/driver/payout-method")
@driver_only
def driver_payout_method_save(conn, uid):
    data = body_dict()
    holder = " ".join(str(data.get("holder_name") or "").split())
    bank = " ".join(str(data.get("bank_name") or "").split())
    account = re.sub(r"\s", "", str(data.get("account_number") or ""))
    confirm = re.sub(r"\s", "", str(data.get("confirm_account_number") or ""))
    ifsc = str(data.get("ifsc") or "").strip().upper()
    password = str(data.get("password") or "")

    errors = {}
    if not HOLDER_NAME_RE.match(holder):
        errors["holder_name"] = "Enter the name exactly as on your bank account"
    if not BANK_NAME_RE.match(bank):
        errors["bank_name"] = "Enter your bank name"
    if not ACCOUNT_NO_RE.match(account):
        errors["account_number"] = "Account number must be 9 to 18 digits"
    elif confirm != account:
        errors["confirm_account_number"] = "Account numbers do not match"
    if not IFSC_RE.match(ifsc):
        errors["ifsc"] = "Enter a valid IFSC, for example HDFC0001234"
    if errors:
        return field_errors_response("Please fix the highlighted fields.", errors)

    with conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(%s)", (7274030000000 + uid,))
        cur.execute(
            "SELECT id FROM payout_methods WHERE driver_id = %s AND is_default AND is_active FOR UPDATE",
            (uid,),
        )
        existing = cur.fetchone()

        if existing:
            # changing bank details needs the account password
            if onboarding_rate_limited("payoutpw", uid, 5):
                conn.rollback()
                return error("Too many attempts. Please wait a minute.", 429)
            cur.execute("SELECT password_hash FROM app_users WHERE id = %s", (uid,))
            ph = cur.fetchone()
            if not password:
                conn.rollback()
                return field_errors_response(
                    "Please fix the highlighted fields.",
                    {"password": "Enter your password to change bank details"},
                )
            if not ph or not check_password_hash(ph[0], password):
                conn.rollback()
                return field_errors_response(
                    "Please fix the highlighted fields.", {"password": "Incorrect password"}
                )
            # keep the old row for payout history, just switch it off
            cur.execute(
                "UPDATE payout_methods SET is_default = FALSE, is_active = FALSE "
                "WHERE driver_id = %s AND is_default AND is_active",
                (uid,),
            )

        cur.execute(
            """
            INSERT INTO payout_methods
                (driver_id, method_type, provider_name, last4, holder_name, ifsc,
                 account_enc, is_default, is_active)
            VALUES (%s, 'bank', %s, %s, %s, %s, %s, TRUE, TRUE)
            RETURNING id, provider_name, last4, holder_name, ifsc
            """,
            (uid, bank, account[-4:], holder, ifsc,
             payout_fernet().encrypt(account.encode()).decode()),
        )
        row = cur.fetchone()
        cur.execute(
            "INSERT INTO notifications (user_id, kind, title, body) VALUES (%s, 'payout', %s, %s)",
            (
                uid,
                "Bank account updated" if existing else "Bank account added",
                f"{bank} ••{account[-4:]} is now your payout account.",
            ),
        )
    conn.commit()
    invalidate_driver_overview(uid)
    return jsonify({"ok": True, "changed": bool(existing), "method": payout_method_json(row)})


NEARBY_RADIUS_KM = max(0.5, min(float(os.getenv("NEARBY_RADIUS_KM") or "5"), 25.0))
NEARBY_STALE_SECONDS = int(os.getenv("NEARBY_STALE_SECONDS") or "120")
NEARBY_MAX_DRIVERS = int(os.getenv("NEARBY_MAX_DRIVERS") or "25")


def public_driver_id(driver_id):
    key = os.getenv("DRIVER_PUBLIC_ID_KEY") or os.getenv("OTP_SECRET") or "vistaride"
    return hmac.new(key.encode(), str(driver_id).encode(), hashlib.sha256).hexdigest()[:12]

VEHICLE_SPEED_KMH = {
    "bike": 25.0, "parcel_bike": 25.0, "parcel_scooter": 25.0,
    "auto": 20.0, "parcel_mini_3w": 20.0,
}
DEFAULT_SPEED_KMH = 24.0
ROAD_FACTOR = 1.3  # straight-line km -> approximate road km


def live_supply_by_type(conn, lat, lng, radius_km):
    lat_delta = radius_km / 111.32
    lng_delta = radius_km / (111.32 * max(math.cos(math.radians(lat)), 0.01))
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT ds.lat, ds.lng, COALESCE(dp.ride_type, 'go'), 0.0
            FROM driver_state ds
            LEFT JOIN driver_profile dp ON dp.user_id = ds.driver_id
            WHERE ds.status = 'online'
              AND ds.lat BETWEEN %s AND %s
              AND ds.lng BETWEEN %s AND %s
            UNION ALL
            SELECT t.drop_lat, t.drop_lng, COALESCE(dp.ride_type, 'go'),
                   CASE WHEN ds.lat IS NOT NULL AND ds.lng IS NOT NULL
                        THEN SQRT(POWER((ds.lat - t.drop_lat) * 111.32, 2) + POWER((ds.lng - t.drop_lng) * 111.32 * COS(RADIANS(t.drop_lat)), 2))
                        ELSE 0.0 END
            FROM driver_state ds
            JOIN trips t ON t.driver_id = ds.driver_id AND t.status = 'in_progress'
            LEFT JOIN driver_profile dp ON dp.user_id = ds.driver_id
            WHERE ds.status = 'on_trip'
              AND t.drop_lat BETWEEN %s AND %s
              AND t.drop_lng BETWEEN %s AND %s
              AND NOT EXISTS (
                    SELECT 1 FROM trips q
                    WHERE q.driver_id = ds.driver_id AND q.id <> t.id
                      AND q.status IN ('accepted', 'arrived')
              )
            LIMIT 500
            """,
            (
                lat - lat_delta, lat + lat_delta, lng - lng_delta, lng + lng_delta,
                lat - lat_delta, lat + lat_delta, lng - lng_delta, lng + lng_delta,
            ),
        )
        rows = cur.fetchall()
    out = {}
    for dlat, dlng, ride_type, rem_km in rows:
        if dlat is None or dlng is None:
            continue
        if float(rem_km or 0) > QUEUED_DISPATCH_MAX_REM_KM:
            continue
        dist = haversine_km(lat, lng, dlat, dlng)
        if dist + float(rem_km or 0) <= radius_km:
            out.setdefault(ride_type, []).append(dist + float(rem_km or 0))
    for v in out.values():
        v.sort()
    return out


def pickup_eta_from_distance(ride_type, dist_km, traffic_ratio):
    speed = VEHICLE_SPEED_KMH.get(ride_type, DEFAULT_SPEED_KMH)
    minutes = (dist_km * ROAD_FACTOR / speed) * 60.0 * max(1.0, min(1.8, traffic_ratio))
    return max(1, int(math.ceil(minutes)))
@app.get("/api/rides/availability")
@session_required
def rides_availability():
    c = valid_coords(request.args.get("lat"), request.args.get("lng"))
    if not c:
        return error("Valid 'lat' and 'lng' are required.")
    try:
        traffic_ratio = float(request.args.get("traffic_ratio") or 1.0)
    except ValueError:
        traffic_ratio = 1.0
    traffic_ratio = max(1.0, min(traffic_ratio, 4.0))

    conn = None
    try:
        conn = db_connect()
        supply = live_supply_by_type(conn, c[0], c[1], NEARBY_RADIUS_KM)
    except ConfigError as e:
        return error(str(e), 500)
    except psycopg2.OperationalError:
        log.exception("availability: database connection failed")
        return error("Could not reach the database right now.", 503)
    except Exception:
        log.exception("availability: unexpected failure")
        return error("Could not load availability.", 500)
    finally:
        if conn:
            conn.close()

    rides = []
    for prod in get_pricing_products():
        pid = prod["id"]
        dists = supply.get(pid, [])
        available = bool(dists)
        rides.append(
            {
                "id": pid,
                "available": available,
                "pickup_eta_min": pickup_eta_from_distance(pid, dists[0], traffic_ratio) if available else None,
                "nearest_driver_km": round(dists[0], 2) if available else None,
                "drivers_nearby": len(dists),
            }
        )

    live = [x for x in rides if x["available"]]
    fastest_id = None
    if len(live) > 1:
        fastest_id = min(live, key=lambda x: (x["pickup_eta_min"], x["nearest_driver_km"]))["id"]

    resp = jsonify({"ok": True, "rides": rides, "fastest_id": fastest_id})
    resp.headers["Cache-Control"] = "no-store"
    return resp
@app.get("/api/drivers/nearby")
@session_required
def nearby_drivers():
    c = valid_coords(request.args.get("lat"), request.args.get("lng"))
    if not c:
        return error("Valid 'lat' and 'lng' are required.")
    lat, lng = c
    type_filter = (request.args.get("type") or "").strip()
    try:
        radius_km = max(0.5, min(float(request.args.get("radius_km") or NEARBY_RADIUS_KM), 25.0))
    except ValueError:
        radius_km = NEARBY_RADIUS_KM

    lat_delta = radius_km / 111.32
    lng_delta = radius_km / (111.32 * max(math.cos(math.radians(lat)), 0.01))

    conn = None
    try:
        conn = db_connect()
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT ds.driver_id, ds.lat, ds.lng, COALESCE(dp.ride_type, 'go')
                FROM driver_state ds
                LEFT JOIN driver_profile dp ON dp.user_id = ds.driver_id
                WHERE ds.status = 'online'
                  AND ds.lat BETWEEN %s AND %s
                  AND ds.lng BETWEEN %s AND %s
                LIMIT 200
                """,
                (lat - lat_delta, lat + lat_delta, lng - lng_delta, lng + lng_delta),
            )
            rows = cur.fetchall()
    except ConfigError as e:
        return error(str(e), 500)
    except psycopg2.OperationalError:
        log.exception("nearby_drivers: database connection failed")
        return error("Could not reach the database right now.", 503)
    except Exception:
        log.exception("nearby_drivers: unexpected failure")
        return error("Could not load nearby drivers.", 500)
    finally:
        if conn:
            conn.close()

    found = []
    for driver_id, dlat, dlng, ride_type in rows:
        if dlat is None or dlng is None:
            continue
        dist = haversine_km(lat, lng, dlat, dlng)
        if type_filter and ride_type != type_filter:
            continue
        if dist <= radius_km:
            found.append((dist, driver_id, dlat, dlng, ride_type))
    found.sort(key=lambda x: x[0])

    drivers = [
        {
            "id": public_driver_id(driver_id),
            "lat": round(dlat, 6),
            "lng": round(dlng, 6),
            "type": ride_type,
        }
        for _, driver_id, dlat, dlng, ride_type in found[:NEARBY_MAX_DRIVERS]
    ]
    resp = jsonify({"ok": True, "drivers": drivers})
    resp.headers["Cache-Control"] = "no-store"
    return resp
# ===========================================================================
# H3 RIDE DISPATCH: find a driver of the requested ride type
# ===========================================================================
DISPATCH_MAX_RINGS = max(1, min(int(os.getenv("DISPATCH_MAX_RINGS") or "6"), 12))
DISPATCH_OFFER_TTL_SEC = int(os.getenv("DISPATCH_OFFER_TTL_SEC") or "15")
DISPATCH_TOTAL_SEC = int(os.getenv("DISPATCH_TOTAL_SEC") or "120")
DISPATCH_STALE_SEC = NEARBY_STALE_SECONDS
H3_RING_KM = 0.85  # centre-to-centre distance of neighbouring res-8 hexes is about 0.8 km
ACTIVE_TRIP_STATUSES = ("requested", "accepted", "arrived", "in_progress")
TRIP_KEYS = (
    "id", "trip_code", "rider_id", "driver_id", "vehicle_id", "ride_type", "status",
    "pickup_lat", "pickup_lng", "driver_payout", "cancelled_by", "age", "start_otp",
)


def h3_ring_distance(a, b):
    """Number of hex rings between two cells, or None when H3 is unavailable."""
    if h3 is None or a.startswith("grid:") or b.startswith("grid:"):
        return None
    try:
        if hasattr(h3, "grid_distance"):
            return h3.grid_distance(a, b)
        return h3.h3_distance(a, b)
    except Exception:
        return None


def rider_db(fn):
    """Rider-only endpoint: session check, opens a DB connection, calls fn(conn, uid, ...)."""
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if g.session_user.get("user_type") != "rider":
            return error("Only rider accounts can book rides.", 403)
        conn = None
        try:
            conn = db_connect()
            return fn(conn, int(g.session_user["user_id"]), *args, **kwargs)
        except ConfigError as e:
            log.exception("rider_db: configuration error")
            return error(str(e), 500)
        except psycopg2.errors.UniqueViolation:
            if conn:
                conn.rollback()
            return error("You already have an active ride.", 409)
        except psycopg2.OperationalError:
            log.exception("rider_db: database connection failed")
            return error("Could not reach the database right now. Please try again.", 503)
        except Exception:
            log.exception("rider_db: unexpected failure")
            if conn:
                conn.rollback()
            return error("Something went wrong. Please try again.", 500)
        finally:
            if conn:
                conn.close()

    return session_required(wrapper)


def lock_trip(cur, trip_code):
    cur.execute(
        """
        SELECT id, trip_code, rider_id, driver_id, vehicle_id, ride_type, status,
               pickup_lat, pickup_lng, driver_payout, cancelled_by,
               EXTRACT(EPOCH FROM (NOW() - requested_at)), start_otp
        FROM trips WHERE trip_code = %s FOR UPDATE
        """,
        (trip_code,),
    )
    row = cur.fetchone()
    if not row:
        return None
    trip = dict(zip(TRIP_KEYS, row))
    trip["age"] = float(trip["age"] or 0)
    return trip

def enforce_dues_limit(cur, uid):
    """Takes an idle driver offline if dues exceed the limit. Returns True if over the limit."""
    if driver_due(cur, uid) <= DRIVER_MAX_DUES:
        return False

    cur.execute(
        "UPDATE driver_state SET status = 'offline', updated_at = NOW() "
        "WHERE driver_id = %s AND status = 'online' RETURNING lat, lng",
        (uid,),
    )
    pos = cur.fetchone()
    if not pos:  # already offline, or on a trip (let them finish it)
        return True

    cur.execute(
        "UPDATE driver_online_sessions SET ended_at = NOW() WHERE driver_id = %s AND ended_at IS NULL",
        (uid,),
    )
    # delete rather than expire, so acceptance rate isn't penalised
    cur.execute("DELETE FROM trip_offers WHERE driver_id = %s AND status = 'pending'", (uid,))
    cur.execute(
        "INSERT INTO notifications (user_id, kind, title, body) VALUES (%s, 'payment', %s, %s)",
        (uid, "You are now offline",
         f"Your commission dues are above ₹{DRIVER_MAX_DUES:.0f}. Pay them to go online."),
    )
    cur.execute("SELECT ride_type FROM driver_profile WHERE user_id = %s", (uid,))
    prof = cur.fetchone()
    if prof and prof[0] and pos[0] is not None:
        try:
            record_driver_heartbeat(get_redis(), str(uid), prof[0], pos[0], pos[1], available=False)
        except Exception:
            log.exception("dues limit: supply removal skipped")
    return True
def dispatch_candidates(cur, trip):
    lat, lng = trip["pickup_lat"], trip["pickup_lng"]
    pickup_cell = latlng_to_cell(lat, lng)
    radius_km = DISPATCH_MAX_RINGS * H3_RING_KM + 0.5
    lat_delta = radius_km / 111.32
    lng_delta = radius_km / (111.32 * max(math.cos(math.radians(lat)), 0.01))
    cur.execute(
        """
        SELECT ds.driver_id, ds.lat, ds.lng, ds.lat, ds.lng, FALSE
        FROM driver_state ds
        LEFT JOIN driver_profile dp ON dp.user_id = ds.driver_id
        WHERE ds.status = 'online'
          AND COALESCE(dp.ride_type, 'go') = %s
          AND ds.last_seen > NOW() - make_interval(secs => %s)
          AND ds.lat BETWEEN %s AND %s
          AND ds.lng BETWEEN %s AND %s
          AND NOT EXISTS (
                SELECT 1 FROM trip_offers o
                WHERE o.driver_id = ds.driver_id AND o.status = 'pending' AND o.expires_at > NOW())
          AND NOT EXISTS (
                SELECT 1 FROM trip_offers o2
                WHERE o2.trip_id = %s AND o2.driver_id = ds.driver_id)
          AND (SELECT COALESCE(SUM(w.amount), 0) FROM wallet_ledger w
                WHERE w.driver_id = ds.driver_id) >= -%s
        UNION ALL
        SELECT ds.driver_id, ds.lat, ds.lng, ct.drop_lat, ct.drop_lng, TRUE
        FROM driver_state ds
        JOIN trips ct ON ct.driver_id = ds.driver_id AND ct.status = 'in_progress'
        LEFT JOIN driver_profile dp ON dp.user_id = ds.driver_id
        WHERE ds.status = 'on_trip'
          AND COALESCE(dp.ride_type, 'go') = %s
          AND ds.last_seen > NOW() - make_interval(secs => %s)
          AND ct.drop_lat BETWEEN %s AND %s
          AND ct.drop_lng BETWEEN %s AND %s
          AND NOT EXISTS (
                SELECT 1 FROM trips qt
                WHERE qt.driver_id = ds.driver_id AND qt.id <> ct.id
                  AND qt.status IN ('accepted', 'arrived'))
          AND NOT EXISTS (
                SELECT 1 FROM trip_offers o
                WHERE o.driver_id = ds.driver_id AND o.status = 'pending' AND o.expires_at > NOW())
          AND NOT EXISTS (
                SELECT 1 FROM trip_offers o2
                WHERE o2.trip_id = %s AND o2.driver_id = ds.driver_id)
          AND (SELECT COALESCE(SUM(w.amount), 0) FROM wallet_ledger w
                WHERE w.driver_id = ds.driver_id) >= -%s
        LIMIT 300
        """,
        (
            trip["ride_type"], float(DISPATCH_STALE_SEC),
            lat - lat_delta, lat + lat_delta, lng - lng_delta, lng + lng_delta,
            trip["id"], DRIVER_MAX_DUES,
            trip["ride_type"], float(DISPATCH_STALE_SEC),
            lat - lat_delta, lat + lat_delta, lng - lng_delta, lng + lng_delta,
            trip["id"], DRIVER_MAX_DUES,
        ),
    )
    out = []
    for driver_id, dlat, dlng, ref_lat, ref_lng, is_queued in cur.fetchall():
        if dlat is None or dlng is None or ref_lat is None or ref_lng is None:
            continue
        rem_km = haversine_km(dlat, dlng, ref_lat, ref_lng) if is_queued else 0.0
        if is_queued and rem_km > QUEUED_DISPATCH_MAX_REM_KM:
            continue
        pickup_dist = haversine_km(lat, lng, ref_lat, ref_lng)
        ring = h3_ring_distance(pickup_cell, latlng_to_cell(ref_lat, ref_lng))
        if ring is None:
            ring = int(pickup_dist // H3_RING_KM)
        if ring > DISPATCH_MAX_RINGS:
            continue
        out.append((ring, pickup_dist + rem_km, driver_id))
    out.sort(key=lambda x: (x[0], x[1]))
    return out


def cancel_trip_rows(cur, trip, by):
    cur.execute(
        "UPDATE trips SET status = 'cancelled', cancelled_by = %s, cancelled_at = NOW() WHERE id = %s",
        (by, trip["id"]),
    )
    cur.execute(
        "UPDATE trip_offers SET status = 'expired', responded_at = NOW() WHERE trip_id = %s AND status = 'pending'",
        (trip["id"],),
    )
    trip["status"] = "cancelled"
    trip["cancelled_by"] = by


def requeue_trip(cur, trip, driver_id):
    """Puts a driver-cancelled trip back into search. Call with the trip row locked."""
    # This row stays, so dispatch_candidates never offers the trip to this driver again
    cur.execute(
        "UPDATE trip_offers SET status = 'rejected', driver_cancelled_at = NOW() "
        "WHERE trip_id = %s AND driver_id = %s",
        (trip["id"], driver_id),
    )
    # Drivers who only lost the race can be offered the ride again
    cur.execute("DELETE FROM trip_offers WHERE trip_id = %s AND status = 'taken'", (trip["id"],))
    # requested_at is reset so the search gets a fresh timeout and starts with a small radius
    cur.execute(
        """
        UPDATE trips SET status = 'requested', driver_id = NULL, vehicle_id = NULL,
               accepted_at = NULL, arrived_at = NULL, arrived_lat = NULL, arrived_lng = NULL,
               requested_at = NOW()
        WHERE id = %s
        """,
        (trip["id"],),
    )
    # The new driver must not inherit the old driver's chat
    cur.execute("DELETE FROM trip_chat_messages WHERE trip_id = %s", (trip["id"],))
    cur.execute("DELETE FROM trip_chat_keys WHERE trip_id = %s", (trip["id"],))
    return lock_trip(cur, trip["trip_code"])


def advance_dispatch(cur, trip):
    """Call with the trip row locked. Expires stale offers, times out, or offers the next driver."""
    if trip["status"] != "requested":
        return
    cur.execute(
        "UPDATE trip_offers SET status = 'expired', responded_at = NOW() "
        "WHERE trip_id = %s AND status = 'pending' AND expires_at <= NOW()",
        (trip["id"],),
    )
    if trip["age"] > DISPATCH_TOTAL_SEC:
        cancel_trip_rows(cur, trip, "system")
        return
    cur.execute("SELECT 1 FROM trip_offers WHERE trip_id = %s AND status = 'pending' LIMIT 1", (trip["id"],))
    if cur.fetchone():
        return  # a driver is still deciding
    candidates = dispatch_candidates(cur, trip)
    if not candidates:
        return  # keep searching; drivers may come online before the timeout

    # Radius starts small and grows each offer window, so far-away drivers
    # only get the ride if nobody close accepted.
    wave = int(trip["age"] // DISPATCH_OFFER_TTL_SEC)
    radius = min(
        DISPATCH_MAX_RINGS * H3_RING_KM,
        DISPATCH_BROADCAST_RADIUS_KM + DISPATCH_RADIUS_STEP_KM * wave,
    )
    batch = [c for c in candidates if c[1] <= radius][:DISPATCH_MAX_BROADCAST]
    if not batch:
        return

    for _, dist, driver_id in batch:
        eta = pickup_eta_from_distance(trip["ride_type"], dist, 1.0)
        cur.execute(
            """
            INSERT INTO trip_offers
                (trip_id, driver_id, pickup_distance_km, pickup_eta_min, estimated_payout, expires_at)
            VALUES (%s, %s, %s, %s, %s, NOW() + make_interval(secs => %s))
            ON CONFLICT (trip_id, driver_id) DO NOTHING
            """,
            (trip["id"], driver_id, round(dist, 2), eta,
             trip["driver_payout"], float(DISPATCH_OFFER_TTL_SEC)),
        )


def driver_vehicle_id(cur, uid):
    cur.execute(
        """
        SELECT dv.id FROM driver_vehicles dv
        JOIN driver_applications da ON da.id = dv.application_id
        WHERE da.user_id = %s ORDER BY dv.id DESC LIMIT 1
        """,
        (uid,),
    )
    row = cur.fetchone()
    return row[0] if row else None


RIDER_CANCEL_FREE_SEC = int(os.getenv("RIDER_CANCEL_FREE_SEC") or "120")
RIDER_CANCEL_FEE = float(os.getenv("RIDER_CANCEL_FEE") or "30")
RIDER_TIP_MAX = 500.0
TRIP_COMPLIMENTS = (
    "Clean car", "Safe driving", "Polite conversation",
    "Great route", "On-time arrival", "Helpful driver",
)


def matched_driver_card(cur, trip):
    cur.execute(
        """
        SELECT COALESCE(NULLIF(p.full_name, ''), u.username), dv.make_model, dv.license_plate,
               st.rating, p.phone, p.avatar_url, ds.lat, ds.lng,
               (SELECT COUNT(*) FROM trips x WHERE x.driver_id = u.id AND x.status = 'completed')
        FROM app_users u
        LEFT JOIN driver_profile p ON p.user_id = u.id
        LEFT JOIN driver_vehicles dv ON dv.id = %s
        LEFT JOIN driver_stats st ON st.driver_id = u.id
        LEFT JOIN driver_state ds ON ds.driver_id = u.id
        WHERE u.id = %s
        """,
        (trip["vehicle_id"], trip["driver_id"]),
    )
    row = cur.fetchone()
    if not row:
        return None
    name, vehicle, plate, rating, phone, avatar, dlat, dlng, trips_done = row
    live = live_get(trip["driver_id"])
    if live:
        dlat, dlng = live["lat"], live["lng"]
    current_drop = None
    if trip["status"] == "accepted":
        cur.execute(
            """
            SELECT drop_address, drop_lat, drop_lng
            FROM trips
            WHERE driver_id = %s AND status = 'in_progress' AND id <> %s
            ORDER BY started_at ASC NULLS LAST LIMIT 1
            """,
            (trip["driver_id"], trip["id"]),
        )
        cd = cur.fetchone()
        if cd:
            cd_eta = None
            cd_dist = None
            if dlat is not None and dlng is not None:
                cd_dist = haversine_km(dlat, dlng, cd[1], cd[2])
                cd_eta = pickup_eta_from_distance(trip["ride_type"], cd_dist, 1.0)
            current_drop = {
                "address": cd[0],
                "lat": cd[1],
                "lng": cd[2],
                "eta_min": cd_eta,
                "distance_km": round(cd_dist, 2) if cd_dist is not None else None,
            }
    eta, dist = None, None
    if dlat is not None and dlng is not None:
        if current_drop:
            leg1 = haversine_km(dlat, dlng, current_drop["lat"], current_drop["lng"])
            leg2 = haversine_km(current_drop["lat"], current_drop["lng"], trip["pickup_lat"], trip["pickup_lng"])
            dist = leg1 + leg2
            eta = pickup_eta_from_distance(trip["ride_type"], dist, 1.0)
        else:
            dist = haversine_km(trip["pickup_lat"], trip["pickup_lng"], dlat, dlng)
            eta = pickup_eta_from_distance(trip["ride_type"], dist, 1.0)
    cur.execute("SELECT image_url FROM ride_types WHERE slug = %s", (trip["ride_type"],))
    type_row = cur.fetchone()
    return {
        "type": trip["ride_type"],
        "image": type_row[0] if type_row else "",
        "name": name or "Your driver",
        "vehicle": vehicle or "",
        "plate": plate or "",
        "rating": float(rating) if rating is not None else None,
        "trips": int(trips_done or 0),
        "phone": phone or "",
        "avatar_url": avatar or "",
        "eta_min": eta,
        "distance_km": round(dist, 2) if dist is not None else None,
        "lat": dlat,
        "lng": dlng,
        "current_drop": current_drop,
    }


def cancel_policy(cur, trip):
    """What it would cost the rider to cancel right now."""
    if not trip.get("driver_id"):
        return {"fee": 0.0, "free_seconds_left": 0}
    cur.execute("SELECT EXTRACT(EPOCH FROM (NOW() - accepted_at)) FROM trips WHERE id = %s", (trip["id"],))
    since = float(cur.fetchone()[0] or 0)
    free_left = max(0, int(RIDER_CANCEL_FREE_SEC - since)) if trip["status"] == "accepted" else 0
    return {"fee": 0.0, "free_seconds_left": free_left}


def trip_details(cur, trip):
    cur.execute(
        """
        SELECT pickup_address, pickup_lat, pickup_lng, drop_address, drop_lat, drop_lng,
               distance_km, duration_min, rider_total, tip, started_at, completed_at,
               base_fare, distance_time_fare, surge_amount, toll, service_fee, cancellation_fee,
                EXISTS (SELECT 1 FROM trip_ratings r WHERE r.trip_id = trips.id AND r.rater_id = trips.rider_id),
               payment_method
        FROM trips WHERE id = %s
        """,
        (trip["id"],),
    )
    r = cur.fetchone()
    total = float(r[8] or 0)
    known = sum(float(x or 0) for x in (r[12], r[13], r[14], r[15], r[16]))
    waiting = waiting_info(cur, trip["trip_code"])
    billed_wait = waiting["fee"] if trip["status"] in ("in_progress", "completed") else 0
    return {
        "waiting": waiting,
        **coin_info(cur, trip["id"]),
        **trip_edit_info(cur, trip),
        **marked_points(cur, trip["trip_code"]),
        **early_end_info(cur, trip["trip_code"]),
        "pickup": {"address": r[0], "lat": r[1], "lng": r[2]},
        "drop": {"address": r[3], "lat": r[4], "lng": r[5]},
        "distance_km": money(r[6]),
        "duration_min": money(r[7]),
        "fare": money(r[8]),
        "tip": money(r[9]),
        "started_at": r[10].isoformat() if r[10] else None,
        "completed_at": r[11].isoformat() if r[11] else None,
        "breakdown": {
            "base": money(r[12]), "distance_time": money(r[13]), "surge": money(r[14]),
            "toll": money(r[15]), "booking_fee": money(r[16]),
            "waiting": billed_wait,
            "taxes": round(max(0.0, total - known - billed_wait), 2),
        },
        "cancellation_fee": money(r[17]),
        "rated": bool(r[18]),
        "payment_method": r[19],
    }


# ------------------------- rider endpoints -------------------------
@app.post("/api/rides/request")
@rider_db
def ride_request(conn, uid):
    data = body_dict()
    quote_id = str(data.get("quote_id") or "").strip()
    ride_id = str(data.get("ride_id") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_\-]{8,32}", quote_id) or not ride_id:
        return error("A valid quote_id and ride_id are required.")
    pickup = data.get("pickup") or {}
    drop = data.get("drop") or {}
    p = valid_coords(pickup.get("lat"), pickup.get("lng"))
    d = valid_coords(drop.get("lat"), drop.get("lng"))
    if not p or not d:
        return error("Valid pickup and drop coordinates are required.")

    raw = get_redis().get(f"pricing:quote:{quote_id}")
    if not raw:
        return error("This price has expired. Please search again.", 404)
    quote = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    chosen = next((x for x in quote.get("rides", []) if x["id"] == ride_id), None)
    if not chosen:
        return error("That ride type is not part of this price.", 400)
    if not chosen.get("available"):
        return error("No drivers are available for this ride type right now.", 409)
    route = quote.get("route") or {}
    if latlng_to_cell(p[0], p[1]) != route.get("pickup_h3") or latlng_to_cell(d[0], d[1]) != route.get("drop_h3"):
        return error("Locations do not match the quoted price. Please search again.", 400)

    b = chosen.get("breakdown") or {}
    pickup_addr = str(pickup.get("address") or "").strip()[:300] or "Pickup location"
    drop_addr = str(drop.get("address") or "").strip()[:300] or "Dropoff location"

    with conn.cursor() as cur:
        # abandoned searches (rider closed the tab) must not block a new request forever
        cur.execute(
            "UPDATE trips SET status = 'cancelled', cancelled_by = 'system', cancelled_at = NOW() "
            "WHERE rider_id = %s AND status = 'requested' AND requested_at < NOW() - make_interval(secs => %s)",
            (uid, float(DISPATCH_TOTAL_SEC)),
        )
        cur.execute(
            "SELECT trip_code, status FROM trips WHERE rider_id = %s AND status = ANY(%s) LIMIT 1",
            (uid, list(ACTIVE_TRIP_STATUSES)),
        )
        existing = cur.fetchone()
        if existing:
            conn.commit()
            return jsonify({"ok": False, "error": "You already have an active ride.",
                            "trip_code": existing[0], "status": existing[1]}), 409

        trip_code = "VR" + secrets.token_hex(4).upper()
        cur.execute(
            """
            INSERT INTO trips
                (trip_code, rider_id, ride_type, quote_id, pickup_address, pickup_lat, pickup_lng,
                 drop_address, drop_lat, drop_lng, distance_km, duration_min, surge_multiplier,
                 rider_total, base_fare, distance_time_fare, surge_amount, toll, service_fee)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            """,
            (
                trip_code, uid, ride_id, quote_id, pickup_addr, p[0], p[1], drop_addr, d[0], d[1],
                route.get("distance_km"), route.get("traffic_duration_min"),
                chosen.get("upfront_multiplier") or 1, chosen.get("fare"),
                b.get("base", 0),
                float(b.get("distance", 0)) + float(b.get("time", 0)) + float(b.get("minimum_fare_adjustment", 0)),
                b.get("surge", 0), b.get("toll", 0), b.get("booking_fee", 0),
            ),
        )
        trip = lock_trip(cur, trip_code)
        redeem_coins(cur, uid, trip["id"], coins_for_fare(cur, uid, chosen.get("fare")))
        advance_dispatch(cur, trip)
    conn.commit()

    try:
        record_booking_conversion_cell(get_redis(), route.get("pickup_h3"), ride_id)
    except Exception:
        log.exception("ride_request: conversion tracking skipped")

    return jsonify({"ok": True, "trip_code": trip_code, "status": "searching",
                    "ride_type": ride_id, "timeout_sec": DISPATCH_TOTAL_SEC})


@app.get("/api/rides/request/<trip_code>/status")
@rider_db
def ride_request_status(conn, uid, trip_code):
    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["rider_id"] != uid:
            return error("Ride not found.", 404)
        advance_dispatch(cur, trip)
        if trip["status"] == "requested":
            cur.execute("SELECT COUNT(*) FROM trip_offers WHERE trip_id = %s", (trip["id"],))
            payload = {"ok": True, "status": "searching", "ride_type": trip["ride_type"],
                       "elapsed_sec": int(trip["age"]), "timeout_sec": DISPATCH_TOTAL_SEC,
                       "drivers_tried": int(cur.fetchone()[0]),
                       "trip": trip_details(cur, trip)}
        elif trip["status"] == "cancelled":
            payload = {"ok": True, "status": "cancelled",
                       "reason": "no_drivers" if trip["cancelled_by"] == "system" else trip["cancelled_by"]}
        elif trip["status"] in ("accepted", "arrived", "in_progress"):
            early = trip["status"] in ("accepted", "arrived")
            payload = {
                "ok": True,
                "status": trip["status"],
                "driver": matched_driver_card(cur, trip),
                "trip": trip_details(cur, trip),
                "otp": trip["start_otp"] if early else None,
            }
            if early:
                payload["cancel"] = cancel_policy(cur, trip)
        else:
            payload = {"ok": True, "status": trip["status"]}
    conn.commit()
    if payload["status"] == "cancelled":
        process_refunds()
        payload["paid_online"] = trip_paid_online(conn, trip_code)
    resp = jsonify(payload)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/rides/request/<trip_code>/cancel")
@rider_db
def ride_request_cancel(conn, uid, trip_code):
    fee = 0.0
    had_driver = None
    pos = ride_type = None
    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["rider_id"] != uid:
            return error("Ride not found.", 404)
        if trip["status"] == "cancelled":
            return jsonify({"ok": True, "status": "cancelled", "fee": 0})
        if trip["status"] not in ("requested", "accepted", "arrived"):
            return error("This ride can no longer be cancelled.", 409)
        had_driver = trip["driver_id"]
        if had_driver:
            fee = cancel_policy(cur, trip)["fee"]
        cancel_trip_rows(cur, trip, "rider")
        if had_driver:
            if fee > 0:
                cur.execute("UPDATE trips SET cancellation_fee = %s WHERE id = %s", (fee, trip["id"]))
                cur.execute(
                    "INSERT INTO wallet_ledger (driver_id, entry_type, amount, trip_id) "
                    "VALUES (%s, 'adjustment', %s, %s) ON CONFLICT DO NOTHING",
                    (had_driver, fee, trip["id"]),
                )
            pos, ride_type = _free_driver(cur, had_driver)
    conn.commit()
    if had_driver:
        invalidate_driver_overview(had_driver)
        _supply_back_online(had_driver, pos, ride_type)
    process_refunds()
    return jsonify({"ok": True, "status": "cancelled", "fee": fee,
                    "refunded": trip_paid_online(conn, trip_code)})


@app.get("/api/rides/active")
@rider_db
def ride_active(conn, uid):
    """Lets the app resume after a refresh: the live trip, or a finished trip still waiting for a rating."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT trip_code, status FROM trips WHERE rider_id = %s AND status = ANY(%s) "
            "ORDER BY requested_at DESC LIMIT 1",
            (uid, list(ACTIVE_TRIP_STATUSES)),
        )
        row = cur.fetchone()
        if not row:
            cur.execute(
                """
                SELECT t.trip_code, t.status FROM trips t
                WHERE t.rider_id = %s AND t.status = 'completed'
                  AND t.completed_at > NOW() - INTERVAL '1 hour'
                  AND NOT EXISTS (SELECT 1 FROM trip_ratings r WHERE r.trip_id = t.id AND r.rater_id = t.rider_id)
                ORDER BY t.completed_at DESC LIMIT 1
                """,
                (uid,),
            )
            row = cur.fetchone()
    resp = jsonify({"ok": True, "trip_code": row[0] if row else None, "status": row[1] if row else None})
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/api/rides/request/<trip_code>/summary")
@rider_db
def ride_request_summary(conn, uid, trip_code):
    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["rider_id"] != uid:
            return error("Ride not found.", 404)
        if trip["status"] != "completed":
            return error("This ride has not finished yet.", 409)
        details = trip_details(cur, trip)
        card = matched_driver_card(cur, trip) or {}
    conn.commit()
    for k in ("lat", "lng", "phone", "eta_min", "distance_km"):
        card.pop(k, None)
    resp = jsonify({"ok": True, "trip": {**details, "code": trip_code}, "driver": card})
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/rides/request/<trip_code>/rate")
@rider_db
def ride_request_rate(conn, uid, trip_code):
    data = body_dict()
    try:
        stars = int(data.get("stars"))
    except (TypeError, ValueError):
        return error("Choose a star rating.")
    if not 1 <= stars <= 5:
        return error("Choose a star rating from 1 to 5.")
    comment = " ".join(str(data.get("comment") or "").split())[:500] or None
    raw = data.get("compliments")
    compliments = [c for c in raw if c in TRIP_COMPLIMENTS][:6] if isinstance(raw, list) else []
    try:
        tip = round(float(data.get("tip") or 0), 2)
    except (TypeError, ValueError):
        return error("Enter a valid tip.")
    if not math.isfinite(tip) or tip < 0 or tip > RIDER_TIP_MAX:
        return error(f"Tip must be between ₹0 and ₹{RIDER_TIP_MAX:.0f}.")

    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["rider_id"] != uid:
            return error("Ride not found.", 404)
        if trip["status"] != "completed" or not trip["driver_id"]:
            return error("You can rate a ride once it is completed.", 409)
        cur.execute("SELECT 1 FROM trip_ratings WHERE trip_id = %s AND rater_id = %s", (trip["id"], uid))
        if cur.fetchone():
            return error("You have already rated this ride.", 409)
        cur.execute(
            "INSERT INTO trip_ratings (trip_id, rater_id, ratee_id, stars, comment, compliments) "
            "VALUES (%s, %s, %s, %s, %s, %s)",
            (trip["id"], uid, trip["driver_id"], stars, comment, compliments or None),
        )
        if tip > 0:
            cur.execute("UPDATE trips SET tip = tip + %s WHERE id = %s", (tip, trip["id"]))

    conn.commit()
    invalidate_driver_overview(trip["driver_id"])
    return jsonify({"ok": True, "tip": tip})


# ------------------------- driver endpoints -------------------------
@app.get("/api/driver/offers")
@driver_only
def driver_offers(conn, uid):
    with conn.cursor() as cur:
        if enforce_dues_limit(cur, uid):
            conn.commit()
            return error("Please pay your pending commission dues to go online.", 403)
        cur.execute(
            """
            SELECT o.id, t.trip_code, t.pickup_address, t.drop_address, t.distance_km,
                   o.pickup_distance_km, o.pickup_eta_min, o.estimated_payout,
                   GREATEST(EXTRACT(EPOCH FROM (o.expires_at - NOW())), 0),
                   EXTRACT(EPOCH FROM (o.expires_at - o.offered_at)),
                   t.pickup_lat, t.pickup_lng, t.drop_lat, t.drop_lng,
                   t.surge_amount, t.duration_min, rt.name, ru.username,
                   (SELECT ROUND(AVG(stars), 2) FROM trip_ratings WHERE ratee_id = t.rider_id),
                   (SELECT COUNT(*) FROM trips x WHERE x.rider_id = t.rider_id AND x.status = 'completed'),
                   t.rider_note
            FROM trip_offers o
            JOIN trips t ON t.id = o.trip_id
            JOIN app_users ru ON ru.id = t.rider_id
            LEFT JOIN ride_types rt ON rt.slug = t.ride_type
            WHERE o.driver_id = %s AND o.status = 'pending'
              AND o.expires_at > NOW() AND t.status = 'requested'
            ORDER BY o.offered_at LIMIT 1
            """,
            (uid,),
        )
        offers = [
            {
                "id": r[0], "trip_code": r[1], "pickup": r[2], "drop": r[3], "trip_km": money(r[4]),
                "pickup_km": money(r[5]), "pickup_eta_min": r[6], "payout": money(r[7]),
                "expires_in_sec": int(r[8]), "ttl_sec": int(r[9] or 15),
                "pickup_lat": r[10], "pickup_lng": r[11], "drop_lat": r[12], "drop_lng": r[13],
                "surge": money(r[14]), "trip_min": int(round(float(r[15] or 0))),
                "ride_name": r[16] or "", "rider_name": r[17],
                "rider_rating": float(r[18]) if r[18] is not None else None,
                "rider_trips": int(r[19] or 0), "note": r[20] or "",
            }
            for r in cur.fetchall()
        ]
    resp = jsonify({"ok": True, "offers": offers})
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/driver/offers/<int:offer_id>/accept")
@driver_only
def driver_offer_accept(conn, uid, offer_id):
    with conn.cursor() as cur:
        if enforce_dues_limit(cur, uid):
            conn.commit()
            return error("Please pay your pending commission dues to go online.", 403)
        cur.execute("SELECT trip_id FROM trip_offers WHERE id = %s AND driver_id = %s", (offer_id, uid))
        row = cur.fetchone()
        if not row:
            return error("Offer not found.", 404)
        trip_id = row[0]

        cur.execute(
            "SELECT status, lat, lng FROM driver_state WHERE driver_id = %s FOR UPDATE",
            (uid,),
        )
        ds = cur.fetchone()
        if not ds or ds[0] not in ("online", "on_trip"):
            conn.rollback()
            return error("Go online to accept rides.", 409)
        dstatus, dlat, dlng = ds
        queued = False
        if dstatus == "on_trip":
            cur.execute(
                "SELECT status FROM trips WHERE driver_id = %s AND status IN ('accepted', 'arrived', 'in_progress')",
                (uid,),
            )
            active_statuses = [r[0] for r in cur.fetchall()]
            if active_statuses != ["in_progress"]:
                conn.rollback()
                return error("You already have an upcoming trip.", 409)
            queued = True

        cur.execute(
            "UPDATE trips SET status = 'accepted', driver_id = %s, accepted_at = NOW() "
            "WHERE id = %s AND status = 'requested' RETURNING ride_type",
            (uid, trip_id),
        )
        claimed = cur.fetchone()
        if not claimed:
            conn.rollback()
            return error("Another driver already accepted this ride.", 409)
        ride_type = claimed[0]

        cur.execute(
            "UPDATE trip_offers SET status = 'accepted', responded_at = NOW() "
            "WHERE id = %s AND driver_id = %s AND status = 'pending' AND expires_at > NOW() RETURNING id",
            (offer_id, uid),
        )
        if not cur.fetchone():
            conn.rollback()
            return error("This ride request is no longer available.", 409)

        if dstatus == "online":
            cur.execute(
                "UPDATE driver_state SET status = 'on_trip', updated_at = NOW() WHERE driver_id = %s",
                (uid,),
            )

        cur.execute("UPDATE trips SET vehicle_id = %s WHERE id = %s", (driver_vehicle_id(cur, uid), trip_id))

        cur.execute(
            "UPDATE trip_offers SET status = 'taken', responded_at = NOW() "
            "WHERE trip_id = %s AND id <> %s AND status = 'pending'",
            (trip_id, offer_id),
        )
    conn.commit()
    invalidate_driver_overview(uid)
    if dlat is not None and not queued:
        try:
            record_driver_heartbeat(get_redis(), str(uid), ride_type, dlat, dlng, available=False)
        except Exception:
            log.exception("offer_accept: supply update skipped")
    return jsonify({"ok": True, "status": "accepted", "queued": queued})


@app.post("/api/driver/offers/<int:offer_id>/reject")
@driver_only
def driver_offer_reject(conn, uid, offer_id):
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE trip_offers SET status = 'rejected', responded_at = NOW() "
            "WHERE id = %s AND driver_id = %s AND status = 'pending' RETURNING id",
            (offer_id, uid),
        )
        if not cur.fetchone():
            return error("Offer not found or already answered.", 404)
    conn.commit()
    return jsonify({"ok": True})
WAIT_FREE_MIN = int(os.getenv("WAIT_FREE_MIN") or "2")
WAIT_RATE_PER_MIN = int(os.getenv("WAIT_RATE_PER_MIN") or "1")


def driver_spot(cur, uid):
    """Where the driver is right now: live Redis, then a recent DB position."""
    live = live_get(uid)
    if live:
        return live["lat"], live["lng"]
    cur.execute(
        "SELECT lat, lng FROM driver_state WHERE driver_id = %s "
        "AND last_seen > NOW() - make_interval(secs => %s)",
        (uid, float(NEARBY_STALE_SECONDS)),
    )
    return cur.fetchone() or (None, None)


def mark_spot(cur, uid):
    """GPS sent with the Arrived/Complete tap, else the last known position."""
    data = body_dict()
    coords = valid_coords(data.get("lat"), data.get("lng")) if data.get("lat") is not None else None
    return coords or driver_spot(cur, uid)


def marked_points(cur, trip_code):
    """Where the driver marked arrived/dropped, and how far that was from the booked point."""
    cur.execute(
        "SELECT arrived_lat, arrived_lng, pickup_lat, pickup_lng, "
        "dropped_lat, dropped_lng, drop_lat, drop_lng FROM trips WHERE trip_code = %s",
        (trip_code,),
    )
    r = cur.fetchone()

    def point(lat, lng, booked_lat, booked_lng):
        if lat is None or lng is None:
            return None
        return {"lat": lat, "lng": lng,
                "gap_m": round(haversine_km(lat, lng, booked_lat, booked_lng) * 1000)}

    return {"arrived_point": point(*r[0:4]), "dropped_point": point(*r[4:8])}


EARLY_END_RADIUS_KM = float(os.getenv("EARLY_END_RADIUS_KM") or "0.3")


def queue_fare_refund(cur, trip_id, wanted):
    """Queues a card refund, capped at what the card paid. Returns the amount."""
    cur.execute(
        "SELECT payment_intent, amount - COALESCE((SELECT SUM(amount) FROM trip_fare_refunds "
        "WHERE trip_id = %s), 0) FROM trip_payments "
        "WHERE trip_id = %s AND status = 'booked' ORDER BY id DESC LIMIT 1",
        (trip_id, trip_id),
    )
    row = cur.fetchone()
    amount = round(min(wanted, float(row[1])), 2) if row else 0.0
    if amount <= 0:
        return 0.0
    cur.execute(
        "INSERT INTO trip_fare_refunds (trip_id, payment_intent, amount) VALUES (%s, %s, %s)",
        (trip_id, row[0], amount),
    )
    return amount


def apply_early_end(cur, trip, point):
    """Lowers the fare if the trip ended short of the drop. Call with the trip row locked."""
    row = trip_edit_row(cur, trip["id"])
    drop = (row["dlat"], row["dlng"])
    if haversine_km(point[0], point[1], *drop) <= EARLY_END_RADIUS_KM:
        return

    cur.execute("SELECT waiting_fee FROM trips WHERE id = %s", (trip["id"],))
    ride_fare = float(row["fare"] or 0) - float(cur.fetchone()[0])  # waiting is not recalculated

    quote = price_trip_edit(trip, {**row, "fare": ride_fare}, "drop", point)
    if quote is None:  # route service gave mixed results: charge in proportion to distance
        pickup = (row["plat"], row["plng"])
        ratio = min(1.0, haversine_km(*pickup, *point) / max(haversine_km(*pickup, *drop), 0.05))
        products = get_pricing_products()
        prod = next((x for x in products if x["id"] == trip["ride_type"]), products[0])
        floor = (prod["min_fare"] * pricing_city(*pickup)[1] + prod["booking_fee"]) * (1 + PRICING_GST_RATE)
        quote = {
            "new_fare": round(max(min(ride_fare, floor), ride_fare * ratio), 2),
            "distance_km": round(float(row["km"] or 0) * ratio, 2),
            "duration_min": round(float(row["min"] or 0) * ratio, 1),
        }

    saved = round(ride_fare - quote["new_fare"], 2)
    if saved <= 0:
        return

    extra = float(row["cash_extra"])
    refund = 0.0
    if row["method"] == "online":
        used = min(extra, saved)  # first cancel any unpaid cash top-up
        extra -= used
        refund = queue_fare_refund(cur, trip["id"], round(saved - used, 2))

    cur.execute(
        """
        UPDATE trips SET
            fare_before_early_end = rider_total,
            early_refund = %s,
            rider_total = rider_total - %s,
            distance_time_fare = GREATEST(distance_time_fare - %s, 0),
            distance_km = %s, duration_min = %s, cash_extra = %s
        WHERE id = %s
        """,
        (refund, saved, round(saved / (1 + PRICING_GST_RATE), 2),
         quote["distance_km"], quote["duration_min"], round(extra, 2), trip["id"]),
    )


def early_end_info(cur, trip_code):
    cur.execute(
        "SELECT fare_before_early_end, rider_total, early_refund FROM trips WHERE trip_code = %s",
        (trip_code,),
    )
    before, after, refund = cur.fetchone()
    if before is None:
        return {"early_end": None}
    return {"early_end": {"old_fare": money(before), "new_fare": money(after), "refund": money(refund)}}


def waiting_info(cur, trip_code):
    cur.execute(
        "SELECT status, waiting_fee, waiting_minutes, "
        "EXTRACT(EPOCH FROM (COALESCE(started_at, NOW()) - arrived_at)) "
        "FROM trips WHERE trip_code = %s",
        (trip_code,),
    )
    status, fee, mins, secs = cur.fetchone()
    secs = max(0, int(float(secs or 0)))
    if status == "arrived":  # live value, not billed yet
        mins = max(secs // 60 - WAIT_FREE_MIN, 0)
        fee = mins * WAIT_RATE_PER_MIN
    return {
        "seconds": secs,
        "free_seconds": WAIT_FREE_MIN * 60,
        "rate_per_min": WAIT_RATE_PER_MIN,
        "minutes": mins,
        "fee": money(fee),
    }
# ===========================================================================
# DRIVER ACTIVE TRIP: arrived -> PIN -> start -> complete
# ===========================================================================
ARRIVE_RADIUS_KM = float(os.getenv("ARRIVE_RADIUS_KM") or "0")  # 0 = don't check (easy testing)
TRIP_OTP_MAX_ATTEMPTS = int(os.getenv("TRIP_OTP_MAX_ATTEMPTS") or "5")


def driver_active_trip(cur, uid):
    cur.execute(
        """
        SELECT t.trip_code, t.status, t.pickup_address, t.pickup_lat, t.pickup_lng,
               t.drop_address, t.drop_lat, t.drop_lng, t.distance_km, t.duration_min,
               t.driver_payout, t.surge_amount, t.tip, t.rider_note,
               rt.name, ru.username,
               (SELECT ROUND(AVG(stars), 2) FROM trip_ratings WHERE ratee_id = t.rider_id),
               (SELECT COUNT(*) FROM trips x WHERE x.rider_id = t.rider_id AND x.status = 'completed'),
               ds.lat, ds.lng, t.payment_method, t.rider_total, t.cash_extra, t.coins_used
        FROM trips t
        JOIN app_users ru ON ru.id = t.rider_id
        LEFT JOIN ride_types rt ON rt.slug = t.ride_type
        LEFT JOIN driver_state ds ON ds.driver_id = t.driver_id
        WHERE t.driver_id = %s AND t.status IN ('accepted', 'arrived', 'in_progress')
        ORDER BY CASE t.status WHEN 'in_progress' THEN 1 WHEN 'arrived' THEN 2 ELSE 3 END,
                 t.accepted_at ASC NULLS LAST
        LIMIT 1
        """,
        (uid,),
    )
    r = cur.fetchone()
    if not r:
        return None
    waiting = waiting_info(cur, r[0])
    return {
        "waiting": waiting,
        **marked_points(cur, r[0]),
        "trip_code": r[0], "status": r[1],
        "pickup": {"address": r[2], "lat": r[3], "lng": r[4]},
        "drop": {"address": r[5], "lat": r[6], "lng": r[7]},
        "distance_km": money(r[8]), "duration_min": money(r[9]),
        "payout": money(r[10]), "surge": money(r[11]), "tip": money(r[12]),
        "note": r[13] or "", "ride_name": r[14] or "", "rider_name": r[15],
        "rider_rating": float(r[16]) if r[16] is not None else None,
        "rider_trips": int(r[17] or 0),
        "driver_lat": r[18], "driver_lng": r[19],
        "payment_method": r[20],
        "collect_cash": (money(max((r[21] or 0) - r[23], 0)) if r[20] == "cash"
                         else money(waiting["fee"] + float(r[22]))),
    }
    


def other_ride_in_progress(cur, uid, trip_id):
    cur.execute(
        "SELECT 1 FROM trips WHERE driver_id = %s AND status = 'in_progress' AND id <> %s",
        (uid, trip_id),
    )
    return cur.fetchone() is not None


def _free_driver(cur, uid):
    cur.execute(
        "UPDATE driver_state SET status = 'online', updated_at = NOW() "
        "WHERE driver_id = %s AND status = 'on_trip' "
        "AND NOT EXISTS (SELECT 1 FROM trips WHERE driver_id = %s "
        "AND status IN ('accepted', 'arrived', 'in_progress')) "
        "RETURNING lat, lng",
        (uid, uid),
    )
    pos = cur.fetchone()
    cur.execute("SELECT ride_type FROM driver_profile WHERE user_id = %s", (uid,))
    prof = cur.fetchone()
    if enforce_dues_limit(cur, uid):
        pos = None  # stops _supply_back_online from re-adding them
    return pos, (prof[0] if prof else None)


def _supply_back_online(uid, pos, ride_type):
    if pos and pos[0] is not None and ride_type:
        try:
            record_driver_heartbeat(get_redis(), str(uid), ride_type, pos[0], pos[1], available=True)
        except Exception:
            log.exception("trip: supply update skipped")


@app.get("/api/driver/trip/active")
@driver_only
def driver_trip_active(conn, uid):
    with conn.cursor() as cur:
        trip = driver_active_trip(cur, uid)
    resp = jsonify({"ok": True, "trip": trip})
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/driver/trip/<trip_code>/arrived")
@driver_only
def driver_trip_arrived(conn, uid, trip_code):
    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["driver_id"] != uid:
            return error("Trip not found.", 404)
        if other_ride_in_progress(cur, uid, trip["id"]):
            return error("Complete your current trip first.", 409)
        if trip["status"] == "accepted":
            lat, lng = mark_spot(cur, uid)
            if ARRIVE_RADIUS_KM > 0:
                if (lat is None
                        or haversine_km(lat, lng, trip["pickup_lat"], trip["pickup_lng"]) > ARRIVE_RADIUS_KM):
                    conn.rollback()
                    return error("You are too far from the pickup point.", 409)
            cur.execute(
                "UPDATE trips SET status = 'arrived', arrived_at = NOW(), "
                "arrived_lat = %s, arrived_lng = %s, "
                "arrived_pickup_lat = pickup_lat, arrived_pickup_lng = pickup_lng WHERE id = %s",
                (lat, lng, trip["id"]),
            )
        elif trip["status"] != "arrived":
            return error("This trip is not waiting for pickup.", 409)
        payload = driver_active_trip(cur, uid)
    conn.commit()
    return jsonify({"ok": True, "trip": payload})


@app.post("/api/driver/trip/<trip_code>/start")
@driver_only
def driver_trip_start(conn, uid, trip_code):
    code = re.sub(r"\D", "", str(body_dict().get("otp") or ""))
    if len(code) != 4:
        return error("Enter the 4-digit PIN.")
    try:
        r = get_redis()
    except ConfigError:
        r = None
    fail_key = f"trip:otp:fail:{trip_code}"
    try:
        if r is not None:
            used = r.get(fail_key)
            if used and int(used) >= TRIP_OTP_MAX_ATTEMPTS:
                return error("Too many incorrect PINs. Please try again in a few minutes.", 429)
    except Exception:
        log.exception("trip_start: attempt check skipped")

    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["driver_id"] != uid:
            return error("Trip not found.", 404)
        if other_ride_in_progress(cur, uid, trip["id"]):
            return error("Complete your current trip first.", 409)
        if trip["status"] == "in_progress":
            payload = driver_active_trip(cur, uid)
        elif trip["status"] != "arrived":
            return error("Mark that you have arrived at the pickup first.", 409)
        else:
            if not hmac.compare_digest(str(trip["start_otp"] or ""), code):
                conn.rollback()
                try:
                    if r is not None and r.incr(fail_key) == 1:
                        r.expire(fail_key, 900)
                except Exception:
                    log.exception("trip_start: could not count failed PIN")
                return error("Incorrect PIN. Ask the rider to check their PIN.", 400)
            cur.execute(
                """
                UPDATE trips t SET status = 'in_progress', started_at = NOW(),
                    waiting_minutes = w.mins,
                    waiting_fee = w.mins * %s,
                    rider_total = COALESCE(t.rider_total, 0) + w.mins * %s
                FROM (SELECT GREATEST(FLOOR(EXTRACT(EPOCH FROM
                             (NOW() - COALESCE(arrived_at, NOW()))) / 60) - %s, 0)::int AS mins
                      FROM trips WHERE id = %s) w
                WHERE t.id = %s
                """,
                (WAIT_RATE_PER_MIN, WAIT_RATE_PER_MIN, WAIT_FREE_MIN, trip["id"], trip["id"]),
            )
            payload = driver_active_trip(cur, uid)
    conn.commit()
    try:
        if r is not None:
            r.delete(fail_key)
    except Exception:
        pass
    return jsonify({"ok": True, "trip": payload})


@app.post("/api/driver/trip/<trip_code>/complete")
@driver_only
def driver_trip_complete(conn, uid, trip_code):
    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["driver_id"] != uid:
            return error("Trip not found.", 404)
        if trip["status"] != "in_progress":
            return error("Start the trip with the rider's PIN first.", 409)
        lat, lng = mark_spot(cur, uid)
        if lat is None:
            return error("Turn on location to end the trip.", 409)
        apply_early_end(cur, trip, (lat, lng))
        cur.execute(
            """
            UPDATE trips SET status = 'completed', completed_at = NOW(),
                dropped_lat = %s, dropped_lng = %s
            WHERE id = %s
            RETURNING driver_payout, tip, distance_km, pickup_address, drop_address, rider_total
            """,
            (lat, lng, trip["id"]),
        )
        payout, tip, dist, pickup_addr, drop_addr, rider_total = cur.fetchone()
        cur.execute("SELECT payment_method, waiting_fee, cash_extra, coins_used FROM trips WHERE id = %s",
                    (trip["id"],))
        method, waiting_fee, cash_extra, coins_used = cur.fetchone()
        if method == "online":
            entry, amount = "trip", payout - tip - waiting_fee - cash_extra
        else:  # driver already holds the cash, so he owes the commission
            amount = -((rider_total or 0) - coins_used - (payout - tip))
            entry = "fee" if amount <= 0 else "trip"
        cur.execute(
            "INSERT INTO wallet_ledger (driver_id, entry_type, amount, trip_id) "
            "VALUES (%s, %s, %s, %s) ON CONFLICT DO NOTHING",
            (uid, entry, amount, trip["id"]),
        )
        pos, ride_type = _free_driver(cur, uid)
        went_offline = driver_due(cur, uid) > DRIVER_MAX_DUES
    with conn.cursor() as cur:
        early = early_end_info(cur, trip_code)
        marks = marked_points(cur, trip_code)
    conn.commit()
    invalidate_driver_overview(uid)
    _supply_back_online(uid, pos, ride_type)
    process_partial_refunds()
    return jsonify({
        "ok": True,
        "summary": {
            **early,
            **marks,
            "trip_code": trip_code,
            "payment_method": method,
            "collect_cash": (money(max((rider_total or 0) - coins_used, 0)) if method == "cash"
                             else money(waiting_fee + cash_extra)),
            "waiting_fee": money(waiting_fee),
            "fare": money(rider_total if rider_total is not None else payout),
            "payout": money(payout), "tip": money(tip),
            "distance_km": money(dist), "pickup": pickup_addr, "drop": drop_addr,
        },
    })


@app.post("/api/driver/trip/<trip_code>/cancel")
@driver_only
def driver_trip_cancel(conn, uid, trip_code):
    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["driver_id"] != uid:
            return error("Trip not found.", 404)
        if trip["status"] not in ("accepted", "arrived"):
            return error("You can't cancel once the trip has started.", 409)
        trip = requeue_trip(cur, trip, uid)
        pos, ride_type = _free_driver(cur, uid)
        advance_dispatch(cur, trip)
    conn.commit()
    invalidate_driver_overview(uid)
    _supply_back_online(uid, pos, ride_type)
    return jsonify({"ok": True, "status": "cancelled"})
# ===========================================================================
# PAYOUT SETTLE + UBER-STYLE EMAIL + PDF RECEIPT
# ===========================================================================
import base64
from html import escape
from io import BytesIO

FRONTEND_URL = (os.getenv("FRONTEND_URL") or "https://vista-ridee.vercel.app").rstrip("/")


def _ist_text(dt):
    return dt.astimezone(IST).strftime("%d %b %Y, %I:%M %p IST") if dt else "-"


def _rupees(v, symbol="₹"):
    return f"{symbol}{float(v):,.2f}"


def build_payout_pdf(p):
    """PDF receipt as bytes. Uses 'Rs.' because built-in PDF fonts have no rupee glyph."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    grey = colors.HexColor("#6b6b6b")
    line = colors.HexColor("#e5e5e5")
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm,
        topMargin=16 * mm, bottomMargin=16 * mm,
        title=f"Vistaride payout receipt {p['reference']}", author="Vistaride",
    )
    brand = ParagraphStyle("brand", fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=colors.white)
    title = ParagraphStyle("title", fontName="Helvetica-Bold", fontSize=18, leading=22)
    muted = ParagraphStyle("muted", fontName="Helvetica", fontSize=10, leading=14, textColor=grey)
    amount = ParagraphStyle("amount", fontName="Helvetica-Bold", fontSize=34, leading=40)

    header = Table([[Paragraph("Vistaride", brand)]], colWidths=[doc.width])
    header.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.black),
        ("LEFTPADDING", (0, 0), (-1, -1), 14),
        ("TOPPADDING", (0, 0), (-1, -1), 12),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 12),
    ]))

    fee_text = "Free" if float(p["fee"]) <= 0 else f"- {_rupees(p['fee'], 'Rs. ')}"
    rows = [
        ["Reference", p["reference"]],
        ["Payout type", "Instant payout"],
        ["Requested on", p["requested_at"]],
        ["Paid on", p["paid_at"]],
        ["Account holder", p["holder_name"] or "-"],
        ["Bank", f"{p['bank_name']} ••{p['last4']}"],
        ["IFSC", p["ifsc"] or "-"],
        ["Amount", _rupees(p["amount"], "Rs. ")],
        ["Instant transfer fee", fee_text],
        ["Amount sent to you", _rupees(p["net"], "Rs. ")],
    ]
    table = Table(rows, colWidths=[doc.width * 0.42, doc.width * 0.58])
    table.setStyle(TableStyle([
        ("FONTNAME", (0, 0), (0, -1), "Helvetica"),
        ("FONTNAME", (1, 0), (1, -1), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, -1), 10),
        ("TEXTCOLOR", (0, 0), (0, -1), grey),
        ("ALIGN", (1, 0), (1, -1), "RIGHT"),
        ("LINEBELOW", (0, 0), (-1, -2), 0.5, line),
        ("LINEABOVE", (0, -1), (-1, -1), 1, colors.black),
        ("FONTSIZE", (0, -1), (-1, -1), 12),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))

    doc.build([
        header, Spacer(1, 14),
        Paragraph("Payout receipt", title), Spacer(1, 4),
        Paragraph(f"Hi {escape(p['driver_name'])}, your money has been sent to your bank account.", muted),
        Spacer(1, 16),
        Paragraph(_rupees(p["net"], "Rs. "), amount),
        Paragraph("sent to your bank account", muted),
        Spacer(1, 18), table, Spacer(1, 22),
        Paragraph(
            "This is a system generated receipt and does not need a signature. "
            "Banks can take a little time to show the credit. "
            f"Keep the reference {p['reference']} if you need help from Vistaride support.",
            muted,
        ),
    ])
    return buf.getvalue()


def build_payout_email_html(p):
    def row(label, value, bold=False, top=False):
        border = "border-top:2px solid #000;" if top else "border-bottom:1px solid #eee;"
        weight = "700" if bold else "500"
        return (
            f'<tr><td style="padding:12px 0;{border}color:#6b6b6b;font-size:14px">{escape(label)}</td>'
            f'<td style="padding:12px 0;{border}text-align:right;font-size:14px;font-weight:{weight}">{value}</td></tr>'
        )

    fee_text = "Free" if float(p["fee"]) <= 0 else f"- {_rupees(p['fee'])}"
    rows = "".join([
        row("Reference", escape(p["reference"])),
        row("Requested on", escape(p["requested_at"])),
        row("Paid on", escape(p["paid_at"])),
        row("Account holder", escape(p["holder_name"] or "-")),
        row("Bank", escape(f"{p['bank_name']} ••{p['last4']}")),
        row("Amount", _rupees(p["amount"])),
        row("Instant transfer fee", fee_text),
        row("You received", _rupees(p["net"]), bold=True, top=True),
    ])
    return f"""\
<!doctype html>
<html><body style="margin:0;padding:0;background:#f6f6f6;font-family:Helvetica,Arial,sans-serif;color:#000">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f6f6f6;padding:24px 0">
<tr><td align="center">
  <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;background:#fff">
    <tr><td style="background:#000;padding:20px 28px">
      <span style="color:#fff;font-size:22px;font-weight:700;letter-spacing:.5px">Vistaride</span>
    </td></tr>
    <tr><td style="padding:32px 28px 8px">
      <p style="margin:0 0 8px;font-size:15px;color:#6b6b6b">Hi {escape(p['driver_name'])},</p>
      <h1 style="margin:0 0 4px;font-size:30px;line-height:36px">{_rupees(p['net'])} is on its way</h1>
      <p style="margin:0;font-size:15px;color:#6b6b6b">
        We sent your payout to {escape(p['bank_name'])} ••{escape(p['last4'])}.
      </p>
    </td></tr>
    <tr><td style="padding:20px 28px 8px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">{rows}</table>
    </td></tr>
    <tr><td style="padding:20px 28px 8px">
      <a href="{FRONTEND_URL}/driver/overview"
         style="display:inline-block;background:#000;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:14px 26px;border-radius:8px">
        View your earnings
      </a>
    </td></tr>
    <tr><td style="padding:16px 28px 0">
      <p style="margin:0;font-size:13px;color:#6b6b6b">
        Your receipt is attached to this email as a PDF. Banks can take a little time to show the credit.
      </p>
    </td></tr>
    <tr><td style="padding:24px 28px 32px">
      <p style="margin:0;font-size:12px;color:#9a9a9a;border-top:1px solid #eee;padding-top:16px">
        You received this email because a payout was made from your Vistaride driver account.
        If you did not request it, contact Vistaride support right away.
      </p>
    </td></tr>
  </table>
</td></tr>
</table>
</body></html>"""


def send_payout_email(to_email, p):
    """Runs in a background thread. Never raises: a mail problem must not affect the payout."""
    try:
        api_key = os.getenv("RESEND_API_KEY")
        sender = os.getenv("RESEND_FROM") or "Vistaride Payouts<payouts@resend.dev>"
        if not api_key:
            log.warning("payout email: RESEND_API_KEY is not configured, skipping")
            return
        pdf = build_payout_pdf(p)
        res = requests.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={
                "from": sender,
                "to": [to_email],
                "subject": f"Your Vistaride payout of {_rupees(p['net'])} has been sent",
                "html": build_payout_email_html(p),
                "attachments": [
                    {
                        "filename": f"Vistaride-payout-{p['reference']}.pdf",
                        "content": base64.b64encode(pdf).decode(),
                    }
                ],
            },
            timeout=20,
        )
        log.debug("payout email: status=%s body=%s", res.status_code, res.text[:300])
        res.raise_for_status()
    except Exception:
        log.exception("payout email: failed to send")


PAYOUT_SETTLE_DELAY_MIN = int(os.getenv("PAYOUT_SETTLE_DELAY_MIN") or "10")
PAYOUT_SETTLE_BATCH = int(os.getenv("PAYOUT_SETTLE_BATCH") or "50")


def settle_payout(conn, payout_id, result):
    """
    Marks one 'processing' payout as paid/failed inside the caller's transaction.
    Returns (driver_id, mail) where mail is (email, data) or None.
    Raises LookupError if the payout is missing or already settled.
    The caller must commit.
    """
    with conn.cursor() as cur:
        cur.execute(
            "SELECT driver_id, amount, fee, created_at, method_id FROM payouts "
            "WHERE id = %s AND status = 'processing' FOR UPDATE",
            (payout_id,),
        )
        row = cur.fetchone()
        if not row:
            raise LookupError(payout_id)
        driver_id, amount, fee, created_at, method_id = row

        cur.execute(
            "UPDATE payouts SET status = %s, paid_at = CASE WHEN %s = 'paid' THEN NOW() END "
            "WHERE id = %s RETURNING paid_at",
            (result, result, payout_id),
        )
        paid_at = cur.fetchone()[0]

        if result == "failed":
            cur.execute(
                "INSERT INTO wallet_ledger (driver_id, entry_type, amount, payout_id) "
                "VALUES (%s, 'adjustment', %s, %s)",
                (driver_id, amount, payout_id),
            )

        cur.execute(
            """
            SELECT COALESCE(NULLIF(dp.full_name, ''), u.username), u.email,
                   pm.provider_name, pm.last4, pm.holder_name, pm.ifsc
            FROM app_users u
            LEFT JOIN driver_profile dp ON dp.user_id = u.id
            LEFT JOIN payout_methods pm ON pm.id = %s
            WHERE u.id = %s
            """,
            (method_id, driver_id),
        )
        info = cur.fetchone()

        cur.execute(
            "INSERT INTO notifications (user_id, kind, title, body) VALUES (%s, 'payout', %s, %s)",
            (
                driver_id,
                "Payout sent" if result == "paid" else "Payout failed",
                f"₹{amount} has been sent to your bank account."
                if result == "paid"
                else f"₹{amount} was returned to your balance. Please check your bank details.",
            ),
        )

    mail = None
    if result == "paid" and info and info[1]:
        mail = (
            info[1],
            {
                "reference": f"VRP{payout_id:08d}",
                "driver_name": info[0] or "Driver",
                "amount": amount,
                "fee": fee,
                "net": amount - fee,
                "requested_at": _ist_text(created_at),
                "paid_at": _ist_text(paid_at),
                "bank_name": info[2] or "Bank account",
                "last4": info[3] or "",
                "holder_name": info[4] or "",
                "ifsc": info[5] or "",
            },
        )
    return driver_id, mail


@app.route("/api/payouts/settle-due", methods=["GET", "POST"])
def payout_settle_due():
    """Cron target (no auth): marks every payout 'processing' for N+ minutes as paid and emails the driver."""
    conn = None
    settled, skipped = [], 0
    try:
        conn = db_connect()
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id FROM payouts
                WHERE status = 'processing' AND created_at < NOW() - make_interval(mins => %s)
                ORDER BY id LIMIT %s
                """,
                (PAYOUT_SETTLE_DELAY_MIN, PAYOUT_SETTLE_BATCH),
            )
            ids = [r[0] for r in cur.fetchall()]
        conn.rollback()  # end the read transaction before the per-payout ones

        for pid in ids:
            try:
                driver_id, mail = settle_payout(conn, pid, "paid")
                conn.commit()
            except LookupError:   # another run settled it first
                conn.rollback()
                skipped += 1
                continue
            except Exception:
                conn.rollback()
                log.exception("settle-due: payout %s failed", pid)
                skipped += 1
                continue
            invalidate_driver_overview(driver_id)
            if mail:
                _pool.submit(send_payout_email, mail[0], mail[1])
            settled.append(pid)
        return jsonify({"ok": True, "settled": settled, "skipped": skipped})
    except Exception:
        log.exception("settle-due failed")
        return error("Could not run settlement.", 500)
    finally:
        if conn:
            conn.close()
import csv
from io import StringIO

TRIP_WHEN = "COALESCE(t.completed_at, t.cancelled_at, t.requested_at)"
TRIP_FROM = """
FROM trips t
JOIN app_users u ON u.id = t.rider_id
LEFT JOIN trip_ratings r ON r.trip_id = t.id AND r.rater_id = t.rider_id
LEFT JOIN ride_types rt ON rt.slug = t.ride_type
"""
TRIP_COLS = f"""
t.trip_code, {TRIP_WHEN}, u.username, r.stars, t.pickup_address, t.pickup_lat, t.pickup_lng,
t.drop_address, t.drop_lat, t.drop_lng, t.distance_km,
EXTRACT(EPOCH FROM (t.completed_at - t.started_at)) / 60, t.duration_min,
CASE WHEN t.status = 'completed' THEN t.driver_payout ELSE 0 END, t.tip, t.status,
t.base_fare,
CASE WHEN t.commission_rate IS NULL THEN t.distance_time_fare
     ELSE t.rider_total - t.surge_amount - t.toll - t.base_fare END,
t.surge_amount, t.toll,
CASE WHEN t.commission_rate IS NULL THEN t.service_fee
     ELSE t.rider_total + t.tip - t.driver_payout END,
t.cancelled_by, rt.name, r.comment, r.compliments, t.rider_note, t.payment_method, t.rider_total,
t.arrived_lat, t.arrived_lng, t.dropped_lat, t.dropped_lng
"""
TRIP_SORTS = {
    "newest": f"{TRIP_WHEN} DESC",
    "oldest": f"{TRIP_WHEN} ASC",
    "earnings": "t.driver_payout DESC",
    "distance": "t.distance_km DESC NULLS LAST",
}
TRIP_TABS = {
    "all": ["completed", "cancelled", "accepted", "arrived", "in_progress"],
    "completed": ["completed"],
    "cancelled": ["cancelled"],
    "active": ["accepted", "arrived", "in_progress"],
}


def trip_range():
    start = parse_iso_date(request.args.get("from")) or ist_week_start().date()
    end = parse_iso_date(request.args.get("to")) or start + timedelta(days=6)
    return start, end


def trip_where(uid, with_tab=True):
    start, end = trip_range()
    sql = f"WHERE t.driver_id = %s AND ({TRIP_WHEN} AT TIME ZONE 'Asia/Kolkata')::date BETWEEN %s AND %s"
    args = [uid, start, end]
    q = (request.args.get("q") or "").strip()[:60].lstrip("#")
    if q:
        sql += " AND (t.trip_code ILIKE %s OR u.username ILIKE %s OR t.pickup_address ILIKE %s OR t.drop_address ILIKE %s)"
        args += [f"%{q}%"] * 4
    if request.args.get("tips") == "1":
        sql += " AND t.tip > 0"
    min_fare = request.args.get("min_fare", type=float)
    if min_fare:
        sql += " AND t.driver_payout >= %s"
        args.append(min_fare)
    if with_tab:
        sql += " AND t.status = ANY(%s)"
        args.append(TRIP_TABS.get(request.args.get("status"), TRIP_TABS["all"]))
    return sql, args


def trip_json(r):
    return {
        "code": r[0], "at": r[1].isoformat() if r[1] else None, "passenger": r[2], "stars": r[3],
        "pickup": {"address": r[4], "lat": r[5], "lng": r[6]},
        "drop": {"address": r[7], "lat": r[8], "lng": r[9]},
        "distance_km": money(r[10]), "duration_min": round(float(r[11] or r[12] or 0)),
        "payout": money(r[13]), "tip": money(r[14]), "status": r[15],
        "base": money(r[16]), "distance_time": money(r[17]), "surge": money(r[18]),
        "toll": money(r[19]), "service_fee": money(r[20]), "cancelled_by": r[21],
        "ride_name": r[22] or "", "comment": r[23] or "", "compliments": r[24] or [], "note": r[25] or "",
        "payment_method": r[26], "fare": money(r[27]),
        "arrived_point": {"lat": r[28], "lng": r[29]} if r[28] is not None else None,
        "dropped_point": {"lat": r[30], "lng": r[31]} if r[30] is not None else None,
    }


def no_store(payload):
    resp = jsonify(payload)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/api/driver/trips")
@driver_only
def driver_trips(conn, uid):
    page = max(1, request.args.get("page", 1, type=int))
    per_page = 7
    order = TRIP_SORTS.get(request.args.get("sort"), TRIP_SORTS["newest"])
    base_sql, base_args = trip_where(uid, with_tab=False)
    sql, args = trip_where(uid)
    with conn.cursor() as cur:
        cur.execute(f"SELECT t.status, COUNT(*) {TRIP_FROM} {base_sql} GROUP BY t.status", base_args)
        by_status = dict(cur.fetchall())
        counts = {k: sum(by_status.get(s, 0) for s in v) for k, v in TRIP_TABS.items()}
        total = counts.get(request.args.get("status"), counts["all"])
        pages = max(1, math.ceil(total / per_page))
        page = min(page, pages)
        cur.execute(
            f"SELECT {TRIP_COLS} {TRIP_FROM} {sql} ORDER BY {order} LIMIT %s OFFSET %s",
            args + [per_page, (page - 1) * per_page],
        )
        items = [trip_json(r) for r in cur.fetchall()]
    return no_store({"ok": True, "items": items, "counts": counts, "total": total,
                     "page": page, "pages": pages, "per_page": per_page})


@app.get("/api/driver/activity")
@driver_only
def driver_activity(conn, uid):
    start, end = trip_range()
    begin = datetime(start.year, start.month, start.day, tzinfo=IST)
    finish = datetime(end.year, end.month, end.day, tzinfo=IST) + timedelta(days=1)
    where = f"WHERE t.driver_id = %s AND {TRIP_WHEN} >= %s AND {TRIP_WHEN} < %s"
    args = (uid, begin, finish)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT COUNT(*) FILTER (WHERE status = 'completed'),
                   COUNT(*) FILTER (WHERE status = 'cancelled' AND cancelled_by = 'driver'),
                   COUNT(*) FILTER (WHERE status = 'cancelled' AND cancelled_by <> 'driver'),
                   COALESCE(SUM(distance_km) FILTER (WHERE status = 'completed'), 0),
                   COALESCE(SUM(driver_payout) FILTER (WHERE status = 'completed'), 0),
                   COALESCE(SUM(tip) FILTER (WHERE status = 'completed'), 0),
                   COALESCE(SUM(EXTRACT(EPOCH FROM (completed_at - started_at))), 0)
            FROM trips t {where}
            """,
            args,
        )
        done, by_driver, by_other, km, earned, tips, driving = cur.fetchone()
        cur.execute(
            """
            SELECT COALESCE(SUM(GREATEST(EXTRACT(EPOCH FROM (
                LEAST(COALESCE(ended_at, NOW()), %s) - GREATEST(started_at, %s))), 0)), 0)
            FROM driver_online_sessions WHERE driver_id = %s
            """,
            (finish, begin, uid),
        )
        online = cur.fetchone()[0]
        cur.execute(f"SELECT {TRIP_COLS} {TRIP_FROM} {where} ORDER BY {TRIP_WHEN} DESC LIMIT 500", args)
        trips = [trip_json(r) for r in cur.fetchall()]
        cur.execute(
            """
            SELECT t.completed_at, 'Trip #' || t.trip_code || ' completed', t.trip_code
            FROM trips t WHERE t.driver_id = %s AND t.status = 'completed'
            UNION ALL
            SELECT t.cancelled_at, 'Trip #' || t.trip_code || ' cancelled', t.trip_code
            FROM trips t WHERE t.driver_id = %s AND t.status = 'cancelled'
            UNION ALL
            SELECT r.created_at, u.username || ' left a ' || r.stars || '★ review', t.trip_code
            FROM trip_ratings r JOIN trips t ON t.id = r.trip_id JOIN app_users u ON u.id = r.rater_id
            WHERE r.ratee_id = %s
            ORDER BY 1 DESC NULLS LAST LIMIT 30
            """,
            (uid, uid, uid),
        )
        feed = [{"at": a.isoformat() if a else None, "text": t, "code": c} for a, t, c in cur.fetchall()]
    completed_trips = [t for t in trips if t["status"] == "completed"]
    return no_store({
        "ok": True, "completed": done, "driver_cancelled": by_driver, "other_cancelled": by_other,
        "distance_km": money(km), "earnings": money(earned), "tips": money(tips),
        "driving_seconds": int(driving), "online_seconds": int(online),
        "last_trip": completed_trips[0] if completed_trips else None,
        "points": [t["pickup"] for t in completed_trips], "feed": feed,
    })


@app.get("/api/driver/trips/<trip_code>")
@driver_only
def driver_trip_detail(conn, uid, trip_code):
    with conn.cursor() as cur:
        cur.execute(
            f"SELECT {TRIP_COLS} {TRIP_FROM} WHERE t.driver_id = %s AND t.trip_code = %s",
            (uid, trip_code),
        )
        row = cur.fetchone()
    if not row:
        return error("Trip not found.", 404)
    return no_store({"ok": True, "trip": trip_json(row)})


def csv_safe(value):
    text = str(value)
    return "'" + text if text.startswith(("=", "+", "-", "@")) else text


@app.get("/api/driver/trips/export")
@driver_only
def driver_trips_export(conn, uid):
    sql, args = trip_where(uid)
    with conn.cursor() as cur:
        cur.execute(f"SELECT {TRIP_COLS} {TRIP_FROM} {sql} ORDER BY {TRIP_WHEN} DESC LIMIT 5000", args)
        rows = [trip_json(r) for r in cur.fetchall()]
    out = StringIO()
    writer = csv.writer(out)
    writer.writerow(["Trip ID", "Date (IST)", "Passenger", "Pickup", "Drop-off", "Distance km",
                     "Duration min", "Payout INR", "Tip INR", "Rating", "Status"])
    for t in rows:
        when = datetime.fromisoformat(t["at"]).astimezone(IST).strftime("%Y-%m-%d %H:%M") if t["at"] else ""
        writer.writerow([csv_safe(v) for v in (
            t["code"], when, t["passenger"], t["pickup"]["address"], t["drop"]["address"],
            t["distance_km"], t["duration_min"], t["payout"], t["tip"], t["stars"] or "", t["status"])])
    start, _ = trip_range()
    return no_store({"ok": True, "filename": f"vistaride-trips-{start.isoformat()}.csv", "csv": "\ufeff" + out.getvalue()})
# ===========================================================================
# TRIP AUDIO
# ===========================================================================
AUDIO_MAX_PART_BYTES = 2 * 1024 * 1024
AUDIO_MAX_PARTS = 720                 # 6 hours of 30s parts
AUDIO_UPLOAD_GRACE_MIN = 10           # late parts accepted after the ride ends
AUDIO_RETENTION_DAYS = int(os.getenv("AUDIO_RETENTION_DAYS") or "30")
AUDIO_SESSION_RE = re.compile(r"^[a-f0-9]{16}$")
AUDIO_MIME_TYPES = ("audio/webm", "audio/mp4", "audio/ogg")


def ensure_audio_schema(conn):
    with conn.cursor() as cur:
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS trip_audio_parts (
                trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
                user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
                session_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                mime_type TEXT NOT NULL,
                content BYTEA NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (trip_id, user_id, session_id, seq)
            )
            """
        )
        cur.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS audio_urls TEXT[]")
    conn.commit()


def audio_fernet():
    key = os.getenv("AUDIO_ENC_KEY")
    if not key:
        raise ConfigError("AUDIO_ENC_KEY is not configured.")
    try:
        return Fernet(key.encode())
    except (ValueError, TypeError):
        raise ConfigError("AUDIO_ENC_KEY is invalid.")


def audio_admin_allowed():
    token = os.getenv("AUDIO_ADMIN_TOKEN") or ""
    supplied = request.headers.get("X-Admin-Token", "")
    return bool(token) and hmac.compare_digest(supplied.encode(), token.encode())


@app.post("/api/trips/<trip_code>/audio")
@session_required
def trip_audio_upload(trip_code):
    data = body_dict()
    session_id = str(data.get("session_id") or "")
    mime = str(data.get("mime_type") or "").split(";")[0].strip().lower()
    seq = data.get("seq")
    if (not AUDIO_SESSION_RE.match(session_id) or mime not in AUDIO_MIME_TYPES
            or not isinstance(seq, int) or not 0 <= seq < AUDIO_MAX_PARTS):
        return error("Invalid audio part.")
    encoded = str(data.get("data") or "")
    if len(encoded) > AUDIO_MAX_PART_BYTES * 4 // 3 + 4:
        return error("Audio part is too large.", 413)
    try:
        audio = base64.b64decode(encoded, validate=True)
    except ValueError:
        return error("Invalid audio data.")
    if not audio:
        return error("Empty audio part.")

    uid = int(g.session_user["user_id"])
    conn = None
    try:
        conn = db_connect()
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id FROM trips
                WHERE trip_code = %s AND (rider_id = %s OR driver_id = %s)
                  AND (status = 'in_progress'
                       OR (status = 'completed'
                           AND completed_at > NOW() - make_interval(mins => %s)))
                """,
                (trip_code, uid, uid, AUDIO_UPLOAD_GRACE_MIN),
            )
            trip = cur.fetchone()
            if not trip:
                return error("This trip is not accepting audio.", 409)
            cur.execute(
                """
                INSERT INTO trip_audio_parts
                    (trip_id, user_id, session_id, seq, mime_type, content)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT DO NOTHING
                """,
                (trip[0], uid, session_id, seq, mime,
                 psycopg2.Binary(audio_fernet().encrypt(audio))),
            )
            base = (os.getenv("PUBLIC_API_URL") or request.host_url).rstrip("/")
            link = f"{base}/api/admin/trips/{trip_code}/audio/{session_id}"
            cur.execute(
                "UPDATE trips SET audio_urls = array_append(audio_urls, %s) "
                "WHERE id = %s AND NOT (%s = ANY(COALESCE(audio_urls, '{}')))",
                (link, trip[0], link),
            )
        conn.commit()
        return jsonify({"ok": True, "seq": seq})
    except ConfigError as e:
        return error(str(e), 500)
    except Exception:
        log.exception("trip_audio: upload failed")
        return error("Could not save audio.", 500)
    finally:
        if conn:
            conn.close()


@app.get("/api/admin/trips/<trip_code>/audio")
def trip_audio_list(trip_code):
    if not audio_admin_allowed():
        return error("Not allowed.", 403)
    conn = db_connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT a.session_id, u.user_type, u.username, COUNT(*), MIN(a.created_at)
                FROM trip_audio_parts a
                JOIN trips t ON t.id = a.trip_id
                JOIN app_users u ON u.id = a.user_id
                WHERE t.trip_code = %s
                GROUP BY 1, 2, 3 ORDER BY 5
                """,
                (trip_code,),
            )
            items = [
                {"session_id": r[0], "role": r[1], "username": r[2],
                 "parts": r[3], "started": r[4].isoformat()}
                for r in cur.fetchall()
            ]
    finally:
        conn.close()
    return jsonify({"ok": True, "recordings": items})


@app.get("/api/admin/trips/<trip_code>/audio/<session_id>")
def trip_audio_download(trip_code, session_id):
    if not audio_admin_allowed():
        return error("Not allowed.", 403)
    if not AUDIO_SESSION_RE.match(session_id):
        return error("Invalid recording id.")
    conn = db_connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT a.content, a.mime_type FROM trip_audio_parts a
                JOIN trips t ON t.id = a.trip_id
                WHERE t.trip_code = %s AND a.session_id = %s
                ORDER BY a.seq
                """,
                (trip_code, session_id),
            )
            rows = cur.fetchall()
        if not rows:
            return error("Recording not found.", 404)
        f = audio_fernet()
        audio = b"".join(f.decrypt(bytes(r[0])) for r in rows)
    finally:
        conn.close()
    mime = rows[0][1]
    ext = mime.split("/")[1]
    return Response(audio, mimetype=mime, headers={
        "Content-Disposition": f'attachment; filename="trip-audio-{session_id}.{ext}"',
        "Cache-Control": "no-store",
    })


@app.get("/api/driver/trips/<trip_code>/audio")
@driver_only
def driver_trip_audio_list(conn, uid, trip_code):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT a.session_id, u.user_type
            FROM trip_audio_parts a
            JOIN trips t ON t.id = a.trip_id
            JOIN app_users u ON u.id = a.user_id
            WHERE t.trip_code = %s AND t.driver_id = %s
            GROUP BY a.session_id, u.user_type
            ORDER BY MIN(a.created_at)
            """,
            (trip_code, uid),
        )
        items = [{"session_id": r[0], "role": r[1]} for r in cur.fetchall()]
    return no_store({"ok": True, "recordings": items})


@app.get("/api/driver/trips/<trip_code>/audio/<session_id>")
@driver_only
def driver_trip_audio_play(conn, uid, trip_code, session_id):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT a.content, a.mime_type FROM trip_audio_parts a
            JOIN trips t ON t.id = a.trip_id
            WHERE t.trip_code = %s AND t.driver_id = %s AND a.session_id = %s
            ORDER BY a.seq
            """,
            (trip_code, uid, session_id),
        )
        rows = cur.fetchall()
    if not rows:
        return error("Recording not found.", 404)
    f = audio_fernet()
    audio = b"".join(f.decrypt(bytes(r[0])) for r in rows)
    return no_store({"ok": True, "mime_type": rows[0][1], "data": base64.b64encode(audio).decode()})


@app.post("/api/admin/trips/audio/purge")
def trip_audio_purge():
    """Run daily from cron."""
    if not audio_admin_allowed():
        return error("Not allowed.", 403)
    conn = db_connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM trip_audio_parts WHERE created_at < NOW() - make_interval(days => %s)",
                (AUDIO_RETENTION_DAYS,),
            )
            deleted = cur.rowcount
            cur.execute(
                "UPDATE trips t SET audio_urls = NULL WHERE audio_urls IS NOT NULL "
                "AND NOT EXISTS (SELECT 1 FROM trip_audio_parts a WHERE a.trip_id = t.id)"
            )
        conn.commit()
    finally:
        conn.close()
    return jsonify({"ok": True, "deleted_parts": deleted})
import stripe

stripe.api_key = os.getenv("STRIPE_SECRET_KEY")
PAYMENTS_CRON_TOKEN = os.getenv("PAYMENTS_CRON_TOKEN") or ""
DRIVER_MAX_DUES = float(os.getenv("DRIVER_MAX_DUES") or "500")
DUES_MIN_PAYMENT = 50


def ensure_payment_schema(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(727402)")
        cur.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'cash'")
        cur.execute(
            "SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() "
            "AND table_name = 'trips' AND column_name = 'commission_rate'"
        )
        if not cur.fetchone():
            # Old trips keep commission_rate NULL (old formula). New trips default to 25%.
            cur.execute("ALTER TABLE trips ADD COLUMN commission_rate NUMERIC(5,4)")
            cur.execute("ALTER TABLE trips ALTER COLUMN commission_rate SET DEFAULT 0.25")
            cur.execute("DROP VIEW IF EXISTS driver_daily_earnings")
            cur.execute("ALTER TABLE trips DROP COLUMN driver_payout")
            cur.execute(
                """
                ALTER TABLE trips ADD COLUMN driver_payout NUMERIC(10,2) GENERATED ALWAYS AS (
                    CASE WHEN commission_rate IS NULL
                         THEN base_fare + distance_time_fare + surge_amount + toll + tip - service_fee
                         ELSE ROUND(COALESCE(rider_total, 0) * (1 - commission_rate), 2) + tip
                    END) STORED
                """
            )
            cur.execute(
                """
                CREATE VIEW driver_daily_earnings AS
                SELECT driver_id,
                       (completed_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
                       COUNT(*) AS trips,
                       SUM(driver_payout) AS earnings,
                       SUM(tip) AS tips,
                       SUM(surge_amount) AS surge,
                       SUM(distance_km) AS distance_km
                FROM trips
                WHERE status = 'completed' AND driver_id IS NOT NULL
                GROUP BY 1, 2
                """
            )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS trip_payments (
                id BIGSERIAL PRIMARY KEY,
                rider_id BIGINT NOT NULL REFERENCES app_users(id),
                session_id TEXT NOT NULL UNIQUE,
                payment_intent TEXT,
                amount NUMERIC(10,2) NOT NULL,
                booking JSONB NOT NULL,
                trip_id BIGINT REFERENCES trips(id),
                status TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','booked','refund_due','refunded','expired')),
                refund_id TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS driver_due_payments (
                id BIGSERIAL PRIMARY KEY,
                driver_id BIGINT NOT NULL REFERENCES app_users(id),
                session_id TEXT NOT NULL UNIQUE,
                amount NUMERIC(10,2) NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ")
        for column in ("arrived_lat", "arrived_lng", "dropped_lat", "dropped_lng"):
            cur.execute(f"ALTER TABLE trips ADD COLUMN IF NOT EXISTS {column} DOUBLE PRECISION")
        for column in ("fare_before_early_end", "early_refund"):
            cur.execute(f"ALTER TABLE trips ADD COLUMN IF NOT EXISTS {column} NUMERIC(10,2)")
        cur.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS waiting_minutes INTEGER NOT NULL DEFAULT 0")
        cur.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS waiting_fee NUMERIC(10,2) NOT NULL DEFAULT 0")
        for column in ("original_pickup_lat", "original_pickup_lng", "original_drop_lat", "original_drop_lng"):
            cur.execute(f"ALTER TABLE trips ADD COLUMN IF NOT EXISTS {column} DOUBLE PRECISION")
        cur.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS cash_extra NUMERIC(10,2) NOT NULL DEFAULT 0")
        cur.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS edit_count INTEGER NOT NULL DEFAULT 0")
        # pickup as it was when the driver tapped Arrived (the rider can move it slightly afterwards)
        for column in ("arrived_pickup_lat", "arrived_pickup_lng"):
            cur.execute(f"ALTER TABLE trips ADD COLUMN IF NOT EXISTS {column} DOUBLE PRECISION")
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS waiting_disputes (
                trip_id BIGINT PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
                status TEXT NOT NULL CHECK (status IN ('refunded','manual_pending')),
                waiting_fee NUMERIC(10,2) NOT NULL,
                driver_debit NUMERIC(10,2) NOT NULL,
                gap_m INTEGER NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS driver_push_subscriptions (
                endpoint TEXT PRIMARY KEY,
                driver_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
                subscription JSONB NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS trip_fare_refunds (
                id BIGSERIAL PRIMARY KEY,
                trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
                payment_intent TEXT NOT NULL,
                amount NUMERIC(10,2) NOT NULL,
                refund_id TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        ensure_coin_schema(cur)
    conn.commit()
    log.info("startup: payment schema ready")


def return_url(path, query):
    """Where Stripe sends the browser back. Only our own front ends are allowed."""
    origin = request.headers.get("Origin")
    base = origin if origin in ALLOWED_ORIGINS else FRONTEND_URL
    path = str(path or "/")
    if not re.fullmatch(r"/[A-Za-z0-9_\-/]*", path) or path.startswith("//"):
        path = "/"
    return f"{base}{path}?{query}"


def new_checkout(label, amount, success_url, cancel_url, email):
    return stripe.checkout.Session.create(
        mode="payment",
        line_items=[{
            "price_data": {
                "currency": "inr",
                "product_data": {"name": label},
                "unit_amount": int(round(float(amount) * 100)),  # paise
            },
            "quantity": 1,
        }],
        customer_email=email or None,
        success_url=success_url,
        cancel_url=cancel_url,
        expires_at=int(time.time()) + 1860,  # Stripe's minimum is 30 minutes
    )


def trip_paid_online(conn, trip_code):
    with conn.cursor() as cur:
        cur.execute("SELECT payment_method FROM trips WHERE trip_code = %s", (trip_code,))
        row = cur.fetchone()
    return bool(row) and row[0] == "online"


def process_partial_refunds():
    conn = None
    try:
        conn = db_connect()
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, payment_intent, amount FROM trip_fare_refunds "
                "WHERE refund_id IS NULL LIMIT 20 FOR UPDATE SKIP LOCKED"
            )
            for row_id, intent, amount in cur.fetchall():
                try:
                    refund = stripe.Refund.create(
                        payment_intent=intent,
                        amount=int(round(float(amount) * 100)),
                        idempotency_key=f"fare-refund-{row_id}",
                    )
                    cur.execute("UPDATE trip_fare_refunds SET refund_id = %s WHERE id = %s", (refund.id, row_id))
                except Exception:
                    log.exception("partial refund %s failed, will retry", row_id)
        conn.commit()
    except Exception:
        log.exception("process_partial_refunds failed")
        if conn:
            conn.rollback()
    finally:
        if conn:
            conn.close()


def process_refunds():
    process_partial_refunds()
    conn = None
    try:
        conn = db_connect()
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT p.id, p.payment_intent FROM trip_payments p
                LEFT JOIN trips t ON t.id = p.trip_id
                WHERE p.status = 'refund_due' OR (p.status = 'booked' AND t.status = 'cancelled')
                LIMIT 20
                FOR UPDATE OF p SKIP LOCKED
                """
            )
            for pay_id, intent in cur.fetchall():
                try:
                    refund = stripe.Refund.create(
                        payment_intent=intent, idempotency_key=f"trip-refund-{pay_id}"
                    )
                    cur.execute(
                        "UPDATE trip_payments SET status = 'refunded', refund_id = %s, updated_at = NOW() "
                        "WHERE id = %s",
                        (refund.id, pay_id),
                    )
                except Exception:
                    log.exception("refund failed for payment %s, will retry", pay_id)
                    cur.execute(
                        "UPDATE trip_payments SET status = 'refund_due', updated_at = NOW() WHERE id = %s",
                        (pay_id,),
                    )
        conn.commit()
    except Exception:
        log.exception("process_refunds failed")
        if conn:
            conn.rollback()
    finally:
        if conn:
            conn.close()


def cancel_stale_searches(cur, rider_id=None):
    cur.execute(
        "UPDATE trips SET status = 'cancelled', cancelled_by = 'system', cancelled_at = NOW() "
        "WHERE status = 'requested' AND requested_at < NOW() - make_interval(secs => %s) "
        "AND (%s::bigint IS NULL OR rider_id = %s)",
        (float(DISPATCH_TOTAL_SEC), rider_id, rider_id),
    )


# ------------------------- rider: pay first, then book -------------------------
@app.post("/api/payments/checkout")
@rider_db
def payment_checkout(conn, uid):
    data = body_dict()
    quote_id = str(data.get("quote_id") or "").strip()
    ride_id = str(data.get("ride_id") or "").strip()
    pickup = data.get("pickup") or {}
    drop = data.get("drop") or {}
    p = valid_coords(pickup.get("lat"), pickup.get("lng"))
    d = valid_coords(drop.get("lat"), drop.get("lng"))
    if not re.fullmatch(r"[A-Za-z0-9_\-]{8,32}", quote_id) or not ride_id or not p or not d:
        return error("Missing or invalid booking details.")
    if not stripe.api_key:
        return error("Online payment is not configured.", 500)

    raw = get_redis().get(f"pricing:quote:{quote_id}")
    if not raw:
        return error("This price has expired. Please search again.", 404)
    quote = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    # The amount always comes from our stored quote, never from the browser.
    chosen = next((x for x in quote.get("rides", []) if x["id"] == ride_id), None)
    if not chosen or not chosen.get("available"):
        return error("No drivers are available for this ride type right now.", 409)
    route = quote.get("route") or {}
    if latlng_to_cell(*p) != route.get("pickup_h3") or latlng_to_cell(*d) != route.get("drop_h3"):
        return error("Locations do not match the quoted price. Please search again.")

    with conn.cursor() as cur:
        cancel_stale_searches(cur, uid)
        cur.execute(
            "SELECT 1 FROM trips WHERE rider_id = %s AND status = ANY(%s)",
            (uid, list(ACTIVE_TRIP_STATUSES)),
        )
        if cur.fetchone():
            conn.commit()
            return error("You already have an active ride.", 409)

    path = data.get("return_path")
    with conn.cursor() as cur:
        coins = coins_for_fare(cur, uid, chosen["fare"], STRIPE_MIN_INR)
    payable = round(float(chosen["fare"]) - coins, 2)
    if payable <= 0:
        conn.rollback()
        return jsonify({"ok": True, "covered": True})
    session = new_checkout(
        "Vistaride trip",
        payable,
        return_url(path, "pay=success&session_id={CHECKOUT_SESSION_ID}"),
        return_url(path, "pay=cancelled"),
        g.session_user.get("email"),
    )
    booking = {
        "quote_id": quote_id,
        "ride_id": ride_id,
        "pickup": {"lat": p[0], "lng": p[1], "address": str(pickup.get("address") or "Pickup location")[:300]},
        "drop": {"lat": d[0], "lng": d[1], "address": str(drop.get("address") or "Dropoff location")[:300]},
        "route": route,
        "chosen": chosen,
        "coins": coins,
    }
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO trip_payments (rider_id, session_id, amount, booking) VALUES (%s, %s, %s, %s)",
            (uid, session.id, payable, Json(booking)),
        )
    conn.commit()
    return jsonify({"ok": True, "url": session.url})


def insert_online_trip(cur, uid, booking):
    pickup, drop = booking["pickup"], booking["drop"]
    route, chosen = booking["route"], booking["chosen"]
    b = chosen.get("breakdown") or {}
    trip_code = "VR" + secrets.token_hex(4).upper()
    cur.execute(
        """
        INSERT INTO trips
            (trip_code, rider_id, ride_type, quote_id, pickup_address, pickup_lat, pickup_lng,
             drop_address, drop_lat, drop_lng, distance_km, duration_min, surge_multiplier,
             rider_total, base_fare, distance_time_fare, surge_amount, toll, service_fee, payment_method)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'online')
        """,
        (
            trip_code, uid, booking["ride_id"], booking["quote_id"],
            pickup["address"], pickup["lat"], pickup["lng"],
            drop["address"], drop["lat"], drop["lng"],
            route.get("distance_km"), route.get("traffic_duration_min"),
            chosen.get("upfront_multiplier") or 1, chosen.get("fare"),
            b.get("base", 0),
            float(b.get("distance", 0)) + float(b.get("time", 0)) + float(b.get("minimum_fare_adjustment", 0)),
            b.get("surge", 0), b.get("toll", 0), b.get("booking_fee", 0),
        ),
    )
    return lock_trip(cur, trip_code)


@app.post("/api/payments/confirm")
@rider_db
def payment_confirm(conn, uid):
    session_id = str(body_dict().get("session_id") or "")[:255]
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, status, booking, trip_id FROM trip_payments "
            "WHERE session_id = %s AND rider_id = %s FOR UPDATE",
            (session_id, uid),
        )
        row = cur.fetchone()
        if not row:
            return error("Payment not found.", 404)
        pay_id, status, booking, trip_id = row
        if booking.get("kind") == "prepay":
            return error("Payment not found.", 404)

        if status == "booked":  # page reloaded: do not book twice
            cur.execute("SELECT trip_code, status FROM trips WHERE id = %s", (trip_id,))
            trip_code, trip_status = cur.fetchone()
            conn.commit()
            return jsonify({"ok": True, "status": trip_status, "trip_code": trip_code})
        if status in ("refund_due", "refunded"):
            return jsonify({"ok": True, "status": "refunded"})
        if status == "expired":
            return error("This payment session has expired. Please search again.", 409)

        session = stripe.checkout.Session.retrieve(session_id)
        if session.payment_status != "paid":
            return error("Payment was not completed, so no ride was booked.", 409)

        cancel_stale_searches(cur, uid)
        cur.execute(
            "SELECT 1 FROM trips WHERE rider_id = %s AND status = ANY(%s)",
            (uid, list(ACTIVE_TRIP_STATUSES)),
        )
        if cur.fetchone():
            cur.execute(
                "UPDATE trip_payments SET status = 'refund_due', payment_intent = %s, updated_at = NOW() "
                "WHERE id = %s",
                (session.payment_intent, pay_id),
            )
            conn.commit()
            process_refunds()
            return jsonify({"ok": True, "status": "refunded"})

        coins = booking.get("coins") or 0
        lock_coins(cur, uid)
        if coins > coin_balance(cur, uid):  # coins were spent elsewhere meanwhile
            cur.execute(
                "UPDATE trip_payments SET status = 'refund_due', payment_intent = %s, updated_at = NOW() "
                "WHERE id = %s",
                (session.payment_intent, pay_id),
            )
            conn.commit()
            process_refunds()
            return jsonify({"ok": True, "status": "refunded"})

        trip = insert_online_trip(cur, uid, booking)
        redeem_coins(cur, uid, trip["id"], coins)
        cur.execute(
            "UPDATE trip_payments SET status = 'booked', trip_id = %s, payment_intent = %s, "
            "updated_at = NOW() WHERE id = %s",
            (trip["id"], session.payment_intent, pay_id),
        )
        advance_dispatch(cur, trip)
    conn.commit()
    try:
        record_booking_conversion_cell(get_redis(), booking["route"].get("pickup_h3"), booking["ride_id"])
    except Exception:
        log.exception("payment_confirm: conversion tracking skipped")
    return jsonify({"ok": True, "status": "searching", "trip_code": trip["trip_code"]})


# ------------------------- rider: prepay a cash trip -------------------------
def apply_prepayment(cur, session_id):
    """Turns a paid prepayment into an online trip. Safe to call twice. Caller commits.
    Returns None (not a prepayment), 'unpaid', 'paid', 'refunded' or 'expired'."""
    cur.execute(
        "SELECT t.trip_code FROM trip_payments p JOIN trips t ON t.id = p.trip_id "
        "WHERE p.session_id = %s AND p.booking->>'kind' = 'prepay'",
        (session_id,),
    )
    row = cur.fetchone()
    if not row:
        return None

    # lock order is always trip first, then payment
    trip = lock_trip(cur, row[0])
    cur.execute("SELECT id, status, amount FROM trip_payments WHERE session_id = %s FOR UPDATE", (session_id,))
    pay_id, status, amount = cur.fetchone()
    if status != "pending":
        return {"booked": "paid", "refund_due": "refunded"}.get(status, status)

    session = stripe.checkout.Session.retrieve(session_id)
    if session.payment_status != "paid":
        return "unpaid"

    cur.execute("SELECT payment_method, rider_total - waiting_fee - coins_used FROM trips WHERE id = %s", (trip["id"],))
    method, fare = cur.fetchone()
    # trip ended, or already paid by another session: give the money back
    usable = (trip["status"] in ACTIVE_TRIP_STATUSES and method == "cash"
              and abs(float(fare) - float(amount)) < 0.01)

    cur.execute(
        "UPDATE trip_payments SET status = %s, payment_intent = %s, updated_at = NOW() WHERE id = %s",
        ("booked" if usable else "refund_due", session.payment_intent, pay_id),
    )
    if not usable:
        return "refunded"

    cur.execute("UPDATE trips SET payment_method = 'online' WHERE id = %s", (trip["id"],))
    if trip["driver_id"]:
        cur.execute(
            "INSERT INTO notifications (user_id, kind, title, body) VALUES (%s, 'payment', %s, %s)",
            (trip["driver_id"], "Rider paid online",
             f"Don't collect the ₹{amount} fare for trip {trip['trip_code']}. Waiting charges are still cash."),
        )
    return "paid"


@app.post("/api/rides/request/<trip_code>/prepay")
@rider_db
def ride_prepay(conn, uid, trip_code):
    if not stripe.api_key:
        return error("Online payment is not configured.", 500)

    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)  # also stops double clicks creating two sessions
        if not trip or trip["rider_id"] != uid:
            return error("Ride not found.", 404)
        if trip["status"] not in ACTIVE_TRIP_STATUSES:
            return error("This ride can no longer be paid online.", 409)
        cur.execute("SELECT payment_method, rider_total - waiting_fee - coins_used FROM trips WHERE id = %s", (trip["id"],))
        method, fare = cur.fetchone()
        if method != "cash":
            return error("This ride is already paid.", 409)
        if float(fare) < STRIPE_MIN_INR:
            return error("This amount is too small to pay online. Please pay in cash.", 409)

        # reuse an unfinished checkout instead of opening a second one
        cur.execute(
            "SELECT session_id FROM trip_payments WHERE trip_id = %s AND status = 'pending' "
            "AND booking->>'kind' = 'prepay' ORDER BY id DESC LIMIT 1",
            (trip["id"],),
        )
        row = cur.fetchone()
        if row:
            old = stripe.checkout.Session.retrieve(row[0])
            if old.payment_status == "paid":
                result = apply_prepayment(cur, row[0])
                conn.commit()
                if result == "refunded":
                    process_refunds()
                return jsonify({"ok": True, "status": result})
            if old.status == "open":
                conn.commit()
                return jsonify({"ok": True, "url": old.url})
            cur.execute("UPDATE trip_payments SET status = 'expired' WHERE session_id = %s", (row[0],))

        path = body_dict().get("return_path")
        session = new_checkout(
            "Vistaride trip fare",
            fare,
            return_url(path, f"code={trip['trip_code']}&prepay_session={{CHECKOUT_SESSION_ID}}"),
            return_url(path, f"code={trip['trip_code']}&prepay=cancelled"),
            g.session_user.get("email"),
        )
        cur.execute(
            "INSERT INTO trip_payments (rider_id, session_id, amount, booking, trip_id) "
            "VALUES (%s, %s, %s, %s, %s)",
            (uid, session.id, fare, Json({"kind": "prepay"}), trip["id"]),
        )
    conn.commit()
    return jsonify({"ok": True, "url": session.url})


@app.post("/api/payments/prepay/confirm")
@rider_db
def ride_prepay_confirm(conn, uid):
    session_id = str(body_dict().get("session_id") or "")[:255]
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM trip_payments WHERE session_id = %s AND rider_id = %s", (session_id, uid))
        result = apply_prepayment(cur, session_id) if cur.fetchone() else None
    conn.commit()
    if result is None:
        return error("Payment not found.", 404)
    if result == "refunded":
        process_refunds()
    return jsonify({"ok": True, "status": result})


# ------------------------- driver: pay commission on cash trips -------------------------
def driver_due(cur, uid):
    cur.execute("SELECT COALESCE(SUM(amount), 0) FROM wallet_ledger WHERE driver_id = %s", (uid,))
    return max(0.0, -float(cur.fetchone()[0]))


def settle_due_payment(cur, session_id):
    """Credits the driver once if Stripe says this dues session is paid."""
    cur.execute(
        "SELECT id, driver_id, amount FROM driver_due_payments "
        "WHERE session_id = %s AND status = 'pending' FOR UPDATE",
        (session_id,),
    )
    row = cur.fetchone()
    if not row:
        return None
    session = stripe.checkout.Session.retrieve(session_id)
    if session.payment_status != "paid":
        if session.status == "expired":
            cur.execute("UPDATE driver_due_payments SET status = 'expired' WHERE id = %s", (row[0],))
        return None
    cur.execute("UPDATE driver_due_payments SET status = 'paid' WHERE id = %s", (row[0],))
    cur.execute(
        "INSERT INTO wallet_ledger (driver_id, entry_type, amount) VALUES (%s, 'adjustment', %s)",
        (row[1], row[2]),
    )
    return row[1]


@app.get("/api/driver/dues")
@driver_only
def driver_dues(conn, uid):
    with conn.cursor() as cur:
        due = driver_due(cur, uid)
    return jsonify({"ok": True, "due": money(due), "limit": DRIVER_MAX_DUES})


@app.post("/api/driver/dues/checkout")
@driver_only
def driver_dues_checkout(conn, uid):
    with conn.cursor() as cur:
        due = driver_due(cur, uid)
    if due < DUES_MIN_PAYMENT:
        return error(f"Online payment is available once you owe ₹{DUES_MIN_PAYMENT} or more.", 409)
    path = body_dict().get("return_path")
    session = new_checkout(
        "Vistaride commission dues",
        due,
        return_url(path, "dues_session={CHECKOUT_SESSION_ID}"),
        return_url(path, "dues=cancelled"),
        g.session_user.get("email"),
    )
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO driver_due_payments (driver_id, session_id, amount) VALUES (%s, %s, %s)",
            (uid, session.id, round(due, 2)),
        )
    conn.commit()
    return jsonify({"ok": True, "url": session.url})


@app.post("/api/driver/dues/confirm")
@driver_only
def driver_dues_confirm(conn, uid):
    session_id = str(body_dict().get("session_id") or "")[:255]
    with conn.cursor() as cur:
        cur.execute(
            "SELECT 1 FROM driver_due_payments WHERE session_id = %s AND driver_id = %s", (session_id, uid)
        )
        if not cur.fetchone():
            return error("Payment not found.", 404)
        settle_due_payment(cur, session_id)
        due = driver_due(cur, uid)
    conn.commit()
    invalidate_driver_overview(uid)
    return jsonify({"ok": True, "due": money(due)})


# ------------------------- cron safety net: run every 5 minutes -------------------------
@app.post("/api/payments/reconcile")
def payments_reconcile():
    supplied = request.headers.get("X-Admin-Token", "")
    if not PAYMENTS_CRON_TOKEN or not hmac.compare_digest(supplied.encode(), PAYMENTS_CRON_TOKEN.encode()):
        return error("Not allowed.", 403)
    conn = db_connect()
    try:
        with conn.cursor() as cur:
            cancel_stale_searches(cur)
            conn.commit()
            # Paid but never booked (tab closed): refund. Unpaid and old: close the session.
            cur.execute(
                "SELECT id, session_id FROM trip_payments "
                "WHERE status = 'pending' AND created_at < NOW() - INTERVAL '10 minutes' LIMIT 50"
            )
            for pay_id, session_id in cur.fetchall():
                try:
                    if apply_prepayment(cur, session_id) not in (None, "unpaid"):
                        conn.commit()
                        continue
                    cur.execute(
                        "SELECT 1 FROM trip_payments WHERE id = %s AND status = 'pending' "
                        "FOR UPDATE SKIP LOCKED", (pay_id,)
                    )
                    if not cur.fetchone():
                        continue
                    session = stripe.checkout.Session.retrieve(session_id)
                    if session.payment_status == "paid":
                        new_status = "refund_due"
                    else:
                        if session.status == "open":
                            stripe.checkout.Session.expire(session_id)
                        new_status = "expired"
                    cur.execute(
                        "UPDATE trip_payments SET status = %s, payment_intent = %s, updated_at = NOW() "
                        "WHERE id = %s",
                        (new_status, session.payment_intent, pay_id),
                    )
                    conn.commit()
                except Exception:
                    conn.rollback()
                    log.exception("reconcile: payment %s failed", pay_id)
            # Drivers who paid their dues but closed the tab
            cur.execute("SELECT session_id FROM driver_due_payments WHERE status = 'pending' LIMIT 50")
            for (session_id,) in cur.fetchall():
                try:
                    driver_id = settle_due_payment(cur, session_id)
                    conn.commit()
                    if driver_id:
                        invalidate_driver_overview(driver_id)
                except Exception:
                    conn.rollback()
                    log.exception("reconcile: dues session failed")
    finally:
        conn.close()
    process_refunds()
    return jsonify({"ok": True})
# ===========================================================================
# IN-APP TRIP CHAT (WebSocket + end-to-end encryption)
# The server only ever stores public keys and ciphertext.
# ===========================================================================
from flask_sock import Sock
from simple_websocket import ConnectionClosed

app.config["SOCK_SERVER_OPTIONS"] = {
    "ping_interval": 25,
    "max_message_size": 8192,
    "cors_allowed_origins": ALLOWED_ORIGINS,
}
sock = Sock(app)

CHAT_STATUSES = ("accepted", "arrived", "in_progress")
CHAT_TICKET_TTL = 30
CHAT_ID_RE = re.compile(r"^[A-Za-z0-9\-]{8,40}$")
CHAT_B64_RE = re.compile(r"^[A-Za-z0-9+/]+={0,2}$")
_chat_rooms = {}  # trip_id -> set of ChatClient (per process)
_chat_lock = threading.Lock()


def ensure_chat_schema(conn):
    with conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(727403)")
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS trip_chat_keys (
                trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK (role IN ('rider','driver')),
                public_key TEXT NOT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (trip_id, role)
            );
            CREATE TABLE IF NOT EXISTS trip_chat_messages (
                id BIGSERIAL PRIMARY KEY,
                trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK (role IN ('rider','driver')),
                client_id TEXT NOT NULL,
                sender_key TEXT NOT NULL,
                recipient_key TEXT NOT NULL,
                iv TEXT NOT NULL,
                ciphertext TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                read_at TIMESTAMPTZ,
                UNIQUE (trip_id, role, client_id)
            );
            CREATE INDEX IF NOT EXISTS idx_chat_trip ON trip_chat_messages (trip_id, id);
            """
        )
    conn.commit()


class ChatClient:
    def __init__(self, ws, role):
        self.ws, self.role = ws, role
        self.lock = threading.Lock()
        self.sent_at = []

    def send(self, payload):
        try:
            with self.lock:
                self.ws.send(json.dumps(payload))
        except Exception:
            log.debug("chat: send to closed socket skipped")


def chat_broadcast(trip_id, payload, only_role=None):
    with _chat_lock:
        clients = list(_chat_rooms.get(trip_id, ()))
    for c in clients:
        if only_role is None or c.role == only_role:
            c.send(payload)


def chat_online(trip_id, role):
    with _chat_lock:
        return any(c.role == role for c in _chat_rooms.get(trip_id, ()))


def chat_other(role):
    return "driver" if role == "rider" else "rider"


def chat_valid_b64(value, size=None, max_chars=6000):
    if not isinstance(value, str) or len(value) > max_chars or not CHAT_B64_RE.match(value):
        return False
    try:
        raw = base64.b64decode(value, validate=True)
    except ValueError:
        return False
    return size is None or len(raw) == size


def chat_message_json(r):
    return {
        "id": r[0], "role": r[1], "client_id": r[2], "sender_key": r[3],
        "recipient_key": r[4], "iv": r[5], "ct": r[6],
        "created_at": r[7].isoformat(), "read": r[8] is not None,
    }


CHAT_COLS = "id, role, client_id, sender_key, recipient_key, iv, ciphertext, created_at, read_at"


def chat_snapshot(cur, trip_id, role):
    cur.execute(
        f"SELECT {CHAT_COLS} FROM trip_chat_messages WHERE trip_id = %s ORDER BY id DESC LIMIT 200",
        (trip_id,),
    )
    messages = [chat_message_json(r) for r in reversed(cur.fetchall())]
    cur.execute(
        "SELECT public_key FROM trip_chat_keys WHERE trip_id = %s AND role = %s",
        (trip_id, chat_other(role)),
    )
    row = cur.fetchone()
    return {
        "messages": messages,
        "peer_key": row[0] if row else None,
        "peer_online": chat_online(trip_id, chat_other(role)),
    }


def chat_with_db(fn):
    conn = db_connect()
    try:
        with conn.cursor() as cur:
            result = fn(cur)
        conn.commit()
        return result
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


@app.post("/api/chat/<trip_code>/join")
@session_required
def chat_join(trip_code):
    """Registers this device's public key and returns history plus a one-time socket ticket."""
    public_key = body_dict().get("public_key")
    # uncompressed P-256 point: 65 bytes
    if not chat_valid_b64(public_key, size=65, max_chars=100):
        return error("Invalid public key.")
    uid = int(g.session_user["user_id"])

    def work(cur):
        cur.execute("SELECT id, rider_id, driver_id, status FROM trips WHERE trip_code = %s", (trip_code,))
        trip = cur.fetchone()
        if not trip or uid not in (trip[1], trip[2]):
            return None
        trip_id, rider_id, _, status = trip
        if status not in CHAT_STATUSES:
            return "closed"
        role = "rider" if uid == rider_id else "driver"
        cur.execute(
            """
            INSERT INTO trip_chat_keys (trip_id, role, public_key) VALUES (%s, %s, %s)
            ON CONFLICT (trip_id, role) DO UPDATE SET public_key = EXCLUDED.public_key, updated_at = NOW()
            """,
            (trip_id, role, public_key),
        )
        return trip_id, role, chat_snapshot(cur, trip_id, role)

    try:
        result = chat_with_db(work)
        if result is None:
            return error("Ride not found.", 404)
        if result == "closed":
            return error("Chat is closed for this ride.", 409)
        trip_id, role, snapshot = result
        ticket = secrets.token_urlsafe(24)
        get_redis().set(
            f"chat:ticket:{ticket}",
            json.dumps({"trip_id": trip_id, "role": role}),
            ex=CHAT_TICKET_TTL,
        )
    except ConfigError as e:
        return error(str(e), 500)
    except Exception:
        log.exception("chat_join failed")
        return error("Could not open the chat.", 500)

    chat_broadcast(trip_id, {"type": "key", "public_key": public_key}, only_role=chat_other(role))
    base = (os.getenv("PUBLIC_API_URL") or request.host_url).rstrip("/")
    if request.headers.get("X-Forwarded-Proto") == "https":
        base = re.sub(r"^http:", "https:", base)
    ws_url = re.sub(r"^http", "ws", base) + "/ws/chat"
    log.warning("chat: join ok, ws_url=%s", ws_url)
    resp = jsonify({"ok": True, "ticket": ticket, "ws_url": ws_url, **snapshot})
    resp.headers["Cache-Control"] = "no-store"
    return resp


def chat_save(trip_id, client, data):
    client_id = str(data.get("client_id") or "")
    if not (CHAT_ID_RE.match(client_id) and chat_valid_b64(data.get("iv"), size=12)
            and chat_valid_b64(data.get("ct"))):
        return client.send({"type": "error", "code": "invalid", "client_id": client_id})

    now = time.monotonic()
    client.sent_at = [t for t in client.sent_at if now - t < 10]
    if len(client.sent_at) >= 15:
        return client.send({"type": "error", "code": "slow_down", "client_id": client_id})
    client.sent_at.append(now)

    def work(cur):
        cur.execute("SELECT status FROM trips WHERE id = %s", (trip_id,))
        if cur.fetchone()[0] not in CHAT_STATUSES:
            return "closed"
        cur.execute("SELECT role, public_key FROM trip_chat_keys WHERE trip_id = %s", (trip_id,))
        keys = dict(cur.fetchall())
        if (data.get("sender_key") != keys.get(client.role)
                or data.get("recipient_key") != keys.get(chat_other(client.role))):
            return "stale_key"
        cur.execute(
            f"""
            INSERT INTO trip_chat_messages
                (trip_id, role, client_id, sender_key, recipient_key, iv, ciphertext)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (trip_id, role, client_id) DO UPDATE SET client_id = EXCLUDED.client_id
            RETURNING {CHAT_COLS}
            """,
            (trip_id, client.role, client_id, data["sender_key"], data["recipient_key"],
             data["iv"], data["ct"]),
        )
        return chat_message_json(cur.fetchone())

    result = chat_with_db(work)
    if isinstance(result, str):
        return client.send({"type": "error", "code": result, "client_id": client_id})
    chat_broadcast(trip_id, {"type": "msg", "message": result})


def chat_mark_read(trip_id, role, up_to):
    if not isinstance(up_to, int) or up_to <= 0:
        return

    def work(cur):
        cur.execute(
            "UPDATE trip_chat_messages SET read_at = NOW() "
            "WHERE trip_id = %s AND role = %s AND id <= %s AND read_at IS NULL",
            (trip_id, chat_other(role), up_to),
        )
        return cur.rowcount

    if chat_with_db(work):
        chat_broadcast(trip_id, {"type": "read", "up_to": up_to}, only_role=chat_other(role))


@sock.route("/ws/chat")
def chat_socket(ws):
    origin = request.headers.get("Origin")
    log.warning("chat: socket opened, origin=%s", origin)
    if origin not in ALLOWED_ORIGINS:
        log.warning("chat: origin rejected")
        return ws.close(1008, "origin not allowed")

    # The ticket travels in the first message so it never appears in URLs or logs.
    try:
        hello = json.loads(ws.receive(timeout=5) or "{}")
        key = f"chat:ticket:{hello.get('ticket')}"
        r = get_redis()
        raw = r.get(key)
        if not raw or r.delete(key) != 1:  # single use
            log.warning("chat: bad ticket, found=%s hello=%s", bool(raw), list(hello))
            return ws.close(1008, "bad ticket")
        info = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    except ConnectionClosed:
        return
    except Exception:
        log.exception("chat: auth failed")
        return ws.close(1011, "auth failed")

    trip_id, role = info["trip_id"], info["role"]
    peer = chat_other(role)
    client = ChatClient(ws, role)
    with _chat_lock:
        _chat_rooms.setdefault(trip_id, set()).add(client)
    client.send({"type": "ready"})
    chat_broadcast(trip_id, {"type": "presence", "online": True}, only_role=peer)

    try:
        while True:
            try:
                data = json.loads(ws.receive())
                kind = data.get("type")
            except (ValueError, TypeError, AttributeError):
                continue
            if kind == "msg":
                chat_save(trip_id, client, data)
            elif kind == "read":
                chat_mark_read(trip_id, role, data.get("up_to"))
            elif kind == "typing":
                chat_broadcast(trip_id, {"type": "typing"}, only_role=peer)
            elif kind == "sync":  # catches anything missed, e.g. with several workers
                snap = chat_with_db(lambda cur: chat_snapshot(cur, trip_id, role))
                snap.pop("peer_online")
                client.send({"type": "history", **snap})
    except ConnectionClosed as e:
        log.warning("chat: closed, role=%s reason=%s", role, e)
    except Exception:
        log.exception("chat: socket error")
    finally:
        with _chat_lock:
            room = _chat_rooms.get(trip_id, set())
            room.discard(client)
            if not room:
                _chat_rooms.pop(trip_id, None)
        if not chat_online(trip_id, role):
            chat_broadcast(trip_id, {"type": "presence", "online": False}, only_role=peer)
DROP_EDIT_MAX_KM = float(os.getenv("DROP_EDIT_MAX_KM") or "3")
PICKUP_EDIT_MAX_KM = float(os.getenv("PICKUP_EDIT_MAX_KM") or "5")
TRIP_MAX_EDITS = int(os.getenv("TRIP_MAX_EDITS") or "5")
ARRIVED_SMALL_MOVE_KM = 0.15
PICKUP_EDIT_STATUSES = ("requested", "accepted", "arrived")
DROP_EDIT_STATUSES = ("requested", "accepted", "arrived", "in_progress")


def trip_edit_row(cur, trip_id):
    cur.execute(
        """
        SELECT pickup_lat, pickup_lng, drop_lat, drop_lng,
               COALESCE(original_pickup_lat, pickup_lat), COALESCE(original_pickup_lng, pickup_lng),
               COALESCE(original_drop_lat, drop_lat), COALESCE(original_drop_lng, drop_lng),
               rider_total, distance_km, duration_min, surge_multiplier, payment_method,
               cash_extra, edit_count
        FROM trips WHERE id = %s
        """,
        (trip_id,),
    )
    keys = ("plat", "plng", "dlat", "dlng", "oplat", "oplng", "odlat", "odlng",
            "fare", "km", "min", "surge", "method", "cash_extra", "edits")
    return dict(zip(keys, cur.fetchone()))


def trip_edit_info(cur, trip):
    row = trip_edit_row(cur, trip["id"])
    left = max(0, TRIP_MAX_EDITS - row["edits"])
    return {
        "cash_extra": money(row["cash_extra"]),
        "edit": {
            "pickup_allowed": left > 0 and trip["status"] in PICKUP_EDIT_STATUSES,
            "drop_allowed": left > 0 and trip["status"] in DROP_EDIT_STATUSES,
            "original_pickup": {"lat": row["oplat"], "lng": row["oplng"]},
            "original_drop": {"lat": row["odlat"], "lng": row["odlng"]},
            "pickup_max_km": PICKUP_EDIT_MAX_KM,
            "drop_max_km": DROP_EDIT_MAX_KM,
            "left": left,
        },
    }


def route_estimate(origin, destination):
    key = os.getenv("GOOGLE_MAPS_API")
    if key:
        try:
            res = requests.post(
                "https://routes.googleapis.com/directions/v2:computeRoutes",
                headers={"X-Goog-Api-Key": key, "X-Goog-FieldMask": "routes.distanceMeters,routes.duration"},
                json={
                    "origin": {"location": {"latLng": {"latitude": origin[0], "longitude": origin[1]}}},
                    "destination": {"location": {"latLng": {"latitude": destination[0], "longitude": destination[1]}}},
                    "travelMode": "DRIVE",
                    "routingPreference": "TRAFFIC_AWARE",
                },
                timeout=TIMEOUT,
            )
            res.raise_for_status()
            route = res.json()["routes"][0]
            return route["distanceMeters"] / 1000.0, float(route["duration"].rstrip("s")) / 60.0, True
        except Exception:
            log.exception("route_estimate: routes api failed")
    km = haversine_km(origin[0], origin[1], destination[0], destination[1]) * ROAD_FACTOR
    return km, km / DEFAULT_SPEED_KMH * 60.0, False


def price_trip_edit(trip, row, field, point):
    old_pickup = (row["plat"], row["plng"])
    old_drop = (row["dlat"], row["dlng"])
    new_pickup = point if field == "pickup" else old_pickup
    new_drop = point if field == "drop" else old_drop
    old_job = _pool.submit(route_estimate, old_pickup, old_drop)
    new_job = _pool.submit(route_estimate, new_pickup, new_drop)
    old_km, old_min, old_real = old_job.result()
    new_km, new_min, new_real = new_job.result()
    if old_real != new_real:
        return None

    products = get_pricing_products()
    prod = next((x for x in products if x["id"] == trip["ride_type"]), products[0])
    city_mult = pricing_city(*new_pickup)[1]
    tax = 1 + PRICING_GST_RATE
    fare = float(row["fare"] or 0)
    delta = (
        prod["per_km"] * (max(new_km, MIN_BILLABLE_KM) - max(old_km, MIN_BILLABLE_KM))
        + prod["per_min"] * prod["time_factor"] * (new_min - old_min)
    ) * city_mult * float(row["surge"] or 1) * tax
    floor = min(fare, (prod["min_fare"] * city_mult + prod["booking_fee"]) * tax)
    new_fare = round(max(floor, fare + delta), 2)
    return {
        "old_fare": round(fare, 2),
        "new_fare": new_fare,
        "diff": round(new_fare - fare, 2),
        "distance_km": round(max(0.1, float(row["km"] or old_km) + new_km - old_km), 2),
        "duration_min": round(max(1.0, float(row["min"] or old_min) + new_min - old_min), 1),
    }


def edit_snapshot(row):
    return [row["plat"], row["plng"], row["dlat"], row["dlng"], float(row["fare"] or 0), row["method"]]


def edit_problem(trip, row, field, point):
    allowed = PICKUP_EDIT_STATUSES if field == "pickup" else DROP_EDIT_STATUSES
    if trip["status"] not in allowed:
        return "You can no longer change this location."
    if row["edits"] >= TRIP_MAX_EDITS:
        return "You have reached the change limit for this ride."
    origin = (row["oplat"], row["oplng"]) if field == "pickup" else (row["odlat"], row["odlng"])
    limit = PICKUP_EDIT_MAX_KM if field == "pickup" else DROP_EDIT_MAX_KM
    if haversine_km(origin[0], origin[1], *point) > limit:
        return f"Choose a place within {limit:g} km of your original {field}."
    other = (row["dlat"], row["dlng"]) if field == "pickup" else (row["plat"], row["plng"])
    if haversine_km(other[0], other[1], *point) < 0.05:
        return "Pickup and dropoff are too close together."
    return None


@app.post("/api/rides/request/<trip_code>/edit/preview")
@rider_db
def ride_edit_preview(conn, uid, trip_code):
    data = body_dict()
    field = data.get("field")
    point = valid_coords(data.get("lat"), data.get("lng"))
    address = str(data.get("address") or "").strip()[:300]
    if field not in ("pickup", "drop") or not point or not address:
        return error("Choose a valid location.")
    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["rider_id"] != uid:
            return error("Ride not found.", 404)
        row = trip_edit_row(cur, trip["id"])
        problem = edit_problem(trip, row, field, point)
        if not problem and field == "pickup" and trip["status"] == "arrived":
            moved = haversine_km(row["plat"], row["plng"], *point)
            waiting = waiting_info(cur, trip_code)
            if moved > ARRIVED_SMALL_MOVE_KM and waiting["seconds"] >= waiting["free_seconds"]:
                problem = "Waiting charges have started, so pickup can only move up to 150 m."
    conn.rollback()
    if problem:
        return error(problem, 409)

    quote = price_trip_edit(trip, row, field, point)
    if quote is None:
        return error("Could not calculate the new fare. Please try again.", 502)
    token = secrets.token_urlsafe(18)
    get_redis().set(
        f"trip:edit:{token}",
        json.dumps({**quote, "trip_code": trip_code, "uid": uid, "field": field, "lat": point[0],
                    "lng": point[1], "address": address, "snapshot": edit_snapshot(row)}),
        ex=120,
    )
    return jsonify({"ok": True, "token": token, "payment_method": row["method"], **quote})


@app.post("/api/rides/request/<trip_code>/edit/confirm")
@rider_db
def ride_edit_confirm(conn, uid, trip_code):
    r = get_redis()
    key = f"trip:edit:{str(body_dict().get('token') or '')[:64]}"
    raw = r.get(key)
    if not raw:
        return error("This new fare has expired. Please try again.", 404)
    q = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    if q["uid"] != uid or q["trip_code"] != trip_code:
        return error("Ride not found.", 404)
    field, point = q["field"], (q["lat"], q["lng"])
    stale_sessions = []

    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)
        if not trip or trip["rider_id"] != uid:
            return error("Ride not found.", 404)
        row = trip_edit_row(cur, trip["id"])
        problem = edit_problem(trip, row, field, point)
        if problem:
            return error(problem, 409)
        if edit_snapshot(row) != q["snapshot"]:
            return error("Your ride changed. Please review the fare again.", 409)

        moved = haversine_km(row["plat"], row["plng"], *point) if field == "pickup" else 0
        rearrive = False
        if field == "pickup" and trip["status"] == "arrived":
            waiting = waiting_info(cur, trip_code)
            if waiting["seconds"] < waiting["free_seconds"]:
                rearrive = True  # restart the free wait at the new pickup
            elif moved > ARRIVED_SMALL_MOVE_KM:
                return error("Waiting charges have started, so pickup can only move up to 150 m.", 409)

        diff = q["diff"]
        extra = float(row["cash_extra"])
        if row["method"] == "online":
            if diff >= 0:
                extra += diff
            else:
                used = min(extra, -diff)
                extra -= used
                queue_fare_refund(cur, trip["id"], round(-diff - used, 2))

        cur.execute(
            f"""
            UPDATE trips SET
                original_{field}_lat = COALESCE(original_{field}_lat, {field}_lat),
                original_{field}_lng = COALESCE(original_{field}_lng, {field}_lng),
                {field}_lat = %s, {field}_lng = %s, {field}_address = %s,
                rider_total = %s, distance_time_fare = GREATEST(distance_time_fare + %s, 0),
                distance_km = %s, duration_min = %s, cash_extra = %s, edit_count = edit_count + 1
            WHERE id = %s
            """,
            (point[0], point[1], q["address"], q["new_fare"], round(diff / (1 + PRICING_GST_RATE), 2),
             q["distance_km"], q["duration_min"], round(extra, 2), trip["id"]),
        )
        release_excess_coins(cur, trip["id"])
        if rearrive:
            cur.execute(
                "UPDATE trips SET status = 'accepted', arrived_at = NULL, "
                "arrived_lat = NULL, arrived_lng = NULL WHERE id = %s",
                (trip["id"],),
            )
        cur.execute(
            "UPDATE trip_payments SET status = 'expired' WHERE trip_id = %s AND status = 'pending' "
            "AND booking->>'kind' = 'prepay' RETURNING session_id",
            (trip["id"],),
        )
        stale_sessions = [s[0] for s in cur.fetchall()]
        if trip["driver_id"]:
            cur.execute(
                "INSERT INTO notifications (user_id, kind, title, body) VALUES (%s, 'trip', %s, %s)",
                (trip["driver_id"], f"Rider changed the {field}", q["address"]),
            )
        cur.execute("DELETE FROM trip_offers WHERE trip_id = %s AND status = 'pending'", (trip["id"],))
        advance_dispatch(cur, lock_trip(cur, trip_code))
    conn.commit()
    r.delete(key)
    for session_id in stale_sessions:
        try:
            stripe.checkout.Session.expire(session_id)
        except Exception:
            log.exception("edit: could not expire checkout")
    if trip["driver_id"]:
        invalidate_driver_overview(trip["driver_id"])
        _push_pool.submit(
            send_location_push, trip["driver_id"], field, q["address"], point[0], point[1],
            field == "pickup" or trip["status"] == "in_progress",
        )
    process_partial_refunds()
    return jsonify({"ok": True, "field": field, "new_fare": q["new_fare"], "diff": q["diff"]})


PUSH_HOSTS = ("fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com")


def valid_push_endpoint(url):
    match = re.match(r"^https://([A-Za-z0-9.\-]+)/", url)
    return bool(match) and any(match[1] == h or match[1].endswith("." + h) for h in PUSH_HOSTS)


@app.get("/api/driver/push/key")
@driver_only
def driver_push_key(conn, uid):
    key = os.getenv("VAPID_PUBLIC_KEY")
    if not key:
        return error("Push notifications are not configured.", 500)
    return jsonify({"ok": True, "key": key})


@app.post("/api/driver/push/subscribe")
@driver_only
def driver_push_subscribe(conn, uid):
    sub = body_dict().get("subscription")
    if not isinstance(sub, dict) or not valid_push_endpoint(str(sub.get("endpoint") or "")) or not sub.get("keys"):
        return error("Invalid subscription.")
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO driver_push_subscriptions (endpoint, driver_id, subscription) VALUES (%s, %s, %s)
            ON CONFLICT (endpoint) DO UPDATE SET driver_id = EXCLUDED.driver_id, subscription = EXCLUDED.subscription
            """,
            (sub["endpoint"], uid, Json(sub)),
        )
    conn.commit()
    return jsonify({"ok": True})


def push_db(query, args, fetch=False):
    conn = db_connect()
    try:
        with conn.cursor() as cur:
            cur.execute(query, args)
            rows = cur.fetchall() if fetch else []
        conn.commit()
        return rows
    finally:
        conn.close()


def send_location_push(driver_id, field, address, lat, lng, navigate):
    try:
        from pywebpush import WebPushException, webpush

        private_key = os.getenv("VAPID_PRIVATE_KEY")
        if not private_key:
            log.error("push: VAPID_PRIVATE_KEY is not set")
            return
        url = (
            f"https://www.google.com/maps/dir/?api=1&destination={lat},{lng}&travelmode=driving&dir_action=navigate"
            if navigate else ""
        )
        payload = json.dumps({
            "title": f"Rider changed the {field}",
            "body": f"{address}\nTap to update navigation" if navigate else address,
            "url": url,
        })
        subscriptions = push_db(
            "SELECT endpoint, subscription FROM driver_push_subscriptions "
            "WHERE driver_id = %s ORDER BY created_at DESC LIMIT 3",
            (driver_id,), fetch=True,
        )
        log.warning("push: driver %s has %s subscription(s)", driver_id, len(subscriptions))
        for endpoint, sub in subscriptions:
            try:
                webpush(
                    subscription_info=sub,
                    data=payload,
                    vapid_private_key=private_key,
                    vapid_claims={"sub": os.getenv("VAPID_SUBJECT") or "mailto:admin@vistaride.local"},
                    ttl=600,
                    headers={"Urgency": "high"},
                    timeout=4,
                )
            except WebPushException as e:
                if e.response is not None and e.response.status_code in (404, 410):
                    push_db("DELETE FROM driver_push_subscriptions WHERE endpoint = %s", (endpoint,))
                else:
                    log.exception("push: send failed")
            except requests.RequestException:
                log.exception("push: service unreachable")
    except Exception:
        log.exception("push: location alert failed")

@app.get("/api/driver/trip/queue")
@driver_only
def driver_trip_queue(conn, uid):
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT t.trip_code, t.pickup_address, t.pickup_lat, t.pickup_lng,
                   t.drop_address, t.drop_lat, t.drop_lng, t.distance_km,
                   t.driver_payout, rt.name, ru.username,
                   (SELECT ROUND(AVG(stars), 2) FROM trip_ratings WHERE ratee_id = t.rider_id)
            FROM trips t
            JOIN app_users ru ON ru.id = t.rider_id
            LEFT JOIN ride_types rt ON rt.slug = t.ride_type
            WHERE t.driver_id = %s AND t.status = 'accepted'
              AND EXISTS (
                  SELECT 1 FROM trips c
                  WHERE c.driver_id = %s AND c.status = 'in_progress' AND c.id <> t.id
              )
            ORDER BY t.accepted_at ASC NULLS LAST
            LIMIT 1
            """,
            (uid, uid),
        )
        r = cur.fetchone()
    queued = None
    if r:
        queued = {
            "trip_code": r[0],
            "pickup": {"address": r[1], "lat": r[2], "lng": r[3]},
            "drop": {"address": r[4], "lat": r[5], "lng": r[6]},
            "distance_km": money(r[7]),
            "payout": money(r[8]),
            "ride_name": r[9] or "",
            "rider_name": r[10],
            "rider_rating": float(r[11]) if r[11] is not None else None,
        }
    resp = jsonify({"ok": True, "queued": queued})
    resp.headers["Cache-Control"] = "no-store"
    return resp
# ===========================================================================
# LIVE DRIVER LOCATION (WebSocket + Redis)
# ===========================================================================
LIVE_LOC_TTL = 60
LIVE_DB_FLUSH_SEC = 10
LIVE_TICKET_TTL = 30
LIVE_FALLBACK_SEC = 6
_live_rooms = {}  # driver_id -> set of rider ChatClient
_live_lock = threading.Lock()


def live_key(driver_id):
    return f"live:loc:{driver_id}"


def live_get(driver_id):
    try:
        raw = get_redis().get(live_key(driver_id))
        if not raw:
            return None
        return json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    except Exception:
        log.exception("live: redis read failed")
        return None


def parse_location(data):
    if not isinstance(data, dict):
        return None
    coords = valid_coords(data.get("lat"), data.get("lng"))
    if not coords:
        return None
    heading = pick_float(data, "heading")
    speed = pick_float(data, "speed")
    if heading is not None and not 0 <= heading < 360:
        heading = None
    if speed is not None and not (math.isfinite(speed) and 0 <= speed < 100):
        speed = None
    return {"lat": coords[0], "lng": coords[1], "heading": heading,
            "speed": speed, "ts": time.time()}


def flush_location_to_db(uid, loc):
    """Returns the driver's status, 'dues', or None if offline."""
    conn = db_connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE driver_state
                SET lat = %s, lng = %s, heading = %s, speed_mps = %s,
                    last_seen = NOW(), updated_at = NOW()
                WHERE driver_id = %s AND status IN ('online', 'on_trip')
                RETURNING status
                """,
                (loc["lat"], loc["lng"], loc["heading"], loc["speed"], uid),
            )
            row = cur.fetchone()
            if not row:
                conn.rollback()
                return None
            status = row[0]
            if status == "online" and enforce_dues_limit(cur, uid):
                conn.commit()
                return "dues"
            cur.execute("SELECT ride_type FROM driver_profile WHERE user_id = %s", (uid,))
            prof = cur.fetchone()
        conn.commit()
    finally:
        conn.close()

    if prof and prof[0]:
        try:
            record_driver_heartbeat(get_redis(), str(uid), prof[0], loc["lat"], loc["lng"],
                                    available=(status == "online"))
        except Exception:
            log.exception("live: supply update skipped")
    return status


def live_broadcast(driver_id, loc):
    with _live_lock:
        clients = list(_live_rooms.get(driver_id, ()))
    for c in clients:
        c.last_ts = loc["ts"]
        c.send({"type": "loc", **loc})


def save_live_location(uid, loc):
    pipe = get_redis().pipeline()
    pipe.set(live_key(uid), json.dumps(loc), ex=LIVE_LOC_TTL)
    pipe.set(f"live:flush:{uid}", "1", ex=LIVE_DB_FLUSH_SEC, nx=True)
    _, flush_due = pipe.exec()

    status = "ok"
    if flush_due:
        status = flush_location_to_db(uid, loc)
        if status is None:
            get_redis().delete(live_key(uid))
            return None
    live_broadcast(uid, loc)
    return status


def live_ticket_response(info):
    ticket = secrets.token_urlsafe(24)
    get_redis().set(f"live:ticket:{ticket}", json.dumps(info), ex=LIVE_TICKET_TTL)
    base = (os.getenv("PUBLIC_API_URL") or request.host_url).rstrip("/")
    if request.headers.get("X-Forwarded-Proto") == "https":
        base = re.sub(r"^http:", "https:", base)
    resp = jsonify({"ok": True, "ticket": ticket,
                    "ws_url": re.sub(r"^http", "ws", base) + "/ws/live"})
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/live/driver/ticket")
@session_required
def live_driver_ticket():
    if g.session_user.get("user_type") != "driver":
        return error("Only driver accounts can use this.", 403)
    return live_ticket_response({"role": "driver", "uid": int(g.session_user["user_id"])})


def live_rider_driver_id(trip_code, rider_id):
    conn = db_connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT driver_id FROM trips WHERE trip_code = %s AND rider_id = %s "
                "AND status IN ('accepted', 'arrived', 'in_progress')",
                (trip_code, rider_id),
            )
            row = cur.fetchone()
        return row[0] if row else None
    finally:
        conn.close()


@app.post("/api/live/rider/<trip_code>/ticket")
@session_required
def live_rider_ticket(trip_code):
    uid = int(g.session_user["user_id"])
    driver_id = live_rider_driver_id(trip_code, uid)
    if not driver_id:
        return error("Live location is not available for this ride.", 404)
    return live_ticket_response(
        {"role": "rider", "uid": uid, "driver_id": driver_id, "trip_code": trip_code})


def live_driver_loop(ws, uid):
    last = 0.0
    while True:
        try:
            data = json.loads(ws.receive())
        except (ValueError, TypeError):
            continue
        if time.monotonic() - last < 0.7:  # flood protection
            continue
        loc = parse_location(data)
        if not loc:
            continue
        last = time.monotonic()
        try:
            save_live_location(uid, loc)
        except Exception:
            log.exception("live: could not save location")


def live_rider_loop(ws, info):
    driver_id = info["driver_id"]
    client = ChatClient(ws, "rider")
    client.last_ts = 0.0
    with _live_lock:
        _live_rooms.setdefault(driver_id, set()).add(client)
    try:
        checked = time.monotonic()
        first = True
        while True:
            # covers the first position and any missed pushes
            if first or time.time() - client.last_ts > LIVE_FALLBACK_SEC:
                loc = live_get(driver_id)
                if loc and loc["ts"] > client.last_ts:
                    client.last_ts = loc["ts"]
                    client.send({"type": "loc", **loc})
                first = False
            ws.receive(timeout=2)
            # stop tracking once the ride ends or the driver changes
            if time.monotonic() - checked > 15:
                checked = time.monotonic()
                if live_rider_driver_id(info["trip_code"], info["uid"]) != driver_id:
                    ws.close(1000, "ride over")
                    return
    finally:
        with _live_lock:
            room = _live_rooms.get(driver_id, set())
            room.discard(client)
            if not room:
                _live_rooms.pop(driver_id, None)


@sock.route("/ws/live")
def live_socket(ws):
    if request.headers.get("Origin") not in ALLOWED_ORIGINS:
        return ws.close(1008, "origin not allowed")
    try:
        hello = json.loads(ws.receive(timeout=5) or "{}")
        key = f"live:ticket:{hello.get('ticket')}"
        r = get_redis()
        raw = r.get(key)
        if not raw or r.delete(key) != 1:  # single use
            return ws.close(1008, "bad ticket")
        info = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
        if info["role"] == "driver":
            live_driver_loop(ws, info["uid"])
        else:
            live_rider_loop(ws, info)
    except ConnectionClosed:
        pass
    except Exception:
        log.exception("live: socket error")

HISTORY_WHEN = "COALESCE(t.completed_at, t.cancelled_at, t.requested_at)"
HISTORY_PER_PAGE = 20
HISTORY_TOPICS = {
    "lost_item": "I lost an item",
    "safety": "Report a safety concern",
    "billing": "Fare or billing issue",
    "support": "Contact customer support",
}


def history_route(origin, destination):
    key = os.getenv("GOOGLE_MAPS_API")
    if key:
        try:
            res = requests.post(
                "https://routes.googleapis.com/directions/v2:computeRoutes",
                headers={"X-Goog-Api-Key": key, "X-Goog-FieldMask": "routes.polyline"},
                json={
                    "origin": {"location": {"latLng": {"latitude": origin[0], "longitude": origin[1]}}},
                    "destination": {"location": {"latLng": {"latitude": destination[0], "longitude": destination[1]}}},
                    "travelMode": "DRIVE",
                    "polylineEncoding": "GEO_JSON_LINESTRING",
                },
                timeout=TIMEOUT,
            )
            res.raise_for_status()
            line = res.json()["routes"][0]["polyline"]["geoJsonLinestring"]["coordinates"]
            return [[lat, lng] for lng, lat in line]
        except Exception:
            log.exception("history: route lookup failed")
    return [list(origin), list(destination)]


def history_trip(cur, uid, trip_code):
    cur.execute(
        f"""
        SELECT t.trip_code, t.status, {HISTORY_WHEN}, t.started_at, t.completed_at,
               t.pickup_address, t.pickup_lat, t.pickup_lng, t.drop_address, t.drop_lat, t.drop_lng,
               t.distance_km, t.duration_min, t.rider_total, t.base_fare, t.distance_time_fare,
               t.surge_amount, t.service_fee, t.waiting_fee, t.tip, t.cancellation_fee,
               t.payment_method, rt.name,
               COALESCE(NULLIF(p.full_name, ''), u.username), p.avatar_url,
               v.make_model, v.license_plate, s.rating,
               (SELECT COUNT(*) FROM trips x WHERE x.driver_id = t.driver_id AND x.status = 'completed')
        FROM trips t
        LEFT JOIN ride_types rt ON rt.slug = t.ride_type
        LEFT JOIN app_users u ON u.id = t.driver_id
        LEFT JOIN driver_profile p ON p.user_id = t.driver_id
        LEFT JOIN driver_vehicles v ON v.id = t.vehicle_id
        LEFT JOIN driver_stats s ON s.driver_id = t.driver_id
        WHERE t.rider_id = %s AND t.trip_code = %s AND t.status IN ('completed', 'cancelled')
        """,
        (uid, trip_code),
    )
    r = cur.fetchone()
    if not r:
        return None
    done = r[1] == "completed"
    total = money(r[13]) if done else money(r[20])
    parts = [
        ("Base fare", money(r[14])),
        ("Distance and time", money(r[15])),
        ("Surge", money(r[16])),
        ("Booking fee", money(r[17])),
        ("Waiting charge", money(r[18])),
    ]
    if done:
        rows = [{"label": k, "amount": v} for k, v in parts if v]
        rest = round(total - sum(v for _, v in parts), 2)
        if rest > 0:
            rows.append({"label": "Taxes, tolls and fees", "amount": rest})
    else:
        rows = [{"label": "Cancellation fee", "amount": total}]
    tip = money(r[19])
    if tip:
        rows.append({"label": "Tip", "amount": tip})
    cur.execute("SELECT coins_used FROM trips WHERE trip_code = %s", (r[0],))
    used = money(cur.fetchone()[0]) if done else 0
    if used:
        rows.append({"label": "Vista Coins used", "amount": -used})
    minutes = (r[4] - r[3]).total_seconds() / 60 if r[3] and r[4] else float(r[12] or 0)
    return {
        "code": r[0], "status": r[1], "at": r[2].isoformat(),
        **marked_points(cur, r[0]),
        "started_at": r[3].isoformat() if r[3] else None,
        "completed_at": r[4].isoformat() if r[4] else None,
        "pickup": {"address": r[5], "lat": r[6], "lng": r[7]},
        "drop": {"address": r[8], "lat": r[9], "lng": r[10]},
        "distance_km": money(r[11]), "duration_min": round(minutes),
        "total": round(total + tip - used, 2), "breakdown": rows,
        "payment_method": r[21], "ride_name": r[22] or "Ride",
        "driver": {
            "name": r[23], "avatar_url": r[24] or "", "vehicle": r[25] or "", "plate": r[26] or "",
            "rating": float(r[27]) if r[27] is not None else None, "trips": int(r[28]),
        } if r[23] else None,
    }


@app.get("/api/rides/history")
@rider_db
def rider_history(conn, uid):
    kind = request.args.get("type", "all")
    status = request.args.get("status", "completed")
    days = request.args.get("days", 30, type=int)
    page = max(1, request.args.get("page", 1, type=int))
    q = (request.args.get("q") or "").strip()[:60]
    where = "WHERE t.rider_id = %s AND t.status = ANY(%s)"
    args = [uid, [status] if status in ("completed", "cancelled") else ["completed", "cancelled"]]
    if days > 0:
        where += f" AND {HISTORY_WHEN} >= NOW() - make_interval(days => %s)"
        args.append(min(days, 3650))
    if kind == "rides":
        where += " AND NOT COALESCE(rt.is_parcel, FALSE)"
    elif kind == "parcel":
        where += " AND rt.is_parcel"
    elif kind == "rentals":
        where += " AND FALSE"
    if q:
        where += (
            " AND (t.pickup_address ILIKE %s OR t.drop_address ILIKE %s OR t.trip_code ILIKE %s"
            f" OR to_char({HISTORY_WHEN} AT TIME ZONE 'Asia/Kolkata', 'Dy, Mon DD YYYY') ILIKE %s)"
        )
        args += [f"%{q}%"] * 4
    base = "FROM trips t LEFT JOIN ride_types rt ON rt.slug = t.ride_type"
    with conn.cursor() as cur:
        cur.execute(f"SELECT COUNT(*) {base} {where}", args)
        total = cur.fetchone()[0]
        cur.execute(
            f"SELECT t.trip_code {base} {where} ORDER BY {HISTORY_WHEN} DESC LIMIT %s OFFSET %s",
            args + [HISTORY_PER_PAGE, (page - 1) * HISTORY_PER_PAGE],
        )
        items = [history_trip(cur, uid, row[0]) for row in cur.fetchall()]
    return no_store({"ok": True, "items": items, "total": total, "has_more": page * HISTORY_PER_PAGE < total})


@app.get("/api/rides/history/<trip_code>/route")
@rider_db
def rider_history_route(conn, uid, trip_code):
    with conn.cursor() as cur:
        trip = history_trip(cur, uid, trip_code)
    if not trip:
        return error("Trip not found.", 404)
    a, b = trip["pickup"], trip["drop"]
    return jsonify({"ok": True, "points": history_route((a["lat"], a["lng"]), (b["lat"], b["lng"]))})


@app.get("/api/rides/history/<trip_code>/receipt")
@rider_db
def rider_history_receipt(conn, uid, trip_code):
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table

    with conn.cursor() as cur:
        t = history_trip(cur, uid, trip_code)
    if not t:
        return error("Trip not found.", 404)
    styles = getSampleStyleSheet()
    buf = BytesIO()
    rows = [[x["label"], _rupees(x["amount"], "Rs. ")] for x in t["breakdown"]]
    rows.append(["Total", _rupees(t["total"], "Rs. ")])
    SimpleDocTemplate(buf).build([
        Paragraph("Vistaride receipt", styles["Title"]),
        Paragraph(f"Trip {escape(t['code'])}, {_ist_text(datetime.fromisoformat(t['at']))}", styles["Normal"]),
        Paragraph(f"From: {escape(t['pickup']['address'])}", styles["Normal"]),
        Paragraph(f"To: {escape(t['drop']['address'])}", styles["Normal"]),
        Spacer(1, 16),
        Table(rows, colWidths=[300, 150]),
    ])
    return no_store({"ok": True, "filename": f"Vistaride-{t['code']}.pdf",
                     "pdf": base64.b64encode(buf.getvalue()).decode()})


HELP_OPTIONS = {
    "lost_item": {
        "phone": "Phone or electronics", "wallet": "Wallet, cards or cash", "bag": "Bag or luggage",
        "keys": "Keys or documents", "other": "Something else",
    },
    "safety": {
        "driving": "Unsafe or rash driving", "behaviour": "Driver behaviour or harassment",
        "mismatch": "Different driver or vehicle", "accident": "Accident or injury", "other": "Something else",
    },
    "billing": {
        "overcharged": "Charged more than expected", "double": "Charged twice", "cash": "Extra cash demanded",
        "cancel_fee": "Cancellation fee", "waiting": "Waiting charge", "other": "Something else",
    },
    "support": {
        "app": "App problem", "receipt": "Receipt or invoice", "account": "My account",
        "feedback": "Feedback about the trip", "other": "Something else",
    },
}
GEMINI_MODEL = os.getenv("GEMINI_MODEL") or "gemini-3.8-flash"


def help_history(raw):
    """Last 10 chat turns from the browser, cleaned. The first turn is always the user's."""
    turns = []
    for m in (raw if isinstance(raw, list) else [])[-10:]:
        if not isinstance(m, dict) or m.get("role") not in ("user", "model"):
            continue
        text = str(m.get("text") or "").strip()[:1000]
        if text:
            turns.append({"role": m["role"], "text": text})
    while turns and turns[0]["role"] != "user":
        turns.pop(0)
    return turns


GEMINI_DEADLINE_SEC = 15
_ai_pool = ThreadPoolExecutor(max_workers=4)  # separate, so slow AI calls can't block pricing or emails


def ask_gemini(system, turns, schema=None):
    key = os.getenv("GEMINI_API_KEY")
    if not key:
        raise ConfigError("GEMINI_API_KEY is not configured.")
    params = {
        "model": GEMINI_MODEL,
        "store": False,
        "system_instruction": system,
        "input": [
            {"type": "user_input" if t["role"] == "user" else "model_output",
             "content": [{"type": "text", "text": t["text"]}]}
            for t in turns
        ],
        "generation_config": {"thinking_level": "low", "max_output_tokens": 2048},
    }
    if schema:
        params["response_format"] = {"type": "text", "mime_type": "application/json", "schema": schema}

    def call():
        client = genai.Client(api_key=key, http_options=types.HttpOptions(timeout=GEMINI_DEADLINE_SEC * 1000))
        return (client.interactions.create(**params).output_text or "").strip()

    started = time.monotonic()
    log.warning("gemini %s: calling", GEMINI_MODEL)
    try:
        reply = _ai_pool.submit(call).result(timeout=GEMINI_DEADLINE_SEC)
    except Exception as e:
        log.error("gemini %s failed after %.1fs: %s: %s",
                  GEMINI_MODEL, time.monotonic() - started, type(e).__name__, e)
        raise ValueError("Gemini request failed") from e
    log.warning("gemini %s: replied in %.1fs", GEMINI_MODEL, time.monotonic() - started)
    if not reply:
        raise ValueError("empty Gemini reply")
    return reply


# Paste into app.py just above init_db(), after deleting the old send_ticket_email().
_support_ready = False


TICKET_EVENTS = {
    "created": ("We’ve got your request", 1),
    "message": ("Your message was added", 2),
    "ai": ("You have a new reply", 2),
    "agent": ("Support replied to you", 2),
    "reopened": ("Your ticket was reopened", 2),
    "resolved": ("Your ticket is resolved", 3),
}


def support_ai(subject, message, thread):
    turns = [{"role": "user", "text": message[:1500]}]
    turns += [{"role": "user" if m["role"] == "rider" else "model", "text": m["text"]} for m in thread[-9:]]
    system = (
        "You are Vistaride support, in an open ticket. Plain text, under 90 words, in the customer's "
        "language. Acknowledge the problem, then ask for one missing detail or give one next step. "
        "Never promise refunds or timelines or claim to have acted. A human agent can review this "
        f"ticket. If anyone is in danger, say to call 112 first.\nTicket: {subject}"
    )
    try:
        return ask_gemini(system, turns)
    except Exception:
        log.exception("support: AI reply failed")
        return None


def email_rows(pairs):
    return "".join(
        f'<p style="margin:0;padding:10px 0;border-bottom:1px solid #eee">'
        f'<span style="color:#6b6b6b">{escape(k)}</span><br>{escape(str(v))}</p>' for k, v in pairs)


def email_block(text):
    return (f'<p style="white-space:pre-wrap;background:#f6f6f6;padding:14px;border-radius:8px">'
            f'{escape(text)}</p>')


def resolved_details(trip, message, raised_at, resolved_at, resolved_by, thread):
    description, _, chat = message.partition("\n\n--- Chat (as sent by the app) ---\n")
    by = "Vistaride support" if resolved_by == "agent" else "You"
    html = "<h3>Resolution</h3>" + email_rows([
        ("Raised on", _ist_text(raised_at)),
        ("Resolved on", _ist_text(resolved_at)),
        ("Resolved by", by),
    ])
    html += "<h3>What you reported</h3>" + email_block(description)
    if chat:
        html += "<h3>Assistant chat before the ticket</h3>" + email_block(chat)
    if thread:
        names = {"rider": "You", "ai": "Assistant", "agent": "Support agent"}
        html += "<h3>Conversation</h3>" + "".join(
            f'<p style="margin:12px 0 0;color:#6b6b6b;font-size:12px">{names[m["role"]]}, '
            f'{_ist_text(datetime.fromisoformat(m["at"]))}</p>{email_block(m["text"])}'
            for m in thread)
    if trip:
        driver = trip["driver"]
        info = [
            ("Ride type", trip["ride_name"]),
            ("Trip status", trip["status"].capitalize()),
            ("Distance", f"{trip['distance_km']} km"),
            ("Duration", f"{trip['duration_min']} min"),
            ("Payment method", trip["payment_method"].capitalize()),
        ]
        if driver:
            info += [("Driver", driver["name"]),
                     ("Vehicle", f"{driver['vehicle']} {driver['plate']}".strip() or "-")]
        fare = [(x["label"], _rupees(x["amount"])) for x in trip["breakdown"]]
        fare.append(("Total", _rupees(trip["total"])))
        html += "<h3>Trip details</h3>" + email_rows(info) + "<h3>Fare</h3>" + email_rows(fare)
    html += "<p>Still need help? Reply on the ticket in the app to reopen it.</p>"
    return html


def notify_ticket(tid, event, note=""):
    conn = None
    try:
        api_key = os.getenv("RESEND_API_KEY")
        if not api_key:
            log.warning("ticket email: RESEND_API_KEY is not configured")
            return
        conn = db_connect()
        ensure_support_schema(conn)
        with conn.cursor() as cur:
            cur.execute(
                "SELECT s.subject, u.email, u.id, t.trip_code, s.message, s.created_at, "
                "s.resolved_at, s.resolved_by FROM support_tickets s "
                "JOIN app_users u ON u.id = s.user_id LEFT JOIN trips t ON t.id = s.trip_id "
                "WHERE s.id = %s", (tid,))
            row = cur.fetchone()
            if not row:
                return
            subject, email, uid, code, message, raised_at, resolved_at, resolved_by = row
            trip = history_trip(cur, uid, code) if code else None
            thread = support_thread(cur, tid) if event == "resolved" else []
        title, step = TICKET_EVENTS[event]
        number = f"VRT{tid:06d}"
        details = [("Concern", subject)]
        if trip:
            details += [
                ("Trip", trip["code"]),
                ("Date", _ist_text(datetime.fromisoformat(trip["at"]))),
                ("Pickup", trip["pickup"]["address"]),
                ("Dropoff", trip["drop"]["address"]),
                ("Total", _rupees(trip["total"])),
            ]
        steps = "".join(
            f'<td width="33%" style="border-top:4px solid {"#000" if i < step else "#e2e2e2"};'
            f'padding-top:8px;font-size:12px">{name}</td>'
            for i, name in enumerate(("Received", "In progress", "Resolved")))
        body = email_block(note) if note else ""
        extra = (resolved_details(trip, message, raised_at, resolved_at, resolved_by, thread)
                 if event == "resolved" else "")
        html = (
            '<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;margin:auto;padding:24px;color:#000">'
            f'<b style="font-size:20px">Vistaride</b><h1 style="font-size:28px">{title}</h1>'
            f'<p style="color:#6b6b6b">Ticket {number}</p>'
            f'<table width="100%" cellspacing="4"><tr>{steps}</tr></table>{body}{email_rows(details)}{extra}'
            f'<p><a href="{FRONTEND_URL}/go/activity" style="display:block;background:#000;color:#fff;'
            'text-align:center;padding:14px;border-radius:8px;text-decoration:none">View ticket</a></p>'
            '<p style="font-size:12px;color:#6b6b6b">In an emergency call 112. We never ask for your OTP or password.</p></div>'
        )
        res = requests.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {api_key}"},
            json={"from": os.getenv("RESEND_FROM") or "Vistaride <help@vantedgee.me>",
                  "to": [email], "subject": f"[{number}] {title}", "html": html},
            timeout=15,
        )
        log.warning("ticket email: to=%s status=%s body=%s", email, res.status_code, res.text[:300])
        res.raise_for_status()
    except Exception:
        log.exception("ticket email: failed to send")
    finally:
        if conn:
            conn.close()


def open_ticket(tid):
    # notify_ticket(tid, "created")
    return


def ensure_support_schema(conn):
    global _support_ready
    if _support_ready:
        return
    with conn.cursor() as cur:
        cur.execute("""CREATE TABLE IF NOT EXISTS support_messages (
            id BIGSERIAL PRIMARY KEY,
            ticket_id BIGINT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('rider','ai','agent')),
            body TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())""")
        cur.execute("ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ")
        cur.execute("ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS resolved_by TEXT")
    conn.commit()
    _support_ready = True


def support_ticket(cur, tid, uid):
    cur.execute(
        "SELECT s.id, s.subject, s.message, s.status, s.created_at, t.trip_code "
        "FROM support_tickets s LEFT JOIN trips t ON t.id = s.trip_id "
        "WHERE s.id = %s AND s.user_id = %s", (tid, uid))
    r = cur.fetchone()
    if not r:
        return None
    return {"id": r[0], "number": f"VRT{r[0]:06d}", "subject": r[1], "message": r[2],
            "status": r[3], "at": r[4].isoformat(), "trip_code": r[5]}


def support_thread(cur, tid):
    cur.execute("SELECT id, role, body, created_at FROM support_messages WHERE ticket_id = %s ORDER BY id", (tid,))
    return [{"id": r[0], "role": r[1], "text": r[2], "at": r[3].isoformat()} for r in cur.fetchall()]


@app.get("/api/support/tickets")
@rider_db
def support_list(conn, uid):
    with conn.cursor() as cur:
        cur.execute("SELECT id, subject, status, created_at FROM support_tickets "
                    "WHERE user_id = %s ORDER BY id DESC LIMIT 50", (uid,))
        items = [{"id": r[0], "number": f"VRT{r[0]:06d}", "subject": r[1], "status": r[2],
                  "at": r[3].isoformat()} for r in cur.fetchall()]
    return no_store({"ok": True, "tickets": items})


@app.get("/api/support/tickets/<int:tid>")
@rider_db
def support_detail(conn, uid, tid):
    ensure_support_schema(conn)
    with conn.cursor() as cur:
        ticket = support_ticket(cur, tid, uid)
        if not ticket:
            return error("Ticket not found.", 404)
        return no_store({"ok": True, "ticket": ticket, "messages": support_thread(cur, tid)})


@app.post("/api/support/tickets/<int:tid>/messages")
@rider_db
def support_send(conn, uid, tid):
    text = str(body_dict().get("message") or "").strip()[:1000]
    if not text:
        return error("Type a message.")
    if onboarding_rate_limited("supportmsg", uid, 10):
        return error("Too many messages. Please wait a minute.", 429)
    ensure_support_schema(conn)
    add = "INSERT INTO support_messages (ticket_id, role, body) VALUES (%s, %s, %s)"
    with conn.cursor() as cur:
        ticket = support_ticket(cur, tid, uid)
        if not ticket:
            return error("Ticket not found.", 404)
        cur.execute(add, (tid, "rider", text))
        cur.execute("UPDATE support_tickets SET status = 'open' WHERE id = %s", (tid,))
        thread = support_thread(cur, tid)
    conn.commit()
    reply = None  # a ticket means the AI has already handed over
    note = f"You: {text}" + (f"\n\nAssistant: {reply}" if reply else "")
    event = "reopened" if ticket["status"] == "resolved" else ("ai" if reply else "message")
    _pool.submit(notify_ticket, tid, event, note)
    with conn.cursor() as cur:
        return no_store({"ok": True, "messages": support_thread(cur, tid)})


def mark_resolved(cur, tid, by):
    cur.execute(
        "UPDATE support_tickets SET status = 'resolved', resolved_at = NOW(), resolved_by = %s "
        "WHERE id = %s AND status <> 'resolved'", (by, tid))
    return cur.rowcount == 1


def support_admin_allowed():
    token = os.getenv("SUPPORT_ADMIN_TOKEN") or ""
    supplied = request.headers.get("X-Admin-Token", "")
    return bool(token) and hmac.compare_digest(supplied.encode(), token.encode())


@app.post("/api/support/tickets/<int:tid>/resolve")
@rider_db
def support_resolve(conn, uid, tid):
    ensure_support_schema(conn)
    with conn.cursor() as cur:
        if not support_ticket(cur, tid, uid):
            return error("Ticket not found.", 404)
        changed = mark_resolved(cur, tid, "rider")
    conn.commit()
    if changed:
        _pool.submit(notify_ticket, tid, "resolved")
    return jsonify({"ok": True})


@app.post("/api/support/admin/tickets/<int:tid>/reply")
def support_agent_reply(tid):
    if not support_admin_allowed():
        return error("Not allowed.", 403)
    text = str(body_dict().get("message") or "").strip()[:2000]
    if not text:
        return error("Type a message.")
    conn = db_connect()
    try:
        ensure_support_schema(conn)
        with conn.cursor() as cur:
            cur.execute("UPDATE support_tickets SET status = 'pending' WHERE id = %s", (tid,))
            if not cur.rowcount:
                return error("Ticket not found.", 404)
            cur.execute("INSERT INTO support_messages (ticket_id, role, body) VALUES (%s, 'agent', %s)", (tid, text))
        conn.commit()
    finally:
        conn.close()
    _pool.submit(notify_ticket, tid, "agent", text)
    return jsonify({"ok": True})


@app.post("/api/support/admin/tickets/<int:tid>/resolve")
def support_agent_resolve(tid):
    if not support_admin_allowed():
        return error("Not allowed.", 403)
    text = str(body_dict().get("message") or "").strip()[:2000]
    conn = db_connect()
    try:
        ensure_support_schema(conn)
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM support_tickets WHERE id = %s", (tid,))
            if not cur.fetchone():
                return error("Ticket not found.", 404)
            changed = mark_resolved(cur, tid, "agent")
            if changed and text:
                cur.execute("INSERT INTO support_messages (ticket_id, role, body) VALUES (%s, 'agent', %s)", (tid, text))
        conn.commit()
    finally:
        conn.close()
    if changed:
        _pool.submit(notify_ticket, tid, "resolved", text)
    return jsonify({"ok": True, "changed": changed})


@app.get("/api/rides/help/options")
@session_required
def ride_help_options():
    return jsonify({"ok": True, "options": {
        topic: [{"id": k, "label": v} for k, v in items.items()]
        for topic, items in HELP_OPTIONS.items()
    }})


HELP_SCHEMA = {
    "type": "object",
    "properties": {
        "reply": {"type": "string"},
        "action": {"type": "string", "enum": ["chat", "ticket", "agent"]},
    },
    "required": ["reply", "action"],
}
URGENT_ISSUES = {("safety", "behaviour"), ("safety", "accident")}
HELP_AI_MAX_TURNS = 4


def create_help_ticket(conn, uid, trip_code, base_subject, turns, action):
    ensure_support_schema(conn)
    subject = f"Agent needed: {base_subject}" if action == "agent" else base_subject
    said = "\n".join(t["text"] for t in turns if t["role"] == "user")[:1000]
    chat = "\n".join(f"{'Customer' if t['role'] == 'user' else 'Assistant'}: {t['text']}" for t in turns)
    message = f"{said}\n\n--- Chat (as sent by the app) ---\n{chat}"
    with conn.cursor() as cur:
        cur.execute("SELECT id FROM trips WHERE trip_code = %s AND rider_id = %s FOR UPDATE", (trip_code, uid))
        trip_id = cur.fetchone()[0]
        cur.execute(
            "SELECT id FROM support_tickets WHERE user_id = %s AND trip_id = %s AND status <> 'resolved' "
            "AND right(subject, %s) = %s ORDER BY id DESC LIMIT 1",
            (uid, trip_id, len(base_subject), base_subject),
        )
        row = cur.fetchone()
        if row:  # same concern is already open: add to it instead of duplicating
            tid, created = row[0], False
            cur.execute("INSERT INTO support_messages (ticket_id, role, body) VALUES (%s, 'rider', %s)",
                        (tid, turns[-2]["text"]))
            if action == "agent":
                cur.execute("UPDATE support_tickets SET subject = %s WHERE id = %s", (subject, tid))
        else:
            cur.execute(
                "INSERT INTO support_tickets (user_id, trip_id, subject, message) VALUES (%s, %s, %s, %s) RETURNING id",
                (uid, trip_id, subject, message),
            )
            tid, created = cur.fetchone()[0], True
    conn.commit()
    if created:
        _pool.submit(open_ticket, tid)
    return f"VRT{tid:06d}"


WAITING_DISPUTE_RADIUS_M = int(os.getenv("WAITING_DISPUTE_RADIUS_M") or "100")


COIN_MAX_SHARE = float(os.getenv("COIN_MAX_SHARE") or "1.0")
STRIPE_MIN_INR = 30


def ensure_coin_schema(cur):
    cur.execute("ALTER TABLE trips ADD COLUMN IF NOT EXISTS coins_used NUMERIC(10,2) NOT NULL DEFAULT 0")
    cur.execute("""
        CREATE TABLE IF NOT EXISTS rider_coin_ledger (
            id BIGSERIAL PRIMARY KEY,
            rider_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
            trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
            entry_type TEXT NOT NULL CHECK (entry_type IN ('waiting_refund','redeem','redeem_return')),
            amount NUMERIC(10,2) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (trip_id, entry_type)
        )
    """)
    # Gives coins back on ANY cancellation, or if the final fare drops below the coins used
    cur.execute("""
        CREATE OR REPLACE FUNCTION return_trip_coins() RETURNS trigger AS $$
        DECLARE back NUMERIC(10,2) := 0;
        BEGIN
            IF NEW.status = 'cancelled' THEN
                back := NEW.coins_used;
            ELSIF NEW.status = 'completed' THEN
                back := GREATEST(NEW.coins_used - GREATEST(COALESCE(NEW.rider_total, 0) - NEW.waiting_fee, 0), 0);
            END IF;
            IF back > 0 THEN
                INSERT INTO rider_coin_ledger (rider_id, trip_id, entry_type, amount)
                VALUES (NEW.rider_id, NEW.id, 'redeem_return', back)
                ON CONFLICT (trip_id, entry_type)
                DO UPDATE SET amount = rider_coin_ledger.amount + EXCLUDED.amount;
                NEW.coins_used := NEW.coins_used - back;
            END IF;
            RETURN NEW;
        END $$ LANGUAGE plpgsql
    """)
    cur.execute("DROP TRIGGER IF EXISTS trg_return_trip_coins ON trips")
    cur.execute("""
        CREATE TRIGGER trg_return_trip_coins BEFORE UPDATE OF status ON trips
        FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.coins_used > 0)
        EXECUTE FUNCTION return_trip_coins()
    """)


def coin_balance(cur, rider_id):
    cur.execute("SELECT COALESCE(SUM(amount), 0) FROM rider_coin_ledger WHERE rider_id = %s", (rider_id,))
    return cur.fetchone()[0]


def lock_coins(cur, rider_id):
    cur.execute("SELECT pg_advisory_xact_lock(%s)", (7274040000000 + rider_id,))


def coins_for_fare(cur, rider_id, fare, min_payable=0):
    lock_coins(cur, rider_id)
    fare = round(float(fare or 0), 2)
    balance = float(coin_balance(cur, rider_id))
    limit = round(fare * COIN_MAX_SHARE, 2)
    if balance >= fare and limit >= fare:
        return fare  # fully covered, nothing left to pay
    usable = min(balance, limit, fare - min_payable)
    return max(0, math.floor(usable))


def redeem_coins(cur, rider_id, trip_id, coins):
    if coins <= 0:
        return
    cur.execute(
        "INSERT INTO rider_coin_ledger (rider_id, trip_id, entry_type, amount) VALUES (%s, %s, 'redeem', %s)",
        (rider_id, trip_id, -coins),
    )
    cur.execute("UPDATE trips SET coins_used = %s WHERE id = %s", (coins, trip_id))


def release_excess_coins(cur, trip_id):
    """Returns coins that are no longer needed after the fare drops."""
    cur.execute(
        "SELECT rider_id, GREATEST(coins_used - GREATEST(COALESCE(rider_total, 0) - waiting_fee, 0), 0) "
        "FROM trips WHERE id = %s",
        (trip_id,),
    )
    rider_id, back = cur.fetchone()
    if back <= 0:
        return
    lock_coins(cur, rider_id)
    cur.execute(
        "INSERT INTO rider_coin_ledger (rider_id, trip_id, entry_type, amount) "
        "VALUES (%s, %s, 'redeem_return', %s) "
        "ON CONFLICT (trip_id, entry_type) "
        "DO UPDATE SET amount = rider_coin_ledger.amount + EXCLUDED.amount",
        (rider_id, trip_id, back),
    )
    cur.execute("UPDATE trips SET coins_used = coins_used - %s WHERE id = %s", (back, trip_id))


def coin_info(cur, trip_id):
    cur.execute(
        "SELECT coins_used, GREATEST(COALESCE(rider_total, 0) - coins_used, 0) FROM trips WHERE id = %s",
        (trip_id,),
    )
    used, payable = cur.fetchone()
    return {"coins_used": money(used), "payable": money(payable)}


@app.get("/api/rides/coins")
@rider_db
def rider_coins(conn, uid):
    with conn.cursor() as cur:
        balance = coin_balance(cur, uid)
    return no_store({"ok": True, "balance": money(balance)})


def coin_refund_details(cur, trip_id, rider_id):
    """Full A to Z record of a coin refund, used by both the app and the email."""
    cur.execute(
        """
        SELECT t.trip_code, t.pickup_address, t.drop_address,
               COALESCE(t.arrived_pickup_lat, t.pickup_lat), COALESCE(t.arrived_pickup_lng, t.pickup_lng),
               t.arrived_lat, t.arrived_lng, t.arrived_at, t.started_at, t.completed_at,
               t.waiting_minutes, t.payment_method, t.rider_total,
               d.waiting_fee, d.gap_m, l.amount, l.created_at
        FROM trips t
        JOIN waiting_disputes d ON d.trip_id = t.id
        JOIN rider_coin_ledger l ON l.trip_id = t.id AND l.entry_type = 'waiting_refund'
        WHERE t.id = %s
        """,
        (trip_id,),
    )
    row = cur.fetchone()
    if not row:
        return None
    (code, pickup, drop, plat, plng, alat, alng, arrived, started, completed,
     minutes, method, total, fee, gap_m, coins, credited) = row
    waited = int((started - arrived).total_seconds()) if started and arrived else 0
    balance = coin_balance(cur, rider_id)
    return {
        "reference": f"VCR{trip_id:08d}",
        "coins": money(coins),
        "balance": money(balance),
        "reason": f"The driver marked arrival {gap_m} m away from your pickup point, "
                  f"more than the {WAITING_DISPUTE_RADIUS_M} m allowed.",
        "sections": [
            {"title": "Trip", "rows": [
                ["Trip ID", code],
                ["Pickup", pickup],
                ["Dropoff", drop],
                ["Completed", _ist_text(completed)],
                ["Payment method", method.capitalize()],
            ]},
            {"title": "Location check", "rows": [
                ["Your pickup point", f"{plat:.5f}, {plng:.5f}"],
                ["Driver marked arrival at", f"{alat:.5f}, {alng:.5f}"],
                ["Distance between them", f"{gap_m} m"],
                ["Allowed distance", f"{WAITING_DISPUTE_RADIUS_M} m"],
            ]},
            {"title": "Waiting time", "rows": [
                ["Driver arrived", _ist_text(arrived)],
                ["Trip started", _ist_text(started)],
                ["Total wait", f"{waited // 60} min {waited % 60} sec"],
                ["Free waiting", f"{WAIT_FREE_MIN} min"],
                ["Charged time", f"{minutes} min"],
                ["Rate", f"{_rupees(WAIT_RATE_PER_MIN)} per min"],
            ]},
            {"title": "Refund", "rows": [
                ["Reference", f"VCR{trip_id:08d}"],
                ["Fare before refund", _rupees((total or 0) + fee)],
                ["Waiting charge refunded", _rupees(fee)],
                ["Fare after refund", _rupees(total or 0)],
                ["Refunded as", f"{coins:.0f} Vista Coins (1 coin = ₹1)"],
                ["Credited on", _ist_text(credited)],
                ["Current coin balance", f"{balance:.0f} Vista Coins"],
            ]},
        ],
        "usage": f"Coins are applied automatically to your next ride, up to "
                 f"{COIN_MAX_SHARE:.0%} of the fare. No code is needed. Online payments must be "
                 f"at least {_rupees(STRIPE_MIN_INR)} after coins. If that ride is cancelled, the coins come back.",
    }


def send_coin_refund_email(to_email, d):
    """Background thread. Never raises."""
    try:
        api_key = os.getenv("RESEND_API_KEY")
        if not api_key or not to_email:
            log.warning("coin email: missing API key or recipient")
            return
        sections = "".join(
            f'<h3 style="margin:24px 0 4px">{escape(s["title"])}</h3>{email_rows(s["rows"])}'
            for s in d["sections"]
        )
        html = (
            '<div style="font-family:Helvetica,Arial,sans-serif;max-width:520px;margin:auto;padding:24px;color:#000">'
            '<b style="font-size:20px">Vistaride</b>'
            f'<h1 style="font-size:28px">{d["coins"]:.0f} Vista Coins added</h1>'
            f'<p style="color:#555">{escape(d["reason"])}</p>{sections}'
            f'<h3>How to use your coins</h3>{email_block(d["usage"])}'
            f'<p><a href="{FRONTEND_URL}/go/activity" style="display:block;background:#000;color:#fff;'
            'text-align:center;padding:14px;border-radius:8px;text-decoration:none">View your trip</a></p></div>'
        )
        res = requests.post(
            "https://api.resend.com/emails",
            headers={"Authorization": f"Bearer {api_key}"},
            json={"from": os.getenv("RESEND_FROM") or "Vistaride <help@vantedgee.me>",
                  "to": [to_email],
                  "subject": f"[{d['reference']}] Waiting charge refunded as Vista Coins",
                  "html": html},
            timeout=15,
        )
        log.warning("coin email: status=%s body=%s", res.status_code, res.text[:300])
        res.raise_for_status()
    except Exception:
        log.exception("coin email: failed to send")


def waiting_reply(reply, action="chat", ticket_id=None, refund=None):
    return jsonify({"ok": True, "reply": reply, "action": action, "ticket_id": ticket_id,
                    "refund": refund, "email": g.session_user.get("email")})


def waiting_ticket(conn, uid, trip_code, turns, reply):
    ticket_id = create_help_ticket(
        conn, uid, trip_code, "Fare or billing issue: Waiting charge refund",
        turns + [{"role": "model", "text": reply}], "ticket")
    return waiting_reply(reply, "ticket", ticket_id)


def credit_waiting_coins(cur, uid, trip_id, fee):
    lock_coins(cur, uid)
    cur.execute(
        "INSERT INTO rider_coin_ledger (rider_id, trip_id, entry_type, amount) "
        "VALUES (%s, %s, 'waiting_refund', %s) ON CONFLICT DO NOTHING",
        (uid, trip_id, fee),
    )


def handle_waiting_dispute(conn, uid, trip_code, turns):
    with conn.cursor() as cur:
        trip = lock_trip(cur, trip_code)  # stops two messages refunding twice
        if not trip or trip["rider_id"] != uid:
            return error("Trip not found.", 404)

        cur.execute("SELECT status, waiting_fee FROM waiting_disputes WHERE trip_id = %s", (trip["id"],))
        done = cur.fetchone()
        if done:
            pending = done[0] == "manual_pending"
            if pending:  # approved earlier but never paid: pay it in coins now
                credit_waiting_coins(cur, uid, trip["id"], done[1])
                cur.execute("UPDATE waiting_disputes SET status = 'refunded' WHERE trip_id = %s", (trip["id"],))
            details = coin_refund_details(cur, trip["id"], uid)
            conn.commit()
            if not details:  # refunded to the card before coins existed
                return waiting_reply(f"The waiting charge of {_rupees(done[1])} for this trip "
                                     "has already been refunded to your payment method.")
            if pending:
                _pool.submit(send_coin_refund_email, g.session_user.get("email"), details)
            return waiting_reply("Here are the full details of your waiting charge refund.",
                                 "refunded", refund=details)

        cur.execute(
            """
            SELECT waiting_fee, waiting_minutes, arrived_at, started_at, pickup_address,
                   COALESCE(arrived_pickup_lat, pickup_lat), COALESCE(arrived_pickup_lng, pickup_lng),
                   arrived_lat, arrived_lng, commission_rate
            FROM trips WHERE id = %s
            """,
            (trip["id"],),
        )
        (fee, minutes, arrived_at, started_at, address,
         plat, plng, alat, alng, rate) = cur.fetchone()

        if trip["status"] != "completed" or fee <= 0:
            conn.rollback()
            return waiting_reply("No waiting charge was billed on this trip, so there is nothing to refund.")

        if alat is None or alng is None:
            conn.rollback()
            return waiting_ticket(conn, uid, trip_code, turns,
                                  "We couldn't find the driver's arrival location for this trip, "
                                  "so our support team will check it.")

        gap_m = round(haversine_km(plat, plng, alat, alng) * 1000)
        waited = int((started_at - arrived_at).total_seconds()) if started_at and arrived_at else 0

        if gap_m <= WAITING_DISPUTE_RADIUS_M:
            conn.rollback()
            return waiting_reply(
                "A refund is not possible. Our records show the driver arrived at your pickup point.\n\n"
                f"Trip: {trip_code}\n"
                f"Pickup: {address}\n"
                f"Pickup location: {plat:.5f}, {plng:.5f}\n"
                f"Driver arrival location: {alat:.5f}, {alng:.5f}\n"
                f"Distance between them: {gap_m} m (allowed: {WAITING_DISPUTE_RADIUS_M} m)\n"
                f"Arrived: {_ist_text(arrived_at)}\n"
                f"Trip started: {_ist_text(started_at)}\n"
                f"Total wait: {waited // 60} min {waited % 60} sec\n"
                f"Free waiting: {WAIT_FREE_MIN} min\n"
                f"Chargeable: {minutes} min\n"
                f"Waiting charge: {_rupees(fee)}\n\n"
                "If you still disagree, choose Contact customer support."
            )

        # Commission was already taken on the fee, so the driver is debited only their share
        debit = (fee * (1 - (rate or 0))).quantize(Decimal("0.01"), ROUND_HALF_UP)
        cur.execute(
            "INSERT INTO waiting_disputes (trip_id, status, waiting_fee, driver_debit, gap_m) "
            "VALUES (%s, 'refunded', %s, %s, %s)",
            (trip["id"], fee, debit, gap_m),
        )
        credit_waiting_coins(cur, uid, trip["id"], fee)
        cur.execute(
            "UPDATE trips SET rider_total = rider_total - %s, waiting_fee = 0 WHERE id = %s",
            (fee, trip["id"]),
        )
        cur.execute(
            "INSERT INTO wallet_ledger (driver_id, entry_type, amount, trip_id) "
            "VALUES (%s, 'adjustment', %s, %s)",
            (trip["driver_id"], -debit, trip["id"]),
        )
        cur.execute(
            "INSERT INTO notifications (user_id, kind, title, body) VALUES (%s, 'payment', %s, %s)",
            (trip["driver_id"], "Waiting charge reversed",
             f"Trip {trip_code}: you marked arrival {gap_m} m from the pickup. "
             f"₹{debit} was deducted from your wallet."),
        )
        enforce_dues_limit(cur, trip["driver_id"])
        details = coin_refund_details(cur, trip["id"], uid)
    conn.commit()
    invalidate_driver_overview(trip["driver_id"])
    _pool.submit(send_coin_refund_email, g.session_user.get("email"), details)
    return waiting_reply(f"Your refund is done. {details['coins']:.0f} Vista Coins were added to your account.",
                         "refunded", refund=details)


@app.post("/api/rides/history/<trip_code>/help/assist")
@rider_db
def rider_history_assist(conn, uid, trip_code):
    data = body_dict()
    topic = str(data.get("topic") or "")
    issue_id = str(data.get("issue") or "")
    issue = HELP_OPTIONS.get(topic, {}).get(issue_id)
    turns = help_history(data.get("messages"))
    if not issue or not turns or turns[-1]["role"] != "user":
        return error("Choose a concern and type your question.")
    if onboarding_rate_limited("helpai", uid, 10):
        return error("Too many messages. Please wait a minute.", 429)
    with conn.cursor() as cur:
        t = history_trip(cur, uid, trip_code)
    conn.rollback()
    if not t:
        return error("Trip not found.", 404)

    if (topic, issue_id) == ("billing", "waiting"):
        return handle_waiting_dispute(conn, uid, trip_code, turns)

    if (topic, issue_id) in URGENT_ISSUES:
        action = "agent"
        reply = "If anyone is in danger or hurt, call 112 now. I’m passing this to a support agent."
    else:
        facts = {k: t[k] for k in ("code", "status", "at", "ride_name", "total", "breakdown",
                                   "payment_method", "distance_km", "duration_min")}
        system = (
            "You are Vistaride's support assistant. Reply in the customer's language, in plain text, "
            "under 90 words. Help only with this trip and concern. Try to solve it yourself first, and "
            "ask for one missing detail if needed. Set action to 'chat' while you can still help. Set "
            "'ticket' when someone must check or change something (refund, fare correction, lost item, "
            "account change) or the customer is still not satisfied. Set 'agent' for danger, harassment, "
            "injury, or when the customer asks for a human. Never promise a refund or a timeline, never "
            "claim you changed anything, and never invent a ticket number. If anyone is in danger, "
            "tell them to call 112 first.\n"
            f"Concern: {HISTORY_TOPICS[topic]} - {issue}\nTrip data: {json.dumps(facts)}"
        )
        try:
            result = json.loads(ask_gemini(system, turns, HELP_SCHEMA))
            reply, action = str(result["reply"]).strip(), result["action"]
            if action not in ("chat", "ticket", "agent") or not reply:
                raise ValueError("bad Gemini result")
        except (requests.RequestException, ConfigError, ValueError, KeyError, TypeError, AttributeError):
            log.exception("help assist: Gemini failed")
            action = "agent" if topic == "safety" else "ticket"
            reply = "I can’t answer right now, so I’m passing this to our support team."
            if topic == "safety":
                reply += " If anyone is in danger, call 112."

    if action == "chat" and sum(m["role"] == "user" for m in turns) >= HELP_AI_MAX_TURNS:
        action = "ticket"
        reply += "\n\nI’m passing this to our support team so they can check it."

    ticket_id = None
    if action != "chat":
        ticket_id = create_help_ticket(conn, uid, trip_code, f"{HISTORY_TOPICS[topic]}: {issue}",
                                       turns + [{"role": "model", "text": reply}], action)
    return jsonify({"ok": True, "reply": reply, "action": action, "ticket_id": ticket_id,
                    "email": g.session_user.get("email")})

init_db()

if __name__ == "__main__":
    port = int(os.getenv("PORT", 5000))
    log.info("startup: listening on 0.0.0.0:%s", port)
    app.run(host="0.0.0.0", port=port, debug=True)