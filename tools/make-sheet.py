# 멘토 시트와 같은 틀(7칸)에 판정 결과를 채우고, 「안 된 이유」「실패 영상」 두 칸을 붙인 엑셀 한 장을 만들어요.
# 실행: python -I -X utf8 tools/make-sheet.py   → results/milero-qa-결과.xlsx
# 외부 라이브러리 없이 xlsx(zip + XML)를 직접 써요.
import csv, json, zipfile
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent
rows = list(csv.DictReader(open(ROOT / "results" / "milero-qa-결과.csv", encoding="utf-8-sig")))

# 실패 이유는 사람이 읽기 쉽게 직접 정리(원문 오류 메시지는 results/milero-qa-결과.csv 에 있어요)
FAIL = {
    "TC-039": "복사가 실패한 뒤에는 Esc·바깥 클릭으로 관리 링크 카드가 닫혀 원문 링크를 잃어요. (fe ManageLinkSheet.tsx:39 복사 실패 시 닫기 허용)",
    "TC-073": "[확인 필요] 첫 실행은 통과, 이후 실패. 타일 실패 대체 화면이 잠깐 떴다가 사라져요. 테스트 타이밍 문제일 수 있어 제품 문제로 확정하지 않았어요.",
    "TC-076": "초대 카드 이미지에 이름·제목만 있고 초대 주소(milero.kr, /c/ 링크)가 없어요. (fe story-card.ts:69-72)",
    "TC-116": "저장 실패 상태에서 화면 「뒤로」 버튼은 확인 창이 뜨지만, 휴대폰 뒤로 가기는 확인 없이 지도로 나가요. (fe WriteFlow.tsx:462-466) 안드로이드·아이폰 둘 다",
    "TC-117": "위치 단계에서 새로고침하면 본문 화면이 나오는데, 거기서 뒤로 가면 오브제 단계로 가요. (fe WriteFlow.tsx:226)",
    "TC-137": "스티커 이미지를 계속 못 불러오면 기본 이미지로 바뀌지 않고 깨진 그림이 남아요. (fe RemoteImage.tsx 대체 그림 없음)",
    "TC-154": "봉인 완료 화면(C04)에 출발 지역 표시가 없어요. 피그마에 원래 없는 것인지 확인 필요. (fe SentStep.tsx)",
    "TC-161": "이미 마일맵이 있는 사람이 「나도 만들기」를 누르면 토스트만 뜨고 자기 지도(/map)로 가지 않아요. (fe WriteFlow.tsx onMakeMine)",
    "TC-181": "다음 편지 열기가 실패하면 보던 편지가 사라지고 실패 화면이 떠요. 열기 성공 전에 순서를 먼저 넘겨서예요. (fe LetterViewer.tsx next())",
    "TC-225": "같은 IP(같은 와이파이) 4번째 사람의 자동저장이 429로 막혀요. 자동저장(PATCH)도 쓰기 한도에 세어져요. backend#70 미반영. (be WriteRateLimitFilter.java:56)",
    "TC-229": "만든 직후 관리 링크 화면에서 뒤로 가면 만들기 화면으로 돌아가고 관리 링크 안내도 없어요. 안드로이드·아이폰 둘 다",
    "TC-230": "그 상태에서 「마일맵 만들기」를 다시 누르면 아무 반응이 없어요(요청도 이동도 없음). 안드로이드·아이폰 둘 다",
    "TC-231": "새로 받은 관리 링크 화면에서 복사 안 하고 뒤로 가면 사이트를 떠나요. 옛 링크는 이미 막혔는데 다시 와도 「새로 받아 두세요」 안내가 없어요. (fe MyMapPage.tsx:55)",
    "TC-232": "편지 뷰어(C06)에서 뒤로 가면 뷰어만 닫히지 않고 사이트를 떠나요. (fe OpenPage.tsx reading 상태, 방문 기록 없음)",
    "TC-233": "메뉴 시트에서 뒤로 가면 메뉴만 닫히지 않고 사이트를 떠나요. (fe Overlay.tsx 방문 기록 없음) 안드로이드·아이폰 둘 다",
    "TC-234": "「크게 보기」에서 뒤로 가면 사이트를 떠나요. (fe ShareStorySheet.tsx · CaptureView) 안드로이드·아이폰 둘 다",
    "TC-235": "오픈 전 친구 지도 핀은 눌러도 팝업이 없고(VisitorMapPage.tsx), 개봉 뒤 편지 팝업에서 뒤로 가면 사이트를 떠나요(MyMapPage.tsx).",
}
SKIP = "GA를 켠 별도 서버(3110)가 있어야 돌아가서 이번 전체 실행에서는 건너뛰었어요."

VERDICT = {"PASS": "통과", "FAIL": "실패", "수동 확인 필요": "수동 확인 필요", "건너뜀": "미실행"}
HEAD = ["대분류", "테스트 명(title)", "사전 조건 (환경)", "테스트 절차", "필요한 테스트 데이터", "기대 결과", "판정 결과", "안 된 이유 (실패·수동·미실행)", "실패 영상 (results/영상)"]
WIDTH = [22, 34, 34, 52, 34, 52, 14, 60, 26]

