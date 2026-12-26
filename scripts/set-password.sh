#!/usr/bin/env bash
# ==============================================================================
# 스마트인포 데스크 — 대시보드 암호 잠금 설정 스크립트
# - 비밀번호 원문은 GitHub에 저장하지 않고 ~/.tistory-automation.env (chmod 600)에만 보관
# - data/ 내 모든 글·목록·실행기록을 AES-256-CBC + HMAC-SHA256으로 암호화
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="${ENV_FILE:-$HOME/.tistory-automation.env}"

echo "=== 스마트인포 데스크 대시보드 암호 설정 ==="
echo "※ 12자 이상의 안전한 비밀번호를 권장합니다. 입력 내용은 화면에 표시되지 않습니다."
echo ""

read -r -s -p "새 대시보드 비밀번호: " PW1
echo ""
read -r -s -p "비밀번호 다시 입력: " PW2
echo ""

if [[ -z "$PW1" ]]; then
  echo "오류: 비밀번호가 비어 있습니다." >&2
  exit 1
fi

if [[ "$PW1" != "$PW2" ]]; then
  echo "오류: 두 비밀번호가 일치하지 않습니다." >&2
  exit 1
fi

if (( ${#PW1} < 8 )); then
  echo "오류: 비밀번호는 최소 8자 이상이어야 합니다." >&2
  exit 1
fi

# 서버/로컬 환경변수 파일에 안전하게 저장 (본인만 읽기 가능)
umask 077
printf 'export DASHBOARD_PASSWORD=%q\n' "$PW1" > "$ENV_FILE"
chmod 600 "$ENV_FILE"
echo "✓ 환경변수 파일 저장 완료: $ENV_FILE (권한 600)"

# 현재 저장소의 data/ 파일 암호화
DASHBOARD_PASSWORD="$PW1" python3 "$ROOT_DIR/scripts/vault.py" encrypt-all
DASHBOARD_PASSWORD="$PW1" python3 "$ROOT_DIR/scripts/vault.py" verify

echo ""
echo "다음 명령으로 암호화된 데이터를 GitHub에 반영하세요:"
echo "  cd $ROOT_DIR && git add data/ && git commit -m 'chore: 대시보드 데이터 암호화 적용' && git push"
