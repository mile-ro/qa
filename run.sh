#!/usr/bin/env bash
# 전체 실행: api·ui 병렬 → clock 한 줄로 → 결과 CSV. 스택이 떠 있어야 해요(stack/start.sh)
set -uo pipefail
cd "$(dirname "$0")"
curl -sf localhost:8080/actuator/health >/dev/null || { echo "백엔드가 안 떠 있어요: bash stack/start.sh"; exit 1; }
[ -f fixtures/big.jpg ] || node tools/make-fixtures.mjs # 7.8MB 큰 사진은 레포에 없어서 처음에 만들어요
rm -rf results
curl -s -X POST "localhost:8080/qa/clock?reset=true" >/dev/null
PW_JSON=results/run-main.json PW_HTML=results/html-main WORKERS=${WORKERS:-2} npx.cmd playwright test --project=api --project=ui --project=ui-webkit --output=results/artifacts-main "$@"
PW_JSON=results/run-clock.json PW_HTML=results/html-clock npx.cmd playwright test --project=clock --workers=1 --output=results/artifacts-clock "$@"
curl -s -X POST "localhost:8080/qa/clock?reset=true" >/dev/null
node tools/report.mjs
