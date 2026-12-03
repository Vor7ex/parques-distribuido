FROM node:22-alpine AS frontend-builder

WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
COPY specs/001-parques-distribuido/contracts/events.schema.json /app/specs/001-parques-distribuido/contracts/events.schema.json
RUN npm run build


FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PARQUES_HOST=0.0.0.0 \
    PARQUES_STATIC_DIR=/app/frontend/dist \
    PARQUES_DB_PATH=/data/parques.db

WORKDIR /app/backend

COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/src ./src
COPY specs/001-parques-distribuido/contracts/events.schema.json /app/specs/001-parques-distribuido/contracts/events.schema.json
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

RUN mkdir -p /data

EXPOSE 8765

CMD ["python", "-m", "src.server"]
