"""Django settings. All secrets and environment-specific values come from env vars (.env locally)."""

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def env_list(name: str, default: str = "") -> list[str]:
    return [item.strip() for item in os.environ.get(name, default).split(",") if item.strip()]


DEBUG = os.environ.get("DJANGO_DEBUG", "false").lower() == "true"
SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY") or ("dev-only-insecure-key" if DEBUG else None)
if not SECRET_KEY:
    raise RuntimeError("DJANGO_SECRET_KEY must be set when DJANGO_DEBUG is false")

ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1")
# Render and Vercel set these to the deployment's own hostname; allowing it keeps health checks working.
for host_var in ("RENDER_EXTERNAL_HOSTNAME", "VERCEL_URL", "VERCEL_PROJECT_PRODUCTION_URL"):
    if os.environ.get(host_var):
        ALLOWED_HOSTS.append(os.environ[host_var])

# The API is stateless (no models, no auth), so only the minimum apps are installed.
INSTALLED_APPS = [
    "corsheaders",
    "rest_framework",
    "planner",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    # Route geometry + heatmap arrays are large but compress ~5x.
    "django.middleware.gzip.GZipMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "django.middleware.common.CommonMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
DATABASES: dict = {}

USE_TZ = True
TIME_ZONE = "UTC"

CORS_ALLOWED_ORIGINS = env_list("CORS_ALLOWED_ORIGINS", "http://localhost:5173")

REST_FRAMEWORK = {
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": [],
    "UNAUTHENTICATED_USER": None,
}

# In-process cache for geocoding, route options and forecasts. The server runs ONE process with
# several threads (see render.yaml) so every request shares it.
CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "OPTIONS": {"MAX_ENTRIES": 20_000}}}

if not DEBUG:
    # Render terminates TLS at its proxy (and redirects HTTP → HTTPS there).
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SECURE_HSTS_SECONDS = 60 * 60 * 24

SILENCED_SYSTEM_CHECKS = [
    "security.W003",  # CSRF: the API uses no cookies, sessions or logins, so there's nothing to forge.
    "security.W008",  # SSL redirect: done by Render's edge; redirecting here would break its health check.
]

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "loggers": {"planner": {"handlers": ["console"], "level": "INFO"}},
}

# --- Third-party APIs -------------------------------------------------------
# Tolerate a key pasted into a dashboard with stray whitespace, quotes or the "ORS_API_KEY=" prefix.
ORS_API_KEY = os.environ.get("ORS_API_KEY", "").strip().removeprefix("ORS_API_KEY=").strip().strip("'\"")
ORS_BASE_URL = os.environ.get("ORS_BASE_URL", "https://api.heigit.org")
GEOCODE_COUNTRY = os.environ.get("GEOCODE_COUNTRY", "US")
OPEN_METEO_URL = os.environ.get("OPEN_METEO_URL", "https://api.open-meteo.com/v1/forecast")
HTTP_TIMEOUT_SECONDS = 25
