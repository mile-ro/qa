#!/usr/bin/env bash
# 전체 실행: api·ui 병렬 → clock 한 줄로 → 결과 CSV. 스택이 떠 있어야 해요(stack/start.sh)
set -uo pipefail
cd "$(dirname "$0")"
curl -sf localhost:8080/actuator/health >/dev/null || { echo "백엔드가 안 떠 있어요: bash stack/start.sh"; exit 1; }
rm -rf results
# 서버 시계를 뒤로 돌리면 시계로 만료를 재는 캐시(작성자 수 1분 캐시 등)가 몇 시간 동안 안 풀려요. 실행마다 백엔드를 새로 띄워 비워요
docker restart qa-be qa-be-rl >/dev/null
for p in 8080 8081; do until curl -sf "localhost:$p/actuator/health" | grep -q UP; do sleep 2; done; done
for p in 8080 8081; do curl -s -X POST "localhost:$p/qa/clock?reset=true" >/dev/null; done
PW_JSON=results/run-main.json PW_HTML=results/html-main WORKERS=${WORKERS:-2} npx.cmd playwright test --project=api --project=ui --project=ui-webkit --output=results/artifacts-main "$@"
PW_JSON=results/run-clock.json PW_HTML=results/html-clock npx.cmd playwright test --project=clock --workers=1 --output=results/artifacts-clock "$@"
for p in 8080 8081; do curl -s -X POST "localhost:$p/qa/clock?reset=true" >/dev/null; done
node tools/report.mjs
