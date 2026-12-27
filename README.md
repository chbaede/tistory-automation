# 스마트인포 데스크 — 대한민국 복지 정책 티스토리 자동화

매일 최신 대한민국 복지 정책 2~3편을 `agy` CLI로 자동 작성해 GitHub에 저장하고, 전용 한글 대시보드에서 원클릭으로 티스토리에 복사·발행하는 자동화 프로젝트입니다.

- **전용 대시보드 (Desktop / Mobile)**: https://tauto.yocto.co.kr
- **대상 티스토리 블로그**: https://smartinfo-desk.tistory.com/
- **저장소**: https://github.com/chbaede/tistory-automation

## 핵심 구조

- `index.html`, `assets/` — 한글 전용 정적 대시보드 (GitHub Pages `main` 루트 배포)
- `robots.txt`, `CNAME`, `.nojekyll` — 검색엔진 전면 차단 및 커스텀 도메인 연결
- `config/settings.json` — 생성 편수, 4,000자 기준, 애드센스 슬롯, Cron 스케줄 통합 설정
- `prompts/` — 최신 복지 정책 발굴 프롬프트 & 4,000자+ SEO/애드센스 글 작성 프롬프트
- `schemas/` — `agy --json-schema` 구조화 출력 스키마
- `scripts/run-daily.sh` — 서버 Cron 실행 스크립트 (임시 폴더 생성 → GitHub 푸시 → 자동 삭제)
- `scripts/install-cron.sh` — 서버 Crontab 원클릭 등록/확인/해제/테스트 스크립트
- `scripts/post_processor.py` — 애드센스 코드 정확 삽입, SEO/분량 검증, Base64 인코딩 및 실행 기록 관리
- `data/` — 생성된 글(Base64 인코딩 JSON), 글 목록 인덱스, 실행 기록, 중복 방지 주제 이력

## 서버 빠른 설치

```bash
# 1. agy 로그인, SSH 접속, Git 커밋 작성자 확인
agy login
ssh -T git@github.com
git config --global user.name "스마트인포 자동화"
git config --global user.email "bot@yocto.co.kr"

# 2. 대시보드 암호 및 SSH 저장소 환경변수 설정 (chmod 600)
umask 077
printf 'export DASHBOARD_PASSWORD=%q\n' '설정한_대시보드_비밀번호' > ~/.tistory-automation.env
echo 'export REPO_URL="git@github.com:chbaede/tistory-automation.git"' >> ~/.tistory-automation.env
chmod 600 ~/.tistory-automation.env

# 3. 실행 스크립트 내려받기 (실제 글은 서버에 남지 않음)
mkdir -p ~/tistory-automation-runner
curl -fsSL https://raw.githubusercontent.com/chbaede/tistory-automation/main/scripts/run-daily.sh -o ~/tistory-automation-runner/run-daily.sh
curl -fsSL https://raw.githubusercontent.com/chbaede/tistory-automation/main/scripts/run-daily-en.sh -o ~/tistory-automation-runner/run-daily-en.sh
curl -fsSL https://raw.githubusercontent.com/chbaede/tistory-automation/main/scripts/install-cron.sh -o ~/tistory-automation-runner/install-cron.sh
chmod +x ~/tistory-automation-runner/*.sh

# 4. 매일 자동 실행 Cron 등록 (한국어 06:00 / 영어 정책 07:00, 독일 시간)
~/tistory-automation-runner/install-cron.sh --schedule "0 6 * * *"
~/tistory-automation-runner/install-cron.sh --install-en

# 5. 푸시 연동 테스트(5초) -> 실제 1편 생성 테스트 (한국어 / 영어)
~/tistory-automation-runner/install-cron.sh --push-test
~/tistory-automation-runner/install-cron.sh --test
~/tistory-automation-runner/install-cron.sh --test-en
```

## Ubuntu `crontab -e` 영어 정책 블로그(매일 오전 7시) 수동 등록 및 로그 확인

```cron
CRON_TZ=Europe/Berlin
0 7 * * * TZ=Europe/Berlin PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin TRIGGER_SOURCE=cron $HOME/tistory-automation-runner/run-daily-en.sh >> $HOME/tistory-automation-en-cron.log 2>&1 # tistory-automation-daily-en
```

```bash
# 영어 블로그 자동 실행 로그 실시간 확인
tail -f ~/tistory-automation-en-cron.log
```
