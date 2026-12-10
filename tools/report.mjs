// Playwright 결과(results/run-*.json)를 케이스 목록에 합쳐 판정 결과 CSV 를 만들어요.
// 실행: node tools/report.mjs   → results/milero-qa-결과.csv, 실패 영상은 results/영상/ 으로 모아요
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RES = join(ROOT, "results");
const cases = JSON.parse(readFileSync(join(ROOT, "cases", "cases.json"), "utf8"));
const manual = Object.assign({}, ...readdirSync(join(ROOT, "cases")).filter((f) => /^manual.*\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(ROOT, "cases", f), "utf8"))));
const VIDEO_DIR = join(RES, "영상");
rmSync(VIDEO_DIR, { recursive: true, force: true });
mkdirSync(VIDEO_DIR, { recursive: true });

const PROJECT_LABEL = { api: "API", ui: "화면(안드로이드 크롬)", "ui-webkit": "화면(아이폰 사파리 엔진)", clock: "서버 시각 이동" };
const byId = new Map(); // id -> [{project, status, title, error, video, file}]

function walk(suite, file) {
  for (const s of suite.suites ?? []) walk(s, s.file ?? file);
  for (const spec of suite.specs ?? []) {
    const ids = [...spec.title.matchAll(/TC-\d{3}/g)].map((m) => m[0]);
    for (const t of spec.tests ?? []) {
      const last = t.results?.[t.results.length - 1];
      if (!last) continue;
      const status = t.status === "skipped" ? "skipped" : last.status === "passed" ? "passed" : last.status === "skipped" ? "skipped" : "failed";
      const err = (last.errors ?? []).map((e) => (e.message ?? "").replace(/\u001b\[[0-9;]*m/g, "")).join(" / ");
      const video = (last.attachments ?? []).find((a) => a.name === "video" && a.path)?.path;
      const skipReason = (t.annotations ?? []).map((a) => a.description).filter(Boolean).join(" / ");
      for (const id of ids) {
        if (!byId.has(id)) byId.set(id, []);
        byId.get(id).push({ project: t.projectName, status, title: spec.title, error: err, video, skipReason, file: spec.file });
      }
    }
  }
}
for (const f of readdirSync(RES).filter((f) => /^run.*\.json$/.test(f))) {
  const j = JSON.parse(readFileSync(join(RES, f), "utf8"));
  for (const s of j.suites ?? []) walk(s, s.file);
}

const shortErr = (e) => {
  const lines = e.split(/\n/).map((l) => l.trim()).filter(Boolean);
  const head = lines.find((l) => /^Error:/.test(l)) ?? lines[0] ?? "";
  const exp = lines.find((l) => /^Expected/.test(l));
  const rec = lines.find((l) => /^Received/.test(l));
  return [head.replace(/^Error:\s*/, ""), exp, rec].filter(Boolean).join(" | ").slice(0, 400);
};

const COLS = ["ID", "출처", "대분류", "테스트 명(title)", "사전 조건 (환경)", "테스트 절차", "필요한 테스트 데이터", "기대 결과", "판정 결과", "확인 방법", "실패 내용", "실패 영상", "테스트 코드"];
const rows = [COLS];
const counts = { PASS: 0, FAIL: 0, 수동: 0, 미작성: 0, 건너뜀: 0 };
for (const c of cases) {
  const rs = byId.get(c.id) ?? [];
  let verdict, how = "", fail = "", video = "", code = "";
  const ran = rs.filter((r) => r.status !== "skipped");
  if (ran.length) {
    const failed = ran.filter((r) => r.status === "failed");
    verdict = failed.length ? "FAIL" : "PASS";
    how = [...new Set(ran.map((r) => PROJECT_LABEL[r.project] ?? r.project))].join(", ");
    fail = failed.map((r) => `[${PROJECT_LABEL[r.project] ?? r.project}] ${shortErr(r.error)}`).join("\n");
    const vids = [];
    for (const r of failed) {
      if (r.video && existsSync(r.video)) {
        const name = `${c.id}_${r.project}.webm`;
        copyFileSync(r.video, join(VIDEO_DIR, name));
        vids.push(`results/영상/${name}`);
      }
    }
    video = vids.join("\n");
    code = [...new Set(rs.map((r) => r.file))].join(", ");
    if (manual[c.id]) how += ` (+ 수동: ${manual[c.id]})`;
  } else if (manual[c.id]) {
    verdict = "수동 확인 필요";
    how = manual[c.id];
  } else if (rs.length) {
    verdict = "건너뜀";
    how = rs.map((r) => r.skipReason).filter(Boolean).join(" / ");
    code = [...new Set(rs.map((r) => r.file))].join(", ");
  } else {
    verdict = "미작성";
  }
  counts[verdict === "수동 확인 필요" ? "수동" : verdict]++;
  rows.push([c.id, c.source, c["대분류"], c["테스트 명(title)"], c["사전 조건 (환경)"], c["테스트 절차"], c["필요한 테스트 데이터"], c["기대 결과"], verdict, how, fail, video, code]);
}
const csv = "﻿" + rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n") + "\r\n";
writeFileSync(join(RES, "milero-qa-결과.csv"), csv);
console.log("결과:", counts, "→", join(RES, "milero-qa-결과.csv"));
