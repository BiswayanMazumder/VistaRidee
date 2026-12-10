import ipaddress
import logging
import os
import time

import requests
from flask import Flask, g, jsonify, request
from flask_cors import CORS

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

NOMINATIM_REVERSE_URL = "https://nominatim.openstreetmap.org/reverse"
NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
PHOTON_REVERSE_URL = "https://photon.komoot.io/reverse"
PHOTON_SEARCH_URL = "https://photon.komoot.io/api/"
IP_API_URL = "http://ip-api.com/json/{ip}"
IPWHO_URL = "https://ipwho.is/{ip}"

CONTACT ='biswayanmazumder27@gmail.com'
if not CONTACT or "example.com" in CONTACT:
    log.warning(
        "startup: CONTACT_EMAIL is not set to a real address. Nominatim blocks placeholder User-Agents (HTTP 403)."
    )
    CONTACT = CONTACT or "unset"
HEADERS = {
    "User-Agent": f"VistaRideApp/1.0 ({CONTACT})",
    "Accept-Language": "en",
}
TIMEOUT = 8
CACHE_MAX = 500
REVERSE_CACHE = {}
SEARCH_CACHE = {}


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


def parse_nominatim(item):
    addr = item.get("address", {}) or {}
    city = (
        addr.get("city")
        or addr.get("town")
        or addr.get("village")
        or addr.get("suburb")
        or addr.get("state_district")
        or ""
    )
    street = " ".join(p for p in [addr.get("house_number"), addr.get("road")] if p)
    area = addr.get("neighbourhood") or addr.get("suburb") or addr.get("quarter") or ""
    name = item.get("name") or ""

    parts = []
    if name and name not in street:
        parts.append(name)
    parts = join_unique(parts + [street, area, city])

    display = item.get("display_name", "")
    return {
        "address": display,
        "short_address": ", ".join(parts) or display,
        "city": city,
        "state": addr.get("state", ""),
        "country": addr.get("country", ""),
        "country_code": (addr.get("country_code") or "").upper(),
    }


def parse_photon(feature):
    p = feature.get("properties", {}) or {}
    city = p.get("city") or p.get("town") or p.get("village") or p.get("county") or p.get("district") or ""
    street = " ".join(x for x in [p.get("housenumber"), p.get("street")] if x)
    area = p.get("district") or p.get("locality") or ""
    name = p.get("name") or ""

    short = join_unique([name, street, area, city])
    full = join_unique([name, street, area, city, p.get("state"), p.get("postcode"), p.get("country")])
    return {
        "address": ", ".join(full),
        "short_address": ", ".join(short) or ", ".join(full),
        "city": city,
        "state": p.get("state", ""),
        "country": p.get("country", ""),
        "country_code": (p.get("countrycode") or "").upper(),
    }


def nominatim_reverse(lat, lng):
    res = requests.get(
        NOMINATIM_REVERSE_URL,
        params={
            "lat": lat,
            "lon": lng,
            "format": "jsonv2",
            "addressdetails": 1,
            "zoom": 18,
            "accept-language": "en",
        },
        headers=HEADERS,
        timeout=TIMEOUT,
    )
    log.debug("nominatim reverse: status=%s body=%s", res.status_code, res.text[:300])
    res.raise_for_status()
    payload = res.json()
    if "error" in payload:
        raise ValueError(f"nominatim error: {payload['error']}")
    return parse_nominatim(payload)


def photon_reverse(lat, lng):
    res = requests.get(
        PHOTON_REVERSE_URL,
        params={"lat": lat, "lon": lng, "lang": "en"},
        headers=HEADERS,
        timeout=TIMEOUT,
    )
    log.debug("photon reverse: status=%s body=%s", res.status_code, res.text[:300])
    res.raise_for_status()
    features = res.json().get("features") or []
    if not features:
        raise ValueError("photon returned no features")
    return parse_photon(features[0])


def nominatim_search(q, coords):
    params = {
        "q": q,
        "format": "jsonv2",
        "addressdetails": 1,
        "limit": 6,
        "accept-language": "en",
    }
    if coords:
        lat, lng = coords
        d = 0.5
        params["viewbox"] = f"{lng - d},{lat + d},{lng + d},{lat - d}"
        params["bounded"] = 0
    res = requests.get(NOMINATIM_SEARCH_URL, params=params, headers=HEADERS, timeout=TIMEOUT)
    log.debug("nominatim search: status=%s body=%s", res.status_code, res.text[:300])
    res.raise_for_status()
    out = []
    for item in res.json():
        try:
            out.append({"lat": float(item["lat"]), "lng": float(item["lon"]), **parse_nominatim(item)})
        except (KeyError, TypeError, ValueError):
            log.warning("nominatim search: skipping malformed item %s", item)
    return out


def photon_search(q, coords):
    params = {"q": q, "limit": 6, "lang": "en"}
    if coords:
        params["lat"], params["lon"] = coords
    res = requests.get(PHOTON_SEARCH_URL, params=params, headers=HEADERS, timeout=TIMEOUT)
    log.debug("photon search: status=%s body=%s", res.status_code, res.text[:300])
    res.raise_for_status()
    out = []
    for f in res.json().get("features") or []:
        try:
            lng, lat = f["geometry"]["coordinates"][:2]
            out.append({"lat": float(lat), "lng": float(lng), **parse_photon(f)})
        except (KeyError, TypeError, ValueError):
            log.warning("photon search: skipping malformed feature %s", f)
    return out


def with_fallback(label, providers):
    for name, fn in providers:
        try:
            result = fn()
            if result:
                log.debug("%s: %s succeeded", label, name)
                return result
            log.warning("%s: %s returned nothing", label, name)
        except (requests.RequestException, ValueError, KeyError, TypeError):
            log.exception("%s: %s failed, trying next provider", label, name)
    return None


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


@app.get("/api/health")
def health():
    return jsonify({"ok": True})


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
        place = with_fallback(
            "reverse",
            [
                ("nominatim", lambda: nominatim_reverse(lat, lng)),
                ("photon", lambda: photon_reverse(lat, lng)),
            ],
        )
        if not place:
            return error("Could not look up the address right now.", 502)
        if len(REVERSE_CACHE) >= CACHE_MAX:
            REVERSE_CACHE.clear()
        REVERSE_CACHE[key] = place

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
    key = (q.lower(), round(coords[0], 1) if coords else None, round(coords[1], 1) if coords else None)

    results = SEARCH_CACHE.get(key)
    if results is not None:
        log.debug("search: cache hit for %s", key)
    else:
        results = with_fallback(
            "search",
            [
                ("nominatim", lambda: nominatim_search(q, coords)),
                ("photon", lambda: photon_search(q, coords)),
            ],
        )
        if results is None:
            return error("Could not search right now.", 502)
        if len(SEARCH_CACHE) >= CACHE_MAX:
            SEARCH_CACHE.clear()
        SEARCH_CACHE[key] = results

    log.debug("search: returning %d results", len(results))
    return jsonify({"ok": True, "results": results})


@app.get("/api/location/ip")
def ip_location():
    ip = client_ip()
    found = None

    for name, fn in (("ip-api", lookup_ip_api), ("ipwho.is", lookup_ipwho)):
        try:
            found = fn(ip)
            log.debug("ip_location: %s succeeded", name)
            break
        except (requests.RequestException, ValueError, KeyError):
            log.exception("ip_location: %s failed", name)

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