#!/usr/bin/env bash
# ==============================================================================
# 스마트인포 데스크 — 서버 Cron 등록/확인/해제 도우미 스크립트
# 사용법:
#   ./scripts/install-cron.sh                       # 한국어 블로그 매일 06:00 등록
#   ./scripts/install-cron.sh --install-en          # 영어 정책 블로그 매일 07:00 등록
#   ./scripts/install-cron.sh --schedule "0 6 * * *"
#   ./scripts/install-cron.sh --status
#   ./scripts/install-cron.sh --uninstall
#   ./scripts/install-cron.sh --test                # 한국어 1편 테스트 실행
#   ./scripts/install-cron.sh --test-en             # 영어 1편 테스트 실행
#   ./scripts/install-cron.sh --push-test           # 글 생성 없이 GitHub 푸시만 테스트
# ==============================================================================

set -euo pipefail

SCHEDULE="0 6 * * *"
ACTION="install"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUNNER_PATH="$SCRIPT_DIR/run-daily.sh"
RUNNER_EN_PATH="$SCRIPT_DIR/run-daily-en.sh"
LOG_FILE="${LOG_FILE:-$HOME/tistory-automation-cron.log}"
LOG_EN_FILE="${LOG_EN_FILE:-$HOME/tistory-automation-en-cron.log}"
CRON_TAG="# tistory-automation-daily"
CRON_EN_TAG="# tistory-automation-daily-en"
SCHEDULE_EN="0 7 * * *"

while [[ $# -gt 0 ]]; do
  case "$1" in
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
    --test-en)
      ACTION="test-en"
      shift
      ;;
    --install-en)
      ACTION="install-en"
      shift
      ;;
    --push-test)
      ACTION="push-test"
      shift
      ;;
    -h|--help)
      sed -n '2,10p' "$0"
      exit 0
      ;;
    *)
      echo "알 수 없는 옵션: $1" >&2
      exit 1
      ;;
  esac
done

