# 멘토 CSV(228개) + 추가 케이스를 합쳐 번호(TC-001~)를 붙인 cases.json 을 만들어요.
# 번호는 멘토 CSV 줄 순서 그대로(TC-001 = 멘토 CSV 2번째 줄), 추가 케이스는 그 뒤에 이어 붙여요.
import csv, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
MENTOR = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "..", "milero-qa-test-cases-2026-12-08.csv")
COLS = ["대분류", "테스트 명(title)", "사전 조건 (환경)", "테스트 절차", "필요한 테스트 데이터", "기대 결과"]

rows = []
with open(MENTOR, encoding="utf-8-sig", newline="") as f:
    for r in csv.DictReader(f):
        rows.append({"source": "멘토", **{c: r[c] for c in COLS}})
with open(os.path.join(HERE, "extra_cases.csv"), encoding="utf-8-sig", newline="") as f:
    for r in csv.DictReader(f):
        rows.append({"source": "추가", "필요한 테스트 데이터": r.get("필요한 테스트 데이터", ""), **{c: r[c] for c in COLS if c in r}})

for i, r in enumerate(rows, 1):
    r["id"] = f"TC-{i:03d}"
json.dump(rows, open(os.path.join(HERE, "cases.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(len(rows), "cases")
