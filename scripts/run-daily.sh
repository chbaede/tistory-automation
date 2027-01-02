#!/usr/bin/env bash
# ==============================================================================
# 멀티 티스토리 블로그 통합 자동 생성 스크립트 (config/settings.json 기반)
#
# 사용법:
#   ./scripts/run-daily.sh --blog smartinfo-desk
#   ./scripts/run-daily.sh --blog global-policy
#   BLOG_ID=global-policy POSTS_PER_DAY=1 ./scripts/run-daily.sh
#
# 새 블로그를 추가할 때 이 스크립트는 수정할 필요 없이 config/settings.json의
# "blogs" 배열에만 항목을 추가하면 바로 동작합니다.
# ==============================================================================

set -euo pipefail

export TZ="${TZ:-Europe/Berlin}"
export PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:$PATH"
# Headless Linux cron 환경에서 agy가 데스크톱 keyring 대신 파일 기반 OAuth 토큰을 읽도록 보장
export SSH_CONNECTION="${SSH_CONNECTION:-127.0.0.1 0 127.0.0.1 22}"

if [[ -f "$HOME/.tistory-automation.env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.tistory-automation.env"
fi

BLOG_ID="${BLOG_ID:-smartinfo-desk}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --blog)
      BLOG_ID="$2"
      shift 2
      ;;
    *)
      echo "알 수 없는 옵션: $1" >&2
      exit 1
      ;;
  esac
done

REPO_URL="${REPO_URL:-git@github.com:chbaede/tistory-automation.git}"
BRANCH="${BRANCH:-main}"
TRIGGER_SOURCE="${TRIGGER_SOURCE:-cron}"
CLEANUP_WORKDIR="${CLEANUP_WORKDIR:-true}"
PUSH_TEST_ONLY="${PUSH_TEST_ONLY:-false}"
LOCK_DIR="/tmp/tistory-automation-${BLOG_ID}.lock"

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] 이미 실행 중인 작업(${BLOG_ID})이 있어 종료합니다." >&2
  exit 0
fi

WORKDIR="$(mktemp -d /tmp/tistory-automation-run-XXXXXX)"
STARTED_AT="$(date '+%Y-%m-%dT%H:%M:%S%z' | sed 's/\([0-9][0-9]\)$/:\1/')"
START_EPOCH="$(date +%s)"
RUN_ID="run-${BLOG_ID}-$(date '+%Y%m%d-%H%M%S')"

cleanup() {
  if [[ "$CLEANUP_WORKDIR" == "true" && -d "$WORKDIR" ]]; then
    rm -rf "$WORKDIR"
  fi
  rmdir "$LOCK_DIR" 2>/dev/null || true
}
trap cleanup EXIT

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] [${BLOG_ID}] $*"
}

for cmd in agy python3 git; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    log "오류: '$cmd' 명령어를 찾을 수 없습니다. PATH=$PATH"
    exit 1
  fi
done

log "=== 일일 자동 생성 시작 ($RUN_ID) ==="
git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$WORKDIR/repo"
cd "$WORKDIR/repo"

if [[ -f "data/vault.json" ]]; then
  if [[ -z "${DASHBOARD_PASSWORD:-}" ]]; then
    log "오류: data/vault.json이 존재하지만 DASHBOARD_PASSWORD 환경변수가 설정되지 않았습니다."
    exit 1
  fi
  python3 scripts/vault.py decrypt-active
fi

# config/settings.json에서 해당 블로그 설정 및 단계별 모델 동적 로드
read -r RESOLVED_ID BLOG_TITLE CFG_COUNT CFG_TOPIC_MODEL CFG_POST_MODEL CFG_EFFORT CFG_TOPIC_TO CFG_POST_TO CFG_RETRIES TOPIC_SCHEMA POST_SCHEMA < <(
  python3 -c '
import json, sys
cfg = json.load(open("config/settings.json", encoding="utf-8"))
g = cfg.get("generation", {})
alias = {"ko": "smartinfo-desk", "en": "global-policy"}
target = alias.get(sys.argv[1], sys.argv[1])
blogs = cfg.get("blogs", [])
b = next((x for x in blogs if x.get("id") == target), blogs[0])
fallback_model = g.get("agy_model", "") or "__DEFAULT__"
topic_model = g.get("topic_model", "") or fallback_model
post_model = g.get("post_model", "") or fallback_model
print(
  b["id"],
  b.get("title", b["id"]).replace(" ", "_"),
  b.get("posts_per_day", 3),
  topic_model,
  post_model,
  g.get("agy_effort", "") or "__DEFAULT__",
  g.get("topic_timeout", "240s"),
  g.get("post_timeout", "480s"),
  g.get("max_retries_per_post", 1),
  b["topic_schema"],
  b["post_schema"],
)
' "$BLOG_ID"
)

