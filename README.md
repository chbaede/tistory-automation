# 멀티 티스토리 정책 블로그 자동화

`config/settings.json`의 `blogs` 배열 하나로 여러 티스토리 블로그를 통합 자동 생성·암호화·관리하는 시스템입니다.

- **전용 대시보드 (Desktop / Mobile)**: https://tauto.yocto.co.kr
- **SmartInfo Desk (한국 복지 정책)**: https://smartinfo-desk.tistory.com/
- **Global Policy (US·UK·EU 공식 정책)**: https://global-policy.tistory.com/
- **저장소**: https://github.com/chbaede/tistory-automation

## 새 블로그 추가 방법 (확장 아키텍처)

별도 스크립트를 복제할 필요 없이 아래 2단계만 하면 됩니다:
1. `config/settings.json`의 `"blogs"` 배열에 새 블로그 객체(`id`, `title`, `url`, `new_post_url`, `topic_prompt`, `post_prompt`, `topic_schema`, `post_schema`, `cron_schedule`) 추가
2. 서버에서 `./scripts/install-cron.sh --blog <새_블로그_id> --schedule "..."` 실행

대시보드의 블로그 필터 탭, 사이드바 글쓰기 버튼, 배지, 실행 기록, Cron 스크립트가 모두 자동으로 인식합니다.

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

# 3. 통합 실행 스크립트 내려받기 (실제 글은 서버에 남지 않음)
mkdir -p ~/tistory-automation-runner
curl -fsSL https://raw.githubusercontent.com/chbaede/tistory-automation/main/scripts/run-daily.sh -o ~/tistory-automation-runner/run-daily.sh
curl -fsSL https://raw.githubusercontent.com/chbaede/tistory-automation/main/scripts/install-cron.sh -o ~/tistory-automation-runner/install-cron.sh
chmod +x ~/tistory-automation-runner/*.sh

# 4. 블로그별 자동 실행 Cron 등록 (독일 시간 Europe/Berlin)
~/tistory-automation-runner/install-cron.sh --blog smartinfo-desk --schedule "0 6 * * *"
~/tistory-automation-runner/install-cron.sh --blog global-policy  --schedule "0 7 * * *"

# 5. 푸시 테스트 및 블로그별 1편 생성 테스트
~/tistory-automation-runner/install-cron.sh --push-test --blog smartinfo-desk
~/tistory-automation-runner/install-cron.sh --test --blog smartinfo-desk
~/tistory-automation-runner/install-cron.sh --test --blog global-policy
```

## Ubuntu `crontab -e` 수동 등록 및 로그 확인

```cron
CRON_TZ=Europe/Berlin
0 6 * * * TZ=Europe/Berlin PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin TRIGGER_SOURCE=cron $HOME/tistory-automation-runner/run-daily.sh --blog smartinfo-desk >> $HOME/tistory-automation-smartinfo-desk.log 2>&1 # tistory-automation-smartinfo-desk
0 7 * * * TZ=Europe/Berlin PATH=$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin TRIGGER_SOURCE=cron $HOME/tistory-automation-runner/run-daily.sh --blog global-policy >> $HOME/tistory-automation-global-policy.log 2>&1 # tistory-automation-global-policy
```

```bash
tail -f ~/tistory-automation-smartinfo-desk.log
tail -f ~/tistory-automation-global-policy.log
```
