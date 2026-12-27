#!/usr/bin/env bash
# ==============================================================================
# 스마트인포 데스크 — 영어 정책 블로그(US·UK·EU) 일일 자동 생성 스크립트
#
# Ubuntu crontab -e 등록 예시 (매일 오전 07:00, 독일 시간 Europe/Berlin):
#   CRON_TZ=Europe/Berlin
#   0 7 * * * TZ=Europe/Berlin PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin TRIGGER_SOURCE=cron $HOME/tistory-automation-runner/run-daily-en.sh >> $HOME/tistory-automation-en-cron.log 2>&1 # tistory-automation-daily-en
#
# 로그 확인 명령어:
#   tail -f ~/tistory-automation-en-cron.log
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
TRIGGER_SOURCE="${TRIGGER_SOURCE:-cron}"
CLEANUP_WORKDIR="${CLEANUP_WORKDIR:-true}"
PUSH_TEST_ONLY="${PUSH_TEST_ONLY:-false}"
LOCK_DIR="/tmp/tistory-automation-en.lock"

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] 이미 실행 중인 영어 블로그 자동화 작업이 있어 종료합니다." >&2
  exit 0
fi

WORKDIR="$(mktemp -d /tmp/tistory-automation-en-XXXXXX)"
STARTED_AT="$(date '+%Y-%m-%dT%H:%M:%S%z' | sed 's/\([0-9][0-9]\)$/:\1/')"
START_EPOCH="$(date +%s)"
RUN_ID="run-en-$(date '+%Y%m%d-%H%M%S')"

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

for cmd in agy python3 git; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    log "오류: '$cmd' 명령어를 찾을 수 없습니다. PATH=$PATH"
    exit 1
  fi
done

log "=== 영어 정책 블로그(US·UK·EU) 일일 자동 생성 시작 ($RUN_ID) ==="
git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$WORKDIR/repo"
cd "$WORKDIR/repo"

if [[ -f "data/vault.json" ]]; then
  if [[ -z "${DASHBOARD_PASSWORD:-}" ]]; then
    log "오류: data/vault.json이 존재하지만 DASHBOARD_PASSWORD 환경변수가 설정되지 않았습니다."
    exit 1
  fi
  python3 scripts/vault.py decrypt-all
fi

