import os
import requests
from flask import Flask, send_from_directory, request, jsonify, Response
from flask_cors import CORS
from dotenv import load_dotenv
from middleware.auth_middleware import require_jwt
from utils.healthcheck import SERVICE_URLS, all_services_health, get_admin_module_statuses

# === Load environment variables ===
load_dotenv()

app = Flask(__name__, static_folder='../frontend', template_folder='templates')
CORS(app)

# === Public (non-auth) API paths ===
PUBLIC_PATHS = [
    '/api/auth/login',
    '/api/auth/register',
    '/api/auth/forgot-password',
    '/api/market/all',
    '/api/market/listings',
    '/api/price/check',
    '/api/market/price-range',
    '/api/market',
    '/api/admin/login'
]

# === Admin details ===
ADMIN_EMAIL = "L4kushwaha@gmail.com"
ADMIN_PASSWORD = "ELEGENT1832"
ADMIN_PHONE = "7905584212"
ADMIN_NAME = "Admin"

# ==================================================
# 🏠 FRONTEND ROUTES
# ==================================================
@app.route('/')
def index():
    return send_from_directory(app.static_folder, 'index.html')

@app.route('/<path:path>')
def serve_static(path):
    full_path = os.path.join(app.static_folder, path)
    if os.path.exists(full_path):
        return send_from_directory(app.static_folder, path)
    return send_from_directory(app.static_folder, 'index.html')

# ==================================================
# ❤️ HEALTH ROUTES
# ==================================================
@app.route('/health')
def health():
    return jsonify({'gateway': 'ok'})

@app.route('/health/services')
def services_health():
    return jsonify(all_services_health())

@app.route('/health/modules')
def modules_health():
    return jsonify(get_admin_module_statuses())

# ==================================================
# 👑 ADMIN LOGIN (direct login)
# ==================================================
@app.route('/api/admin/login', methods=['POST'])
def admin_login():
    data = request.get_json() or {}
    email = data.get("email")
    password = data.get("password")

    if email == ADMIN_EMAIL and password == ADMIN_PASSWORD:
        print("✅ Admin logged in successfully")
        return jsonify({
            "message": "Admin login successful",
            "role": "admin",
            "user": {
                "name": ADMIN_NAME,
                "email": ADMIN_EMAIL,
                "phone": ADMIN_PHONE
            }
        }), 200

    return jsonify({"error": "Invalid admin credentials"}), 401

# ==================================================
# 🔁 MAIN API PROXY ROUTE
# ==================================================
@app.route('/api/<service>/', defaults={'path': ''}, methods=['GET', 'POST', 'PUT', 'DELETE', 'PATCH'])
@app.route('/api/<service>/<path:path>', methods=['GET', 'POST', 'PUT', 'DELETE', 'PATCH'])
@require_jwt(public_paths=PUBLIC_PATHS)
def proxy(service, path):
    base = SERVICE_URLS.get(service)
    if not base:
        return jsonify({"error": f"Unknown service '{service}'"}), 404

    # ✅ Normalize base and path to avoid double slashes
    base = base.rstrip('/')
    path = path.lstrip('/')
    target_url = f"{base}/{path}" if path else base

    print(f"🔁 [{request.method}] Forwarding → {target_url}")

    headers = {
        k: v for k, v in request.headers.items()
        if k.lower() not in ['host', 'content-length', 'accept-encoding', 'connection']
    }
    headers['Content-Type'] = request.headers.get('Content-Type', 'application/json')

    try:
        resp = requests.request(
            method=request.method,
            url=target_url,
            headers=headers,
            params=request.args,
            data=request.get_data(),
            files=request.files if request.files else None,
            timeout=10,
        )

        excluded_headers = ['content-encoding', 'transfer-encoding', 'connection']
        response_headers = [(k, v) for k, v in resp.headers.items() if k.lower() not in excluded_headers]

        print(f"✅ Response from {service.upper()} ({resp.status_code})")
        return Response(resp.content, resp.status_code, response_headers)

    except requests.exceptions.RequestException as e:
        print(f"❌ Error connecting to {service}: {e}")
        return jsonify({
            "error": f"{service.capitalize()} Service Unreachable",
            "details": str(e)
        }), 502

# ==================================================
# ⚙️ ADMIN DASHBOARD INFO
# ==================================================
@app.route('/api/admin/controls', methods=['GET'])
def admin_controls():
    return jsonify({
        "admin": ADMIN_NAME,
        "modules": get_admin_module_statuses(),
        "services": all_services_health()
    }), 200

# ==================================================
# 🚀 START GATEWAY
# ==================================================
if __name__ == "__main__":
    port = int(os.environ.get('GATEWAY_PORT', 5000))
    print(f"\n🚀 Gateway running on http://localhost:{port}")
    print("🛰️ Connected Services:")
    for name, url in SERVICE_URLS.items():
        print(f"   → {name}: {url}")
    app.run(host='0.0.0.0', port=port, debug=True)
