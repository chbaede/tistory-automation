#!/usr/bin/env bash
# ==============================================================================
# 멀티 티스토리 블로그 통합 Cron 등록/확인/해제/테스트 스크립트
#
# 사용법:
#   ./scripts/install-cron.sh --blog smartinfo-desk --schedule "0 6 * * *"
#   ./scripts/install-cron.sh --blog mbition        --schedule "30 6 * * *"
#   ./scripts/install-cron.sh --blog global-policy  --schedule "0 7 * * *"
#   ./scripts/install-cron.sh --analytics           --schedule "15 */6 * * *"
#   ./scripts/install-cron.sh --status
#   ./scripts/install-cron.sh --test --blog global-policy
#   ./scripts/install-cron.sh --test --analytics
#   ./scripts/install-cron.sh --push-test --blog smartinfo-desk
#   ./scripts/install-cron.sh --uninstall
# ==============================================================================

set -euo pipefail

BLOG_ID="smartinfo-desk"
ANALYTICS_MODE="false"
SCHEDULE=""
ACTION="install"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER_PATH="$SCRIPT_DIR/run-daily.sh"
ANALYTICS_RUNNER_PATH="$SCRIPT_DIR/run-analytics.sh"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --blog)
      BLOG_ID="$2"
      shift 2
      ;;
    --analytics)
      ANALYTICS_MODE="true"
      shift
      ;;
    --schedule)
      SCHEDULE="$2"
      shift 2
      ;;
    --status)
      ACTION="status"
      shift
      ;;
    --uninstall)
      ACTION="uninstall"
      shift
      ;;
    --test)
      ACTION="test"
      shift
      ;;
    --push-test)
      ACTION="push-test"
      shift
      ;;
    -h|--help)
      sed -n '2,12p' "$0"
      exit 0
      ;;
    *)
      echo "알 수 없는 옵션: $1" >&2
      exit 1
      ;;
  esac
done

# 블로그별 기본 스케줄
if [[ -z "$SCHEDULE" ]]; then
  if [[ "$ANALYTICS_MODE" == "true" ]]; then
    SCHEDULE="15 */6 * * *"
  elif [[ "$BLOG_ID" == "global-policy" ]]; then
    SCHEDULE="0 7 * * *"
  elif [[ "$BLOG_ID" == "mbition" ]]; then
    SCHEDULE="30 6 * * *"
  else
    SCHEDULE="0 6 * * *"
  fi
fi

if [[ "$ANALYTICS_MODE" == "true" ]]; then
  LOG_FILE="${LOG_FILE:-$HOME/tistory-automation-analytics.log}"
  CRON_TAG="# tistory-automation-analytics"
else
  LOG_FILE="${LOG_FILE:-$HOME/tistory-automation-${BLOG_ID}.log}"
  CRON_TAG="# tistory-automation-${BLOG_ID}"
fi

case "$ACTION" in
  status)
    echo "=== 현재 등록된 자동화 Cron ==="
    crontab -l 2>/dev/null | grep "# tistory-automation-" || echo "(등록된 작업이 없습니다)"
    echo ""
    for lf in "$HOME"/tistory-automation-*.log; do
      [[ -f "$lf" ]] || continue
      echo "=== 최근 로그: $lf (마지막 10줄) ==="
      tail -n 10 "$lf"
      echo ""
    done
    ;;

  uninstall)
    EXISTING="$(crontab -l 2>/dev/null || true)"
    printf '%s\n' "$EXISTING" | grep -v "# tistory-automation-" | crontab -
    echo "✓ 모든 tistory-automation cron 작업이 해제되었습니다."
    ;;

  test)
    if [[ "$ANALYTICS_MODE" == "true" ]]; then
      echo "=== 즉시 통계 수집 실행 (AdSense · GA4 · GSC -> GitHub 푸시) ==="
      chmod +x "$ANALYTICS_RUNNER_PATH"
      "$ANALYTICS_RUNNER_PATH"
    else
      echo "=== 즉시 테스트 실행 (${BLOG_ID} 1편 생성 후 GitHub 푸시) ==="
      chmod +x "$RUNNER_PATH"
      BLOG_ID="$BLOG_ID" POSTS_PER_DAY=1 TRIGGER_SOURCE=manual "$RUNNER_PATH"
    fi
    ;;

  push-test)
    echo "=== GitHub 푸시 및 암호화 연동 테스트 (${BLOG_ID}) ==="
    chmod +x "$RUNNER_PATH"
    BLOG_ID="$BLOG_ID" PUSH_TEST_ONLY=true TRIGGER_SOURCE=manual "$RUNNER_PATH"
    ;;

  install)
    ENV_FILE="${ENV_FILE:-$HOME/.tistory-automation.env}"
    umask 077
    touch "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    grep -q '^export REPO_URL=' "$ENV_FILE" || echo 'export REPO_URL="git@github.com:chbaede/tistory-automation.git"' >> "$ENV_FILE"

    if [[ "$ANALYTICS_MODE" == "true" ]]; then
      chmod +x "$ANALYTICS_RUNNER_PATH"
      CRON_LINE="${SCHEDULE} TZ=Europe/Berlin PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin ${ANALYTICS_RUNNER_PATH} >> ${LOG_FILE} 2>&1 ${CRON_TAG}"
      TARGET_LABEL="analytics (AdSense·GA4·GSC)"
      EXEC_LABEL="${ANALYTICS_RUNNER_PATH}"
    else
      chmod +x "$RUNNER_PATH"
      AGY_BIN="$(command -v agy || true)"
      if [[ -z "$AGY_BIN" ]]; then
        echo "오류: 'agy' CLI가 설치되어 있지 않거나 PATH에 없습니다." >&2
        exit 1
      fi
      BIN_DIR="$(dirname "$AGY_BIN")"
      CRON_LINE="${SCHEDULE} TZ=Europe/Berlin PATH=${BIN_DIR}:/usr/local/bin:/usr/bin:/bin TRIGGER_SOURCE=cron ${RUNNER_PATH} --blog ${BLOG_ID} >> ${LOG_FILE} 2>&1 ${CRON_TAG}"
      TARGET_LABEL="${BLOG_ID}"
      EXEC_LABEL="${RUNNER_PATH} --blog ${BLOG_ID}"
    fi

    EXISTING="$(crontab -l 2>/dev/null | grep -v "$CRON_TAG" | grep -v "^CRON_TZ=" || true)"
    {
      printf 'CRON_TZ=Europe/Berlin\n'
      [[ -n "$EXISTING" ]] && printf '%s\n' "$EXISTING"
      printf '%s\n' "$CRON_LINE"
    } | crontab -

    echo "✓ Cron 등록 완료 (${TARGET_LABEL})"
    echo "  - 스케줄: ${SCHEDULE} (Europe/Berlin · CEST/CET 자동 반영)"
    echo "  - 실행 파일: ${EXEC_LABEL}"
    echo "  - 로그 경로: ${LOG_FILE}"
    ;;
esac