BLOG_ID="$RESOLVED_ID"
POSTS_PER_DAY="${POSTS_PER_DAY:-$CFG_COUNT}"
TOPIC_MODEL="${TOPIC_MODEL:-$CFG_TOPIC_MODEL}"
POST_MODEL="${POST_MODEL:-$CFG_POST_MODEL}"
AGY_EFFORT="${AGY_EFFORT:-$CFG_EFFORT}"
TOPIC_TIMEOUT="${TOPIC_TIMEOUT:-$CFG_TOPIC_TO}"
POST_TIMEOUT="${POST_TIMEOUT:-$CFG_POST_TO}"
MAX_RETRIES="${MAX_RETRIES:-$CFG_RETRIES}"

TOPIC_MODEL_ARGS=()
TOPIC_MODEL_LABEL="agy 기본 모델"
if [[ -n "$TOPIC_MODEL" && "$TOPIC_MODEL" != "__DEFAULT__" ]]; then
  TOPIC_MODEL_ARGS+=(--model "$TOPIC_MODEL")
  TOPIC_MODEL_LABEL="$TOPIC_MODEL"
fi

POST_MODEL_ARGS=()
POST_MODEL_LABEL="agy 기본 모델"
if [[ -n "$POST_MODEL" && "$POST_MODEL" != "__DEFAULT__" ]]; then
  POST_MODEL_ARGS+=(--model "$POST_MODEL")
  POST_MODEL_LABEL="$POST_MODEL"
fi

MODEL_LABEL="발굴:${TOPIC_MODEL_LABEL} / 작성:${POST_MODEL_LABEL}"
log "모델 설정 — 주제 발굴: ${TOPIC_MODEL_LABEL} | 글 작성: ${POST_MODEL_LABEL}"

EFFORT_ARGS=()
if [[ -n "$AGY_EFFORT" && "$AGY_EFFORT" != "__DEFAULT__" ]]; then
  EFFORT_ARGS+=(--effort "$AGY_EFFORT")
fi

TOPIC_USAGE_FILES=()
POST_USAGE_FILES=()