case "$ACTION" in
  status)
    echo "=== 현재 등록된 자동화 Cron ==="
    crontab -l 2>/dev/null | grep -E "$CRON_TAG|$CRON_EN_TAG" || echo "(등록된 작업이 없습니다)"
    echo ""
    echo "=== 최근 로그 (한국어 마지막 15줄) ==="
    if [[ -f "$LOG_FILE" ]]; then
      tail -n 15 "$LOG_FILE"
    else
      echo "(로그 파일 없음: $LOG_FILE)"
    fi
    echo ""
    echo "=== 최근 로그 (영어 마지막 15줄) ==="
    if [[ -f "$LOG_EN_FILE" ]]; then
      tail -n 15 "$LOG_EN_FILE"
    else
      echo "(로그 파일 없음: $LOG_EN_FILE)"
    fi
    ;;

  uninstall)
    EXISTING="$(crontab -l 2>/dev/null || true)"
    printf '%s\n' "$EXISTING" | grep -v -E "$CRON_TAG|$CRON_EN_TAG" | crontab -
    echo "✓ tistory-automation cron 작업(한국어/영어)이 해제되었습니다."
    ;;

  test)
    echo "=== 즉시 테스트 실행 (한국어 1편 생성 후 GitHub 푸시) ==="
    chmod +x "$RUNNER_PATH"
    POSTS_PER_DAY=1 TRIGGER_SOURCE=manual "$RUNNER_PATH"
    ;;

  test-en)
    echo "=== 즉시 테스트 실행 (영어 정책 1편 생성 후 GitHub 푸시) ==="
    chmod +x "$RUNNER_EN_PATH"
    POSTS_PER_DAY=1 TRIGGER_SOURCE=manual "$RUNNER_EN_PATH"
    ;;

  install-en)
    chmod +x "$RUNNER_EN_PATH"
    AGY_BIN="$(command -v agy || true)"
    if [[ -z "$AGY_BIN" ]]; then
      echo "오류: 'agy' CLI가 설치되어 있지 않거나 PATH에 없습니다." >&2
      exit 1
    fi
    BIN_DIR="$(dirname "$AGY_BIN")"
    ENV_FILE="${ENV_FILE:-$HOME/.tistory-automation.env}"
    umask 077
    touch "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    grep -q '^export REPO_URL=' "$ENV_FILE" || echo 'export REPO_URL="git@github.com:chbaede/tistory-automation.git"' >> "$ENV_FILE"

    SCHED_USE="${SCHEDULE_EN}"
    if [[ "$SCHEDULE" != "0 6 * * *" ]]; then
      SCHED_USE="$SCHEDULE"
    fi
    CRON_LINE="${SCHED_USE} TZ=Europe/Berlin PATH=${BIN_DIR}:/usr/local/bin:/usr/bin:/bin TRIGGER_SOURCE=cron ${RUNNER_EN_PATH} >> ${LOG_EN_FILE} 2>&1 ${CRON_EN_TAG}"
    EXISTING="$(crontab -l 2>/dev/null | grep -v "$CRON_EN_TAG" | grep -v "^CRON_TZ=" || true)"
    {
      printf 'CRON_TZ=Europe/Berlin\n'
      [[ -n "$EXISTING" ]] && printf '%s\n' "$EXISTING"
      printf '%s\n' "$CRON_LINE"
    } | crontab -
    echo "✓ 영어 정책 블로그 Cron 등록 완료!"
    echo "  - 스케줄: ${SCHED_USE} (Europe/Berlin · 매일 오전 7시)"
    echo "  - 실행 파일: ${RUNNER_EN_PATH}"
    echo "  - 로그 경로: ${LOG_EN_FILE}"
    ;;

  push-test)
    echo "=== GitHub 푸시 및 암호화 연동만 빠르게 테스트 ==="
    chmod +x "$RUNNER_PATH"
    PUSH_TEST_ONLY=true TRIGGER_SOURCE=manual "$RUNNER_PATH"
    ;;

  install)
    chmod +x "$RUNNER_PATH"
    AGY_BIN="$(command -v agy || true)"
    if [[ -z "$AGY_BIN" ]]; then
      echo "오류: 'agy' CLI가 설치되어 있지 않거나 PATH에 없습니다." >&2
      exit 1
    fi

    BIN_DIR="$(dirname "$AGY_BIN")"
    ENV_FILE="${ENV_FILE:-$HOME/.tistory-automation.env}"
    umask 077
    touch "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    grep -q '^export REPO_URL=' "$ENV_FILE" || echo 'export REPO_URL="git@github.com:chbaede/tistory-automation.git"' >> "$ENV_FILE"

    CRON_LINE="${SCHEDULE} TZ=Europe/Berlin PATH=${BIN_DIR}:/usr/local/bin:/usr/bin:/bin TRIGGER_SOURCE=cron ${RUNNER_PATH} >> ${LOG_FILE} 2>&1 ${CRON_TAG}"

    EXISTING="$(crontab -l 2>/dev/null | grep -v "$CRON_TAG" | grep -v "^CRON_TZ=" || true)"
    {
      printf 'CRON_TZ=Europe/Berlin\n'
      [[ -n "$EXISTING" ]] && printf '%s\n' "$EXISTING"
      printf '%s\n' "$CRON_LINE"
    } | crontab -

    echo "✓ Cron 등록이 완료되었습니다!"
    echo "  - 스케줄: ${SCHEDULE} (Europe/Berlin · CEST/CET 자동 반영)"
    echo "  - 실행 파일: ${RUNNER_PATH}"
    echo "  - 로그 경로: ${LOG_FILE}"
    echo ""
    echo "다음 명령으로 즉시 1편 테스트 실행을 권장합니다:"
    echo "  POSTS_PER_DAY=1 TRIGGER_SOURCE=manual ${RUNNER_PATH}"
    ;;
esac
