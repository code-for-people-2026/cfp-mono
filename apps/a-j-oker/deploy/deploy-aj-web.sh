#!/usr/bin/env bash
# Pull-only rollout manager for cfp-aj-web on ECS. Never builds on ECS.
# Subcommands:
#   deploy   - Pull image, swap container with rollback slot, verify local readiness.
#              Keeps cfp-aj-web-rollback intact until external smoke test passes.
#   finalize - Retire rollback container and prune stale cfp-a-j-oker images
#              (preserving current + 1 distinct previous image, never touching other services).
#   rollback - Restore cfp-aj-web-rollback if external smoke test fails.
set -euo pipefail

ACTION="${1:-deploy}"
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

wait_ready() {
  local max_attempts="${1:-60}"
  local check_running="${2:-true}"
  local body=""
  for i in $(seq 1 "$max_attempts"); do
    if body="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null)"; then
      echo "Ready after ${i}s: ${body}"
      return 0
    fi
    if [[ "$check_running" == "true" ]] && ! docker ps --format '{{.Names}}' | grep -qx "$CONTAINER_NAME"; then
      echo "Container $CONTAINER_NAME exited prematurely:" >&2
      docker logs "$CONTAINER_NAME" --tail 40 >&2 || true
      return 1
    fi
    sleep 1
  done
  echo "Readiness check ($HEALTH_URL) timed out after ${max_attempts}s" >&2
  docker logs "$CONTAINER_NAME" --tail 40 >&2 || true
  return 1
}

do_rollback() {
  echo "Rolling back $CONTAINER_NAME to $ROLLBACK_NAME..." >&2
  if ! docker inspect "$ROLLBACK_NAME" >/dev/null 2>&1; then
    echo "No rollback container ($ROLLBACK_NAME) found." >&2
    return 1
  fi
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  docker rename "$ROLLBACK_NAME" "$CONTAINER_NAME"
  docker start "$CONTAINER_NAME" >/dev/null
  if wait_ready 30 false; then
    echo "Rollback succeeded: previous $CONTAINER_NAME is healthy." >&2
    return 0
  fi
  echo "WARNING: Rollback container started but failed $HEALTH_URL within 30s." >&2
  return 1
}

do_deploy() {
  local image="${AJ_WEB_IMAGE:?AJ_WEB_IMAGE (registry/namespace/repo:tag@sha256:...) is required}"
  local release_tag="${AJ_WEB_RELEASE:?AJ_WEB_RELEASE is required}"

  [[ -f "$ENV_FILE" ]] || { echo "Missing env file: $ENV_FILE" >&2; exit 1; }
  [[ -d "$DATA_DIR" ]] || { echo "Missing data dir: $DATA_DIR" >&2; exit 1; }
  [[ -d "$LEDGER_DIR" ]] || { echo "Missing ledger dir: $LEDGER_DIR" >&2; exit 1; }

  echo "[1/4] Pulling prebuilt image: $image"
  docker pull "$image"

  local had_prev="false"
  if docker inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
    had_prev="true"
  fi

  echo "[2/4] Preparing rollback container slot ($ROLLBACK_NAME)"
  docker rm -f "$ROLLBACK_NAME" >/dev/null 2>&1 || true
  if [[ "$had_prev" == "true" ]]; then
    docker stop --time 20 "$CONTAINER_NAME" >/dev/null || true
    docker rename "$CONTAINER_NAME" "$ROLLBACK_NAME"
  fi

  echo "[3/4] Starting new $CONTAINER_NAME ($release_tag)"
  if ! docker run -d \
    --name "$CONTAINER_NAME" \
    --restart unless-stopped \
    --init \
    --env-file "$ENV_FILE" \
    -e "HELLO_RELEASE=${release_tag}" \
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
    "$image" >/dev/null; then
    if [[ "$had_prev" == "true" ]]; then
      do_rollback || true
    fi
    exit 1
  fi

  echo "[4/4] Verifying local readiness ($HEALTH_URL)"
  if ! wait_ready 60 true; then
    if [[ "$had_prev" == "true" ]]; then
      do_rollback || true
    fi
    exit 1
  fi

  echo "DEPLOY_STAGED_OK (rollback slot kept until external smoke passes)"
}

do_finalize() {
  echo "[finalize] Retiring rollback container and pruning stale cfp-a-j-oker images"
  local current_id=""
  local prev_id=""
  if docker inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
    current_id="$(docker inspect --format '{{.Image}}' "$CONTAINER_NAME")"
  fi
  if docker inspect "$ROLLBACK_NAME" >/dev/null 2>&1; then
    prev_id="$(docker inspect --format '{{.Image}}' "$ROLLBACK_NAME")"
    docker rm -f "$ROLLBACK_NAME" >/dev/null 2>&1 || true
  fi

  # Collect images referenced by ANY container (running or stopped) so sibling services are never touched.
  mapfile -t USED_IDS < <(docker ps -aq | xargs -r docker inspect --format '{{.Image}}' | sort -u)

  # Only prune cfp-a-j-oker images; keep current + 1 distinct previous image (even on same-image redeploy).
  local kept_prev="false"
  if [[ -n "$prev_id" && "$prev_id" != "$current_id" ]]; then
    kept_prev="true"
  fi

  while IFS= read -r img_id; do
    [[ -n "$img_id" ]] || continue
    [[ "$img_id" == "$current_id" ]] && continue
    if [[ "$kept_prev" == "true" && "$img_id" == "$prev_id" ]]; then
      continue
    fi
    local in_use="false"
    for uid in "${USED_IDS[@]}"; do
      if [[ "$img_id" == "$uid" ]]; then
        in_use="true"
        break
      fi
    done
    [[ "$in_use" == "true" ]] && continue

    # If redeploying the same image (prev_id == current_id), keep the newest other image as rollback fallback.
    if [[ "$kept_prev" == "false" ]]; then
      kept_prev="true"
      continue
    fi
    docker rmi -f "$img_id" >/dev/null 2>&1 || true
  done < <(docker images --no-trunc --format '{{.Repository}} {{.ID}}' | awk '$1 ~ /\/cfp-a-j-oker$/ {print $2}' | awk '!seen[$0]++')

  df -h /
  echo "FINALIZE_AJ_WEB_OK"
}

case "$ACTION" in
  deploy) do_deploy ;;
  finalize) do_finalize ;;
  rollback) do_rollback ;;
  *)
    echo "Usage: $0 {deploy|finalize|rollback}" >&2
    exit 2
    ;;
esac
