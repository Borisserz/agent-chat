FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui \
      libreoffice-impress-nogui \
      libreoffice-common \
      fonts-dejavu-core \
      fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && addgroup --system appuser \
    && adduser --system --ingroup appuser --home /home/appuser appuser \
    && mkdir -p /data/uploads /app /home/appuser \
    && chown -R appuser:appuser /data/uploads /app /home/appuser \
    && soffice --version

ENV HOME=/home/appuser
WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

COPY . .
RUN chown -R appuser:appuser /app /data/uploads /home/appuser

USER appuser

EXPOSE 8000

CMD ["sh", "-c", "uv run --no-sync alembic upgrade head && uv run --no-sync uvicorn app.main:app --host 0.0.0.0 --port 8000"]
