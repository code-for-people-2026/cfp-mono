#!/usr/bin/env bash
# Pull a prebuilt a-j-oker image from ACR and roll out cfp-aj-web on ECS with
# automatic rollback and bounded disk retention. Never builds on ECS.
set -euo pipefail

IMAGE="${AJ_WEB_IMAGE:?AJ_WEB_IMAGE (registry/namespace/repo:tag@sha256:...) is required}"
RELEASE_TAG="${AJ_WEB_RELEASE:?AJ_WEB_RELEASE is required}"

CONTAINER_NAME="${AJ_WEB_CONTAINER:-cfp-aj-web}"
ROLLBACK_NAME="${CONTAINER_NAME}-rollback"
ENV_FILE="${AJ_WEB_ENV_FILE:-/opt/cfp-hello-agent/private/aj-web.env}"
DATA_DIR="${AJ_WEB_DATA_DIR:-/opt/cfp-hello-agent/aj-web-data}"
LEDGER_DIR="${AJ_WEB_LEDGER_DIR:-/opt/cfp-hello-agent/privacy-ops/aj-web/ledger}"
HOST_PORT="${AJ_WEB_PORT:-3319}"
HEALTH_URL="http://127.0.0.1:${HOST_PORT}/api/ready"
LOCK_FILE="/var/lock/cfp-aj-web-deploy.lock"

exec 9>"$LOCK_FILE"
flock -n 9 || { echo "Another cfp-aj-web deployment is in progress" >&2; exit 1; }

[[ -f "$ENV_FILE" ]] || { echo "Missing env file: $ENV_FILE" >&2; exit 1; }
[[ -d "$DATA_DIR" ]] || { echo "Missing data dir: $DATA_DIR" >&2; exit 1; }
[[ -d "$LEDGER_DIR" ]] || { echo "Missing ledger dir: $LEDGER_DIR" >&2; exit 1; }

echo "[1/5] Pulling prebuilt image: $IMAGE"
docker pull "$IMAGE"

PREV_IMAGE_ID=""
HAD_PREV="false"
if docker inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
  HAD_PREV="true"
  PREV_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$CONTAINER_NAME")"
fi

rollback() {
  echo "Deployment verification failed; rolling back to previous container..." >&2
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  if [[ "$HAD_PREV" == "true" ]] && docker inspect "$ROLLBACK_NAME" >/dev/null 2>&1; then
    docker rename "$ROLLBACK_NAME" "$CONTAINER_NAME"
    docker start "$CONTAINER_NAME" >/dev/null
    for _ in $(seq 1 30); do
      if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
        echo "Rollback succeeded: previous $CONTAINER_NAME is healthy." >&2
        return 0
      fi
      sleep 1
    done
    echo "WARNING: Rollback container started but did not pass $HEALTH_URL within 30s." >&2
  fi
}

echo "[2/5] Preparing rollback container slot"
docker rm -f "$ROLLBACK_NAME" >/dev/null 2>&1 || true
if [[ "$HAD_PREV" == "true" ]]; then
  docker stop --time 20 "$CONTAINER_NAME" >/dev/null || true
  docker rename "$CONTAINER_NAME" "$ROLLBACK_NAME"
fi

echo "[3/5] Starting new $CONTAINER_NAME ($RELEASE_TAG)"
if ! docker run -d \
  --name "$CONTAINER_NAME" \
  --restart unless-stopped \
  --init \
  --env-file "$ENV_FILE" \
  -e "HELLO_RELEASE=${RELEASE_TAG}" \
  -p "127.0.0.1:${HOST_PORT}:3310" \
  -v "${DATA_DIR}:/data" \
  -v "${LEDGER_DIR}:/privacy-ledger" \
  --memory 1g \
  --cpus 1.0 \
  --security-opt no-new-privileges:true \
  --cap-drop ALL \
  --log-driver json-file \
  --log-opt max-size=10m \
  --log-opt max-file=3 \
  "$IMAGE" >/dev/null; then
  rollback
  exit 1
fi

echo "[4/5] Verifying readiness ($HEALTH_URL)"
READY="false"
for i in $(seq 1 60); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    READY="true"
    echo "Ready after ${i}s: $(curl -fsS "$HEALTH_URL")"
    break
  fi
  if ! docker ps --format '{{.Names}}' | grep -qx "$CONTAINER_NAME"; then
    echo "Container $CONTAINER_NAME exited prematurely:" >&2
    docker logs "$CONTAINER_NAME" --tail 40 >&2 || true
    break
  fi
  sleep 1
done

if [[ "$READY" != "true" ]]; then
  docker logs "$CONTAINER_NAME" --tail 40 >&2 || true
  rollback
  exit 1
fi

echo "[5/5] Retiring old rollback container & pruning stale a-j-oker images (keeping current + 1 previous)"
docker rm -f "$ROLLBACK_NAME" >/dev/null 2>&1 || true

NEW_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$CONTAINER_NAME")"
# Prune unreferenced build cache and older cfp-a-j-oker / cfp-hello-agent images not used by any running container,
# while preserving the immediate previous image (PREV_IMAGE_ID) for instant local rollback if needed.
docker builder prune --all --force >/dev/null 2>&1 || true
mapfile -t RUNNING_IDS < <(docker ps -q | xargs -r docker inspect --format '{{.Image}}' | sort -u)
for img_id in $(docker images --no-trunc --format '{{.Repository}} {{.ID}}' | awk '$1 ~ /(cfp-a-j-oker|cfp-hello-agent)$/ {print $2}' | sort -u); do
  [[ "$img_id" == "$NEW_IMAGE_ID" ]] && continue
  [[ -n "$PREV_IMAGE_ID" && "$img_id" == "$PREV_IMAGE_ID" ]] && continue
  in_use="false"
  for rid in "${RUNNING_IDS[@]}"; do
    if [[ "$img_id" == "$rid" ]]; then
      in_use="true"
      break
    fi
  done
  if [[ "$in_use" == "false" ]]; then
    docker rmi -f "$img_id" >/dev/null 2>&1 || true
  fi
done

df -h /
echo "DEPLOY_AJ_WEB_OK"
