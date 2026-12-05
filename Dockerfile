FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py content.json ./
COPY server ./server
COPY static ./static

# state lives in one mounted directory; pre-create it as the runtime user so a
# fresh named volume inherits that ownership
RUN useradd --uid 10001 --create-home app \
    && mkdir -p /data \
    && chown -R app:app /data /app

ARG GIT_SHA=dev
ARG BUILD_TIME=unknown
ENV GIT_SHA=${GIT_SHA} \
    BUILD_TIME=${BUILD_TIME} \
    SC_DB=/data/data.db \
    PORT=8787

USER app
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=4s --start-period=8s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8787/health', timeout=3).status==200 else 1)"

CMD ["python", "app.py"]
