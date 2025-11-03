# gateway/utils/healthcheck.py
import os
import time
import requests
from dotenv import load_dotenv
from requests.exceptions import RequestException

# === Load environment variables ===
load_dotenv()

# === All Service Base URLs (auto from .env or fallback to localhost) ===
SERVICE_URLS = {
    'auth': os.environ.get('AUTH_SERVICE_URL', 'http://127.0.0.1:5001'),
    'market': os.environ.get('MARKET_SERVICE_URL', 'http://127.0.0.1:5002'),
    'wallet': os.environ.get('WALLET_SERVICE_URL', 'http://127.0.0.1:5003'),
    'verify': os.environ.get('VERIFY_SERVICE_URL', 'http://127.0.0.1:5004'),
    'chat': os.environ.get('CHAT_SERVICE_URL', 'http://127.0.0.1:5005'),
    'admin': os.environ.get('ADMIN_SERVICE_URL', 'http://127.0.0.1:5006'),
    'notification': os.environ.get('NOTIFY_SERVICE_URL', 'http://127.0.0.1:5007'),
}

# === Optional admin endpoint (only if admin service is running) ===
ADMIN_MODULES_ENDPOINT = f"{SERVICE_URLS['admin'].rstrip('/')}/api/admin/modules"

# === Cache to avoid repeated health checks (refresh every 10s) ===
_last_health_cache = {"time": 0, "data": None}


# === Single Service Health ===
def service_health(service_name: str):
    """Ping /health or root endpoint to verify a service."""
    url = SERVICE_URLS.get(service_name)
    if not url:
        return {'service': service_name, 'status': 'unknown'}

    # Try both /health and root endpoint
    for endpoint in [f"{url.rstrip('/')}/health", url.rstrip('/')]:
        try:
            resp = requests.get(endpoint, timeout=3)
            if resp.status_code == 200:
                return {'service': service_name, 'status': 'running'}
        except RequestException:
            continue

    return {'service': service_name, 'status': 'down'}


# === Check All Services (cached for 10 seconds) ===
def all_services_health():
    """Check health for all microservices (cached for 10s)."""
    global _last_health_cache
    if time.time() - _last_health_cache["time"] < 10 and _last_health_cache["data"]:
        return _last_health_cache["data"]

    statuses = {}
    for name in SERVICE_URLS.keys():
        statuses[name] = service_health(name)

    _last_health_cache = {"time": time.time(), "data": statuses}
    return statuses


# === Fetch Admin Module Statuses (optional) ===
def get_admin_module_statuses():
    """Fetch admin module states, fallback to 'running' if unreachable."""
    try:
        resp = requests.get(ADMIN_MODULES_ENDPOINT, timeout=3)
        if resp.status_code == 200:
            data = resp.json()
            if isinstance(data, list):
                return {m.get('name', 'unknown'): m.get('status', 'unknown') for m in data}
            elif isinstance(data, dict):
                return data
    except RequestException:
        pass

    # Fallback: assume everything running to keep Gateway functional
    return {name: "running" for name in SERVICE_URLS.keys()}


# === Combine Health + Module ===
def full_system_overview():
    """Unified dashboard combining health + admin module states."""
    health_data = all_services_health()
    module_data = get_admin_module_statuses()

    overview = {}
    for name in SERVICE_URLS.keys():
        overview[name] = {
            "health": health_data.get(name, {}).get("status", "unknown"),
            "module": module_data.get(name, "unknown")
        }
    return overview
if __name__ == "__main__":
    print("Loaded service URLs:")
    for name, url in SERVICE_URLS.items():
        print(f"  {name}: {url}")
