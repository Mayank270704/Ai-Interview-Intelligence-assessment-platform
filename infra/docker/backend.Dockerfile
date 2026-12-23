FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend .
# The auth rate limiter does not rely on uvicorn's proxy handling: it reads
# X-Forwarded-For itself, TRUSTED_PROXY_HOPS entries from the right (see
# app/core/rate_limit.py and "Behind a reverse proxy" in the README). Never set
# FORWARDED_ALLOW_IPS=* expecting it to identify visitors: uvicorn then takes the
# leftmost entry, which the visitor writes.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
