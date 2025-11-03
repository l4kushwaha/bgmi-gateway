# === gateway/middleware/auth_middleware.py ===
import os
import jwt
from functools import wraps
from flask import request, jsonify, g

# Use the same secret as the Auth Service to decode issued tokens
JWT_SECRET = os.environ.get("JWT_SECRET", "dev_gateway_secret")
JWT_ALGORITHM = os.environ.get("JWT_ALGORITHM", "HS256")


def verify_jwt_token(token: str):
    """Decode and verify JWT; return payload or None."""
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        return payload
    except jwt.ExpiredSignatureError:
        return {"error": "Token expired"}
    except jwt.InvalidTokenError:
        return {"error": "Invalid token"}
    except Exception as e:
        return {"error": str(e)}


def require_jwt(public_paths=None):
    """
    Flask decorator for JWT verification.
    Skips JWT check for routes starting with any prefix in `public_paths`.
    Example:
        @require_jwt(public_paths=['/login', '/register'])
    """
    public_paths = public_paths or []

    def decorator(func):
        @wraps(func)
        def wrapper(*args, **kwargs):
            # Check if this path is public
            path = request.path or ""
            for pub in public_paths:
                if path.startswith(pub):
                    return func(*args, **kwargs)

            # Extract Authorization header
            auth_header = request.headers.get("Authorization", "")
            if not auth_header.startswith("Bearer "):
                return jsonify({"error": "Authorization header missing or invalid"}), 401

            token = auth_header.split(" ")[1]
            payload = verify_jwt_token(token)

            # If verification failed, payload will contain "error"
            if isinstance(payload, dict) and "error" in payload:
                return jsonify(payload), 401

            # Attach user payload safely to Flask global context
            g.user = payload
            return func(*args, **kwargs)

        return wrapper
    return decorator