read -r CFG_COUNT CFG_MODEL CFG_EFFORT CFG_TOPIC_TO CFG_POST_TO CFG_RETRIES < <(
  python3 -c '
import json
cfg = json.load(open("config/settings.json", encoding="utf-8"))
g = cfg.get("generation", {})
en = cfg.get("en_blog", {})
print(
  en.get("posts_per_day", 2),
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
    --blog en \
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

  if agy usage --json > "$WORKDIR/usage_raw.json" 2>/dev/null; then
    python3 scripts/post_processor.py record-usage --input "$WORKDIR/usage_raw.json" || true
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
  git commit -m "auto-en(${today_str}): 영문 정책 블로그 글 생성 [${status}]"
  git push origin "$BRANCH"
  log "GitHub 푸시 완료 (blog=en, status=$status, 소요시간=${duration}s)"
}

if [[ "$PUSH_TEST_ONLY" == "true" ]]; then
  log "푸시 테스트 모드 (EN): 암호화·사용량 수집·GitHub 푸시만 테스트합니다."
  finalize_and_push "success" "" "영어 블로그 SSH 푸시 및 암호화 연동 테스트 성공"
  exit 0
fi

# Step 1: US/UK/EU 공식 정책 주제 1~2개 발굴
log "1단계: 미국·영국·유럽 최신 공식 정책 주제 ${POSTS_PER_DAY}개 발굴 중..."
TOPIC_PROMPT_FILE="$WORKDIR/topic_prompt.txt"
TOPIC_RAW_FILE="$WORKDIR/topics_raw.json"
TOPIC_CLEAN_FILE="$WORKDIR/topics.json"

python3 scripts/post_processor.py render-topic-prompt --blog en --count "$POSTS_PER_DAY" > "$TOPIC_PROMPT_FILE"

if ! agy \
  --dangerously-skip-permissions \
  --disable-slash-commands \
  --output-format json \
  --json-schema "$WORKDIR/repo/schemas/en-topics.schema.json" \
  --print-timeout "$TOPIC_TIMEOUT" \
  "${MODEL_ARGS[@]}" \
  "${EFFORT_ARGS[@]}" \
  -p "$(cat "$TOPIC_PROMPT_FILE")" > "$TOPIC_RAW_FILE" 2> "$WORKDIR/topic_stderr.log"; then
  ERR_MSG="영문 주제 발굴 실패: $(tail -n 5 "$WORKDIR/topic_stderr.log" | tr '\n' ' ')"
  log "$ERR_MSG"
  finalize_and_push "failed" "" "$ERR_MSG"
  exit 1
fi
RAW_USAGE_FILES+=("$TOPIC_RAW_FILE")

if ! python3 scripts/post_processor.py extract-json --input "$TOPIC_RAW_FILE" --output "$TOPIC_CLEAN_FILE"; then
  ERR_MSG="영문 주제 발굴 JSON 파싱 실패"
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
log "영문 정책 주제 ${FOUND_COUNT}개 선정 완료."

# Step 2: 영문 마크다운 + 검수용 한글 요약(koSummary) 생성
GENERATED_IDS=()
FAIL_NOTES=()

for topic_file in "$WORKDIR"/topics/topic_*.json; do
  [[ -f "$topic_file" ]] || continue
  POLICY_NAME="$(python3 -c 'import json; print(json.load(open("'"$topic_file"'", encoding="utf-8")).get("policy_name", "Unknown"))')"
  log "2단계: 영문 글 작성 시작 — ${POLICY_NAME}"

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
      --blog en \
      --topic-json "$topic_file" \
      "${RETRY_FLAG[@]}" > "$POST_PROMPT_FILE"

    if ! agy \
      --dangerously-skip-permissions \
      --disable-slash-commands \
      --output-format json \
      --json-schema "$WORKDIR/repo/schemas/en-post.schema.json" \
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

    if (( ATTEMPT < MAX_ATTEMPTS )); then
      if ! python3 scripts/post_processor.py process-post \
        --blog en \
        --post-json "$POST_CLEAN_FILE" \
        --topic-json "$topic_file" \
        --model "$MODEL_LABEL" \
        --check-only >/dev/null 2>&1; then
        log "  ↳ 영문 분량 미달 감지 -> 보강 재시도 진행"
        continue
      fi
    fi

    RESULT_JSON="$(python3 scripts/post_processor.py process-post \
      --blog en \
      --post-json "$POST_CLEAN_FILE" \
      --topic-json "$topic_file" \
      --model "$MODEL_LABEL")"

    POST_ID="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["post_id"])')"
    WORD_CNT="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["word_count"])')"
    SEO_SCORE="$(python3 -c 'import json; print(json.loads("""'"$RESULT_JSON"'""")["seo_score"])')"

    GENERATED_IDS+=("$POST_ID")
    log "  ✓ 완료: $POST_ID (${WORD_CNT} words, SEO ${SEO_SCORE}점)"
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
  finalize_and_push "failed" "" "생성된 영문 글이 없습니다. ${FAIL_NOTES[*]:-}"
  exit 1
elif (( GEN_COUNT < POSTS_PER_DAY )); then
  finalize_and_push "partial" "$IDS_CSV" "영문 요청 ${POSTS_PER_DAY}편 중 ${GEN_COUNT}편 생성 완료 (${FAIL_NOTES[*]:-})"
else
  finalize_and_push "success" "$IDS_CSV" "US·UK·EU 공식 정책 영문 글 ${GEN_COUNT}편 정상 생성 및 업로드 완료"
fi
