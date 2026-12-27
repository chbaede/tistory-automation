#!/usr/bin/env bash
# ==============================================================================
# 스마트인포 데스크 — 서버 agy CLI 일일 자동 발행(GitHub 저장) 스크립트
#
# 특징:
# - 생성된 글은 서버에 영구 보관하지 않고 임시 작업 폴더에서 생성 후
#   GitHub(chbaede/tistory-automation)로 푸시하고 임시 폴더를 즉시 삭제합니다.
# - 2단계 파이프라인: (1) 최신 대한민국 복지 정책 2~3개 발굴 -> (2) 4,000자+ SEO HTML 생성
# - 4,000자 미달 시 자동 1회 보강 재시도 후 애드센스 코드 정확 삽입 및 Base64 인코딩
# - 성공/부분성공/실패 모든 실행 기록을 data/runs.json에 남겨 대시보드에서 확인 가능
# ==============================================================================

set -euo pipefail

export TZ="${TZ:-Europe/Berlin}"
export PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:$PATH"

# 서버 비공개 환경변수 파일 로드 (DASHBOARD_PASSWORD 등)
if [[ -f "$HOME/.tistory-automation.env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.tistory-automation.env"
fi

REPO_URL="${REPO_URL:-git@github.com:chbaede/tistory-automation.git}"
BRANCH="${BRANCH:-main}"
TRIGGER_SOURCE="${TRIGGER_SOURCE:-cron}"
CLEANUP_WORKDIR="${CLEANUP_WORKDIR:-true}"
PUSH_TEST_ONLY="${PUSH_TEST_ONLY:-false}"
LOCK_DIR="/tmp/tistory-automation.lock"

# 중복 실행 방지 (macOS/Linux 공용 mkdir atomic lock)
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] 이미 실행 중인 작업이 있어 종료합니다." >&2
  exit 0
fi

WORKDIR="$(mktemp -d /tmp/tistory-automation-run-XXXXXX)"
STARTED_AT="$(date '+%Y-%m-%dT%H:%M:%S%z' | sed 's/\([0-9][0-9]\)$/:\1/')"
START_EPOCH="$(date +%s)"
RUN_ID="run-$(date '+%Y%m%d-%H%M%S')"

cleanup() {
  if [[ "$CLEANUP_WORKDIR" == "true" && -d "$WORKDIR" ]]; then
    rm -rf "$WORKDIR"
  fi
  rmdir "$LOCK_DIR" 2>/dev/null || true
}
trap cleanup EXIT

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

# 필수 명령어 확인
for cmd in agy python3 git; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    log "오류: '$cmd' 명령어를 찾을 수 없습니다. PATH=$PATH"
    exit 1
  fi
done

log "=== 스마트인포 데스크 일일 자동 생성 시작 ($RUN_ID) ==="
log "임시 작업 디렉터리: $WORKDIR (완료 후 자동 삭제: $CLEANUP_WORKDIR)"

git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$WORKDIR/repo"
cd "$WORKDIR/repo"

# 암호화된 저장소인 경우 임시 작업 폴더 내에서만 복호화
if [[ -f "data/vault.json" ]]; then
  if [[ -z "${DASHBOARD_PASSWORD:-}" ]]; then
    log "오류: data/vault.json이 존재하지만 DASHBOARD_PASSWORD 환경변수가 설정되지 않았습니다."
    exit 1
  fi
  python3 scripts/vault.py decrypt-all
fi

# 설정값 로드 (config/settings.json)
read -r CFG_COUNT CFG_MODEL CFG_EFFORT CFG_TOPIC_TO CFG_POST_TO CFG_RETRIES < <(
  python3 -c '
import json
cfg = json.load(open("config/settings.json", encoding="utf-8"))
g = cfg.get("generation", {})
print(
  g.get("posts_per_day", 3),
  g.get("agy_model", "") or "__DEFAULT__",
  g.get("agy_effort", "") or "__DEFAULT__",
  g.get("topic_timeout", "240s"),
  g.get("post_timeout", "480s"),
  g.get("max_retries_per_post", 1),
)
'
)

POSTS_PER_DAY="${POSTS_PER_DAY:-$CFG_COUNT}"
AGY_MODEL="${AGY_MODEL:-$CFG_MODEL}"
AGY_EFFORT="${AGY_EFFORT:-$CFG_EFFORT}"
TOPIC_TIMEOUT="${TOPIC_TIMEOUT:-$CFG_TOPIC_TO}"
POST_TIMEOUT="${POST_TIMEOUT:-$CFG_POST_TO}"
MAX_RETRIES="${MAX_RETRIES:-$CFG_RETRIES}"

MODEL_ARGS=()
MODEL_LABEL="agy 기본 모델"
if [[ -n "$AGY_MODEL" && "$AGY_MODEL" != "__DEFAULT__" ]]; then
  MODEL_ARGS+=(--model "$AGY_MODEL")
  MODEL_LABEL="$AGY_MODEL"
fi

EFFORT_ARGS=()
if [[ -n "$AGY_EFFORT" && "$AGY_EFFORT" != "__DEFAULT__" ]]; then
  EFFORT_ARGS+=(--effort "$AGY_EFFORT")
fi

RAW_USAGE_FILES=()

# 실패 기록 및 푸시 헬퍼
finalize_and_push() {
  local status="$1"
  local post_ids_csv="$2"
  local message="$3"
  local end_epoch duration
  end_epoch="$(date +%s)"
  duration=$((end_epoch - START_EPOCH))

  local usage_args=()
  if (( ${#RAW_USAGE_FILES[@]} > 0 )); then
    python3 scripts/post_processor.py sum-usage --output "$WORKDIR/run_usage.json" "${RAW_USAGE_FILES[@]}" || true
    if [[ -f "$WORKDIR/run_usage.json" ]]; then
      usage_args+=(--usage-json "$WORKDIR/run_usage.json")
    fi
  fi

  python3 scripts/post_processor.py record-run \
    --run-id "$RUN_ID" \
    --started-at "$STARTED_AT" \
    --duration-sec "$duration" \
    --trigger "$TRIGGER_SOURCE" \
    --status "$status" \
    --requested-count "$POSTS_PER_DAY" \
    --post-ids "$post_ids_csv" \
    --model "$MODEL_LABEL" \
    --message "$message" \
    "${usage_args[@]}"

  # 현재 agy 남은 토큰·쿼터 현황 수집 (실패해도 글 푸시는 계속 진행)
  if agy usage --json > "$WORKDIR/usage_raw.json" 2>/dev/null; then
    python3 scripts/post_processor.py record-usage --input "$WORKDIR/usage_raw.json" || true
  fi

  # 비밀번호가 설정되어 있으면 푸시 직전 모든 data/ 파일을 암호화
  if [[ -n "${DASHBOARD_PASSWORD:-}" ]]; then
    python3 scripts/vault.py encrypt-all
  fi

  git add data/
  if git diff --cached --quiet; then
    log "커밋할 변경 사항이 없습니다."
    return 0
  fi

  local today_str
  today_str="$(date '+%Y-%m-%d')"
  git commit -m "auto(${today_str}): 복지 정책 블로그 글 생성 [${status}]"
  git push origin "$BRANCH"
  log "GitHub 푸시 완료 (status=$status, 소요시간=${duration}s)"
}

# GitHub 푸시·암호화 연동만 빠르게 테스트하는 모드 (글 생성 생략)
if [[ "$PUSH_TEST_ONLY" == "true" ]]; then
  log "푸시 테스트 모드: 글 생성을 건너뛰고 암호화·사용량 수집·GitHub 푸시만 테스트합니다."
  finalize_and_push "success" "" "GitHub SSH 푸시 및 암호화 연동 테스트 성공"
  exit 0
fi

# ------------------------------------------------------------------------------
# Step 1: 최신 대한민국 복지 정책 주제 발굴
# ------------------------------------------------------------------------------
log "1단계: 최신 복지 정책 주제 ${POSTS_PER_DAY}개 발굴 중..."
TOPIC_PROMPT_FILE="$WORKDIR/topic_prompt.txt"
TOPIC_RAW_FILE="$WORKDIR/topics_raw.json"
TOPIC_CLEAN_FILE="$WORKDIR/topics.json"

python3 scripts/post_processor.py render-topic-prompt --count "$POSTS_PER_DAY" > "$TOPIC_PROMPT_FILE"

if ! agy \
  --dangerously-skip-permissions \
  --disable-slash-commands \
  --output-format json \
  --json-schema "$WORKDIR/repo/schemas/topics.schema.json" \
  --print-timeout "$TOPIC_TIMEOUT" \
  "${MODEL_ARGS[@]}" \
  "${EFFORT_ARGS[@]}" \
  -p "$(cat "$TOPIC_PROMPT_FILE")" > "$TOPIC_RAW_FILE" 2> "$WORKDIR/topic_stderr.log"; then
  ERR_MSG="주제 발굴 실패: $(tail -n 5 "$WORKDIR/topic_stderr.log" | tr '\n' ' ')"
  log "$ERR_MSG"
  finalize_and_push "failed" "" "$ERR_MSG"
  exit 1
fi
RAW_USAGE_FILES+=("$TOPIC_RAW_FILE")

if ! python3 scripts/post_processor.py extract-json --input "$TOPIC_RAW_FILE" --output "$TOPIC_CLEAN_FILE"; then
  ERR_MSG="주제 발굴 JSON 파싱 실패"
  log "$ERR_MSG"
  finalize_and_push "failed" "" "$ERR_MSG"
  exit 1
fi

# 개별 주제 파일로 분할
python3 -c '
import json, pathlib
data = json.load(open("'"$TOPIC_CLEAN_FILE"'", encoding="utf-8"))
topics = data.get("topics", [])
out_dir = pathlib.Path("'"$WORKDIR"'/topics")
out_dir.mkdir(parents=True, exist_ok=True)
for idx, t in enumerate(topics, 1):
    (out_dir / f"topic_{idx}.json").write_text(json.dumps(t, ensure_ascii=False, indent=2), encoding="utf-8")
print(len(topics))
' > "$WORKDIR/topic_count.txt"

FOUND_COUNT="$(cat "$WORKDIR/topic_count.txt")"
log "주제 ${FOUND_COUNT}개 선정 완료."

# ------------------------------------------------------------------------------
# Step 2: 선정된 주제별 4,000자+ SEO HTML 글 생성 및 후처리
# ------------------------------------------------------------------------------
GENERATED_IDS=()
FAIL_NOTES=()

for topic_file in "$WORKDIR"/topics/topic_*.json; do
  [[ -f "$topic_file" ]] || continue
  POLICY_NAME="$(python3 -c 'import json; print(json.load(open("'"$topic_file"'", encoding="utf-8")).get("policy_name", "미상"))')"
  log "2단계: 글 작성 시작 — ${POLICY_NAME}"

  POST_OK="false"
  ATTEMPT=0
  MAX_ATTEMPTS=$((MAX_RETRIES + 1))

  while (( ATTEMPT < MAX_ATTEMPTS )); do
    ATTEMPT=$((ATTEMPT + 1))
    POST_PROMPT_FILE="$WORKDIR/post_prompt_${ATTEMPT}.txt"
    POST_RAW_FILE="$WORKDIR/post_raw_${ATTEMPT}.json"
    POST_CLEAN_FILE="$WORKDIR/post_clean_${ATTEMPT}.json"

    RETRY_FLAG=()
    if (( ATTEMPT > 1 )); then
      log "  ↳ 분량 보강 재시도 (${ATTEMPT}/${MAX_ATTEMPTS})..."
      RETRY_FLAG+=(--retry-expand)
    fi

    python3 scripts/post_processor.py render-post-prompt \
      --topic-json "$topic_file" \
      "${RETRY_FLAG[@]}" > "$POST_PROMPT_FILE"

    if ! agy \
      --dangerously-skip-permissions \
      --disable-slash-commands \
      --output-format json \
      --json-schema "$WORKDIR/repo/schemas/post.schema.json" \
      --print-timeout "$POST_TIMEOUT" \
      "${MODEL_ARGS[@]}" \
      "${EFFORT_ARGS[@]}" \
      -p "$(cat "$POST_PROMPT_FILE")" > "$POST_RAW_FILE" 2> "$WORKDIR/post_stderr.log"; then
      log "  ↳ agy 호출 실패 (시도 ${ATTEMPT}): $(tail -n 3 "$WORKDIR/post_stderr.log" | tr '\n' ' ')"
      continue
    fi
    RAW_USAGE_FILES+=("$POST_RAW_FILE")

    if ! python3 scripts/post_processor.py extract-json --input "$POST_RAW_FILE" --output "$POST_CLEAN_FILE"; then
      log "  ↳ JSON 추출 실패 (시도 ${ATTEMPT})"
      continue
    fi

    # 4,000자 미만이면 재시도 기회가 남았을 때만 재작성
    if (( ATTEMPT < MAX_ATTEMPTS )); then
      if ! python3 scripts/post_processor.py process-post \
        --post-json "$POST_CLEAN_FILE" \
        --topic-json "$topic_file" \
        --model "$MODEL_LABEL" \
        --check-only >/dev/null 2>&1; then
        log "  ↳ 4,000자 미달 감지 -> 분량 보강 재시도 진행"
        continue
      fi
    fi

    RESULT_JSON="$(python3 scripts/post_processor.py process-post \
      --post-json "$POST_CLEAN_FILE" \
      --topic-json "$topic_file" \
      --model "$MODEL_LABEL")"

    POST_ID="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["post_id"])')"
    CHAR_CNT="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["char_count_total"])')"
    SEO_SCORE="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["seo_score"])')"

    GENERATED_IDS+=("$POST_ID")
    log "  ✓ 완료: $POST_ID (본문 ${CHAR_CNT}자, SEO ${SEO_SCORE}점)"
    POST_OK="true"
    break
  done

  if [[ "$POST_OK" != "true" ]]; then
    FAIL_NOTES+=("${POLICY_NAME} 생성 실패")
  fi
done

# ------------------------------------------------------------------------------
# Step 3: 실행 결과 기록 및 GitHub 푸시
# ------------------------------------------------------------------------------
IDS_CSV="$(IFS=,; echo "${GENERATED_IDS[*]:-}")"
GEN_COUNT="${#GENERATED_IDS[@]}"

if (( GEN_COUNT == 0 )); then
  finalize_and_push "failed" "" "생성된 글이 없습니다. ${FAIL_NOTES[*]:-}"
  exit 1
elif (( GEN_COUNT < POSTS_PER_DAY )); then
  finalize_and_push "partial" "$IDS_CSV" "요청 ${POSTS_PER_DAY}편 중 ${GEN_COUNT}편 생성 완료 (${FAIL_NOTES[*]:-})"
else
  finalize_and_push "success" "$IDS_CSV" "최신 대한민국 복지 정책 ${GEN_COUNT}편 정상 생성 및 GitHub 업로드 완료"
fi
