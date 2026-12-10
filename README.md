# 마일로 QA

멘토님이 주신 QA 케이스 228개에 17개를 더해서 Playwright로 자동화했습니다.
실제 백엔드 이미지를 로컬에 띄워서 돌리고, 결과는 멘토님 시트 양식에 판정 및 실패 이유로 채웠습니다.

최근 결과(12/10): 통과 216 / 실패 17 / 수동 확인 10 / 미실행 2
→ 엑셀이랑 실패 영상은 [Releases](../../releases)에 기록함.

## 폴더

- `cases/` 케이스 목록 (TC-001~228 멘토님 케이스, 229~245 추가분)
- `tests/` api / ui / clock(서버 시간 바꾸는 테스트)
- `stack/` 로컬 환경 띄우는 스크립트, 가짜 S3·KMS
- `tools/` 테스트 이미지 생성, 결과 정리

## 돌리는 법

Windows + Git Bash 기준. Docker, Node, Python 필요.

```bash
npm install
npx playwright install chromium webkit
docker build -t milero-backend:spec .   # backend 폴더에서

FE_DIR=../frontend bash stack/start.sh  # 서버 띄우기
bash run.sh                              # 테스트 (15분 정도)
python -I -X utf8 tools/make-sheet.py    # 결과 엑셀
bash stack/stop.sh                       # 끄기
```

## 참고

- S3, KMS는 가짜라서 CORS나 버킷 정책 같은 건 스테이징에서 따로 확인해야 함.
- 지도 타일은 빈 타일로 대신함.
- 테스트 이름 앞에 `[TC-번호]`를 붙여야 결과에 잡힘.
- 제품이 기대 결과와 다르게 동작하면 테스트를 고치지 말고 실패로 남겨 주세요.