finalize_and_push() {
  local status="$1"
  local post_ids_csv="$2"
  local message="$3"
  local end_epoch duration
  end_epoch="$(date +%s)"
  duration=$((end_epoch - START_EPOCH))

  local usage_args=()
  local all_usage_files=("${TOPIC_USAGE_FILES[@]}" "${POST_USAGE_FILES[@]}")
  if (( ${#all_usage_files[@]} > 0 )); then
    python3 scripts/post_processor.py sum-usage --output "$WORKDIR/run_usage.json" "${all_usage_files[@]}" || true
    if [[ -f "$WORKDIR/run_usage.json" ]]; then
      usage_args+=(--usage-json "$WORKDIR/run_usage.json")
    fi
  fi
  if (( ${#TOPIC_USAGE_FILES[@]} > 0 )); then
    python3 scripts/post_processor.py sum-usage --output "$WORKDIR/topic_usage.json" "${TOPIC_USAGE_FILES[@]}" || true
    if [[ -f "$WORKDIR/topic_usage.json" ]]; then
      usage_args+=(--topic-usage-json "$WORKDIR/topic_usage.json")
    fi
  fi
  if (( ${#POST_USAGE_FILES[@]} > 0 )); then
    python3 scripts/post_processor.py sum-usage --output "$WORKDIR/post_usage.json" "${POST_USAGE_FILES[@]}" || true
    if [[ -f "$WORKDIR/post_usage.json" ]]; then
      usage_args+=(--post-usage-json "$WORKDIR/post_usage.json")
    fi
  fi

  python3 scripts/post_processor.py record-run \
    --blog "$BLOG_ID" \
    --run-id "$RUN_ID" \
    --started-at "$STARTED_AT" \
    --duration-sec "$duration" \
    --trigger "$TRIGGER_SOURCE" \
    --status "$status" \
    --requested-count "$POSTS_PER_DAY" \
    --post-ids "$post_ids_csv" \
    --model "$MODEL_LABEL" \
    --topic-model "$TOPIC_MODEL_LABEL" \
    --post-model "$POST_MODEL_LABEL" \
    --message "$message" \
    "${usage_args[@]}"

  if agy usage --json > "$WORKDIR/usage_raw.json" 2>/dev/null; then
    python3 scripts/post_processor.py record-usage --input "$WORKDIR/usage_raw.json" || true
  fi

  if [[ -n "${GOOGLE_REFRESH_TOKEN:-}" && -f "scripts/fetch_analytics.py" ]]; then
    log "수익·트래픽·SEO 통계(AdSense·GA4·GSC) 동시 갱신 중..."
    python3 scripts/fetch_analytics.py fetch || log "경고: 통계 갱신 일부 실패 (글 커밋은 계속 진행)"
  fi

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
  git commit -m "auto(${BLOG_ID}/${today_str}): 블로그 글 생성 [${status}]"
  git push origin "$BRANCH"
  log "GitHub 푸시 완료 (status=$status, 소요시간=${duration}s)"
}

if [[ "$PUSH_TEST_ONLY" == "true" ]]; then
  log "푸시 테스트 모드: 실행 기록(runs.json)은 건드리지 않고 쿼터·통계 수집·암호화·GitHub 푸시만 테스트합니다."
  if agy usage --json > "$WORKDIR/usage_raw.json" 2>/dev/null; then
    python3 scripts/post_processor.py record-usage --input "$WORKDIR/usage_raw.json" || true
  fi
  if [[ -n "${GOOGLE_REFRESH_TOKEN:-}" && -f "scripts/fetch_analytics.py" ]]; then
    python3 scripts/fetch_analytics.py fetch || true
  fi
  if [[ -n "${DASHBOARD_PASSWORD:-}" ]]; then
    python3 scripts/vault.py encrypt-all
  fi
  git add data/
  if ! git diff --cached --quiet; then
    git commit -m "chore(${BLOG_ID}): GitHub SSH 푸시 및 쿼터 연동 테스트"
    git push origin "$BRANCH"
  fi
  log "푸시 테스트 완료"
  exit 0
fi

# 신규 발행된 티스토리 URL 자동 동기화 (내부 링크용 · 실패해도 생성 흐름 유지)
python3 scripts/post_processor.py sync-sitemaps >/dev/null 2>&1 || true

# Step 1: 주제 발굴
log "1단계: 최신 정책 주제 ${POSTS_PER_DAY}개 발굴 중..."
TOPIC_PROMPT_FILE="$WORKDIR/topic_prompt.txt"
TOPIC_RAW_FILE="$WORKDIR/topics_raw.json"
TOPIC_CLEAN_FILE="$WORKDIR/topics.json"

python3 scripts/post_processor.py render-topic-prompt --blog "$BLOG_ID" --count "$POSTS_PER_DAY" > "$TOPIC_PROMPT_FILE"

if ! agy \
  --dangerously-skip-permissions \
  --disable-slash-commands \
  --output-format json \
  --json-schema "$WORKDIR/repo/${TOPIC_SCHEMA}" \
  --print-timeout "$TOPIC_TIMEOUT" \
  "${TOPIC_MODEL_ARGS[@]}" \
  "${EFFORT_ARGS[@]}" \
  -p "$(cat "$TOPIC_PROMPT_FILE")" > "$TOPIC_RAW_FILE" 2> "$WORKDIR/topic_stderr.log"; then
  ERR_MSG="주제 발굴 실패: $(tail -n 5 "$WORKDIR/topic_stderr.log" | tr '\n' ' ')"
  log "$ERR_MSG"
  finalize_and_push "failed" "" "$ERR_MSG"
  exit 1
fi
TOPIC_USAGE_FILES+=("$TOPIC_RAW_FILE")

if ! python3 scripts/post_processor.py extract-json --input "$TOPIC_RAW_FILE" --output "$TOPIC_CLEAN_FILE"; then
  ERR_MSG="주제 발굴 JSON 파싱 실패"
  log "$ERR_MSG"
  finalize_and_push "failed" "" "$ERR_MSG"
  exit 1
fi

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

# Step 2: 글 작성 및 후처리
GENERATED_IDS=()
FAIL_NOTES=()
TOPIC_IDX=0

for topic_file in "$WORKDIR"/topics/topic_*.json; do
  [[ -f "$topic_file" ]] || continue
  TOPIC_IDX=$((TOPIC_IDX + 1))
  POLICY_NAME="$(python3 -c 'import json; print(json.load(open("'"$topic_file"'", encoding="utf-8")).get("policy_name", "Unknown"))')"
  log "2단계: 글 작성 시작 — ${POLICY_NAME}"

  POST_OK="false"
  ATTEMPT=0
  MAX_ATTEMPTS=$((MAX_RETRIES + 1))

  while (( ATTEMPT < MAX_ATTEMPTS )); do
    ATTEMPT=$((ATTEMPT + 1))
    POST_PROMPT_FILE="$WORKDIR/post_prompt_${TOPIC_IDX}_${ATTEMPT}.txt"
    POST_RAW_FILE="$WORKDIR/post_raw_${TOPIC_IDX}_${ATTEMPT}.json"
    POST_CLEAN_FILE="$WORKDIR/post_clean_${TOPIC_IDX}_${ATTEMPT}.json"

    RETRY_FLAG=()
    if (( ATTEMPT > 1 )); then
      log "  ↳ 분량 보강 재시도 (${ATTEMPT}/${MAX_ATTEMPTS})..."
      RETRY_FLAG+=(--retry-expand)
    fi

    python3 scripts/post_processor.py render-post-prompt \
      --blog "$BLOG_ID" \
      --topic-json "$topic_file" \
      "${RETRY_FLAG[@]}" > "$POST_PROMPT_FILE"

    if ! agy \
      --dangerously-skip-permissions \
      --disable-slash-commands \
      --output-format json \
      --json-schema "$WORKDIR/repo/${POST_SCHEMA}" \
      --print-timeout "$POST_TIMEOUT" \
      "${POST_MODEL_ARGS[@]}" \
      "${EFFORT_ARGS[@]}" \
      -p "$(cat "$POST_PROMPT_FILE")" > "$POST_RAW_FILE" 2> "$WORKDIR/post_stderr.log"; then
      log "  ↳ agy 호출 실패 (시도 ${ATTEMPT}): $(tail -n 3 "$WORKDIR/post_stderr.log" | tr '\n' ' ')"
      continue
    fi
    POST_USAGE_FILES+=("$POST_RAW_FILE")

    if ! python3 scripts/post_processor.py extract-json --input "$POST_RAW_FILE" --output "$POST_CLEAN_FILE"; then
      log "  ↳ JSON 추출 실패 (시도 ${ATTEMPT})"
      continue
    fi

    if (( ATTEMPT < MAX_ATTEMPTS )); then
      if ! python3 scripts/post_processor.py process-post \
        --blog "$BLOG_ID" \
        --post-json "$POST_CLEAN_FILE" \
        --topic-json "$topic_file" \
        --model "$POST_MODEL_LABEL" \
        --check-only >/dev/null 2>&1; then
        log "  ↳ 분량 미달 감지 -> 보강 재시도 진행"
        continue
      fi
    fi

    RESULT_JSON="$(python3 scripts/post_processor.py process-post \
      --blog "$BLOG_ID" \
      --post-json "$POST_CLEAN_FILE" \
      --topic-json "$topic_file" \
      --model "$POST_MODEL_LABEL")"

    POST_ID="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["post_id"])')"
    CHAR_CNT="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["char_count_total"])')"
    SEO_SCORE="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["seo_score"])')"

    GENERATED_IDS+=("$POST_ID")
    log "  ✓ 완료: $POST_ID (${CHAR_CNT}자, SEO ${SEO_SCORE}점)"
    POST_OK="true"
    break
  done

  if [[ "$POST_OK" != "true" ]]; then
    FAIL_NOTES+=("${POLICY_NAME} 생성 실패")
  fi
done

IDS_CSV="$(IFS=,; echo "${GENERATED_IDS[*]:-}")"
GEN_COUNT="${#GENERATED_IDS[@]}"

if (( GEN_COUNT == 0 )); then
  finalize_and_push "failed" "" "생성된 글이 없습니다. ${FAIL_NOTES[*]:-}"
  exit 1
elif (( GEN_COUNT < POSTS_PER_DAY )); then
  finalize_and_push "partial" "$IDS_CSV" "요청 ${POSTS_PER_DAY}편 중 ${GEN_COUNT}편 생성 완료 (${FAIL_NOTES[*]:-})"
else
  finalize_and_push "success" "$IDS_CSV" "${BLOG_TITLE} ${GEN_COUNT}편 정상 생성 및 업로드 완료"
fi
