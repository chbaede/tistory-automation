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
# 1. agy 로그인 및 git push 인증 확인
agy login
git ls-remote https://github.com/chbaede/tistory-automation.git

# 2. 스크립트 실행을 위해 서버에 부트스트랩 (실제 글은 서버에 남지 않음)
mkdir -p ~/tistory-automation-runner
curl -fsSL https://raw.githubusercontent.com/chbaede/tistory-automation/main/scripts/run-daily.sh -o ~/tistory-automation-runner/run-daily.sh
curl -fsSL https://raw.githubusercontent.com/chbaede/tistory-automation/main/scripts/install-cron.sh -o ~/tistory-automation-runner/install-cron.sh
chmod +x ~/tistory-automation-runner/*.sh

# 3. 매일 오전 6시(독일 시간 · Europe/Berlin, CEST/CET 자동 반영) 자동 실행 등록
~/tistory-automation-runner/install-cron.sh --schedule "0 6 * * *"

# 4. 즉시 1편 테스트 실행
~/tistory-automation-runner/install-cron.sh --test
```
