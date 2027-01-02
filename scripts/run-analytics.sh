#!/usr/bin/env bash
# ==============================================================================
# Google AdSense · GA4 · Search Console 통계 자동 수집 & 암호화 푸시 스크립트
# - 설정된 소스만 조회하여 data/analytics.json을 갱신하고 AES-256 암호화 후 푸시합니다.
# - 블로그 생성 기록(runs.json)은 건드리지 않습니다.
# ==============================================================================

set -euo pipefail

export TZ="${TZ:-Europe/Berlin}"
export PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:$PATH"

if [[ -f "$HOME/.tistory-automation.env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.tistory-automation.env"
fi

REPO_URL="${REPO_URL:-git@github.com:chbaede/tistory-automation.git}"
BRANCH="${BRANCH:-main}"
LOCK_DIR="/tmp/tistory-automation-analytics.lock"

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [analytics] 이미 실행 중인 통계 수집 작업이 있어 종료합니다." >&2
  exit 0
fi

WORKDIR="$(mktemp -d /tmp/tistory-analytics-run-XXXXXX)"
cleanup() {
  rm -rf "$WORKDIR" 2>/dev/null || true
  rmdir "$LOCK_DIR" 2>/dev/null || true
}
trap cleanup EXIT

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [analytics] $*"
}

log "=== 수익·트래픽 통계 수집 시작 ==="
git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$WORKDIR/repo"
cd "$WORKDIR/repo"

if [[ -f "data/vault.json" ]]; then
  if [[ -z "${DASHBOARD_PASSWORD:-}" ]]; then
    log "오류: DASHBOARD_PASSWORD 환경변수가 설정되지 않았습니다."
    exit 1
  fi
  python3 scripts/vault.py decrypt-active
fi

python3 scripts/fetch_analytics.py fetch

if [[ -n "${DASHBOARD_PASSWORD:-}" ]]; then
  python3 scripts/vault.py encrypt-all
fi

git add data/analytics.json data/vault.json
if git diff --cached --quiet; then
  log "변경된 통계 데이터가 없습니다."
  exit 0
fi

git commit -m "chore(analytics): 수익·트래픽 통계 자동 갱신 ($(date '+%Y-%m-%d %H:%M'))"
git push origin "$BRANCH"
log "통계 수집 및 GitHub 푸시 완료"