table = [HEAD]
style_of = []  # 행마다 판정 스타일
count = {}
for r in rows:
    v = VERDICT.get(r["판정 결과"], r["판정 결과"])
    count[v] = count.get(v, 0) + 1
    if v == "실패":
        why = FAIL.get(r["ID"], r["실패 내용"])
    elif v == "수동 확인 필요":
        why = r["확인 방법"]
    elif v == "미실행":
        why = SKIP
    else:
        why = ""
        if "(+ 수동:" in r["확인 방법"]:  # 자동은 통과, 실기기 확인이 더 필요한 경우
            why = "자동 확인은 통과. 추가로 수동 확인: " + r["확인 방법"].split("(+ 수동:", 1)[1].rstrip(")").strip()
    videos = "\n".join(p.split("/")[-1] for p in r["실패 영상"].splitlines() if p)
    title = r["테스트 명(title)"]
    table.append([r["대분류"], title, r["사전 조건 (환경)"], r["테스트 절차"], r["필요한 테스트 데이터"], r["기대 결과"], v, why, videos])
    style_of.append(v)

# ---- 요약 시트 ----
summary = [["항목", "개수"], ["전체", len(rows)], ["멘토 케이스", sum(r["출처"] == "멘토" for r in rows)], ["추가 케이스(맨 아래)", sum(r["출처"] == "추가" for r in rows)]]
for k in ["통과", "실패", "수동 확인 필요", "미실행"]:
    summary.append([k, count.get(k, 0)])

def col(i):
    s = ""
    i += 1
    while i:
        i, m = divmod(i - 1, 26)
        s = chr(65 + m) + s
    return s

# 스타일 번호: 0 기본, 1 머리글, 2 본문(줄바꿈), 3 통과, 4 실패, 5 수동, 6 미실행
def sheet_xml(data, widths, verdict_col=None, styles=None, freeze=True, autofilter=True):
    out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
           '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">']
    if freeze:
        out.append('<sheetViews><sheetView workbookViewId="0"><pane xSplit="2" ySplit="1" topLeftCell="C2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>')
    out.append("<cols>" + "".join(f'<col min="{i+1}" max="{i+1}" width="{w}" customWidth="1"/>' for i, w in enumerate(widths)) + "</cols>")
    out.append("<sheetData>")
    vmap = {"통과": 3, "실패": 4, "수동 확인 필요": 5, "미실행": 6}
    for ri, row in enumerate(data):
        out.append(f'<row r="{ri+1}">')
        for ci, val in enumerate(row):
            ref = f"{col(ci)}{ri+1}"
            if ri == 0:
                s = 1
            elif verdict_col is not None and ci == verdict_col:
                s = vmap.get(str(val), 2)
            else:
                s = 2
            if isinstance(val, int):
                out.append(f'<c r="{ref}" s="{s}"><v>{val}</v></c>')
            else:
                out.append(f'<c r="{ref}" s="{s}" t="inlineStr"><is><t xml:space="preserve">{escape(str(val))}</t></is></c>')
        out.append("</row>")
    out.append("</sheetData>")
    if autofilter:
        out.append(f'<autoFilter ref="A1:{col(len(data[0])-1)}{len(data)}"/>')
    out.append("</worksheet>")
    return "".join(out)

STYLES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="10"/><name val="맑은 고딕"/></font><font><b/><sz val="10"/><name val="맑은 고딕"/></font></fonts>
<fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFC6EFCE"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFEB9C"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE7E6E6"/></patternFill></fill></fills>
<borders count="2"><border/><border><left style="thin"><color rgb="FFBFBFBF"/></left><right style="thin"><color rgb="FFBFBFBF"/></right><top style="thin"><color rgb="FFBFBFBF"/></top><bottom style="thin"><color rgb="FFBFBFBF"/></bottom></border></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="7">
<xf/>
<xf fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center" horizontal="center"/></xf>
<xf borderId="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf fontId="1" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top" horizontal="center"/></xf>
<xf fontId="1" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top" horizontal="center"/></xf>
<xf fontId="1" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top" horizontal="center"/></xf>
<xf fontId="1" fillId="6" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="top" horizontal="center"/></xf>
</cellXfs></styleSheet>"""

out = ROOT / "results" / "milero-qa-결과.xlsx"
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>""")
    z.writestr("_rels/.rels", """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>""")
    z.writestr("xl/workbook.xml", """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="QA 테스트 케이스" sheetId="1" r:id="rId1"/><sheet name="요약" sheetId="2" r:id="rId2"/></sheets>
<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'QA 테스트 케이스'!$A$1:$I$%d</definedName></definedNames>
</workbook>""" % len(table))
    z.writestr("xl/_rels/workbook.xml.rels", """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>""")
    z.writestr("xl/styles.xml", STYLES)
    z.writestr("xl/worksheets/sheet1.xml", sheet_xml(table, WIDTH, verdict_col=6))
    z.writestr("xl/worksheets/sheet2.xml", sheet_xml(summary, [24, 10], verdict_col=0, freeze=False, autofilter=False))
print("완료:", out, count)
