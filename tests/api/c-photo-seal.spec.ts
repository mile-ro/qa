import { expect, test } from "@playwright/test";
import { Actor, newLetter, newOwner, s3Control, s3Request, upload } from "../support/api";
import { API, REGION } from "../support/env";
import { sql } from "../support/infra";
import { attachPhoto, deliveriesOf, fixture, letterRow, ownerWithDraft, s3Object } from "../support/c-helpers";

const MAX = 5 * 1024 * 1024;

test.describe("본문 사진 계약 (API)", () => {
  test("[TC-121,TC-122] 사진 빼기는 204, 반복해도 204이고 본문·스티커는 그대로", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "사진 삭제 후 보존", region: REGION.해운대구 });
    const key = await attachPhoto(b, letterId);
    const st = await upload(b, letterId, "ENVELOPE_IMAGE", fixture("transparent.png"), "image/png");
    expect((await b.patch(letterId, { envelopeImageKey: st.key, envelopeDesign: "PHOTO" })).status).toBe(204);
    expect((await b.getLetter(letterId)).body.photo).not.toBeNull();

    const d1 = await b.deletePhoto(letterId);
    expect(d1.status).toBe(204);
    let g = await b.getLetter(letterId);
    expect(g.body.photo, "사진을 뺀 뒤 photo 는 null").toBeNull();
    expect(g.body.content).toBe("사진 삭제 후 보존");
    expect((await s3Object(key)).status, "S3 파일도 지워짐").toBe(404);

    // TC-122: 다시 빼도 204, 본문·스티커 유지
    const d2 = await b.deletePhoto(letterId);
    expect(d2.status).toBe(204);
    g = await b.getLetter(letterId);
    expect(g.body.photo).toBeNull();
    expect(g.body.content).toBe("사진 삭제 후 보존");
    expect(g.body.envelopeDesign).toBe("PHOTO");
    expect(g.body.envelopeImageUrl, "스티커는 사진 빼기와 무관하게 남아야 함").toContain(st.key);
    expect((await s3Object(st.key)).status).toBe(200);
  });

  test("[TC-125] 업로드 주소 크기 상한: 5MB 는 200, 5MB+1 은 400 PHOTO_TOO_LARGE", async () => {
    const { b, letterId } = await ownerWithDraft();
    const ok = await b.uploadUrl(letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: MAX });
    expect(ok.status).toBe(200);
    expect(ok.body.uploadUrl).toBeTruthy();
    const over = await b.uploadUrl(letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: MAX + 1 });
    expect(over.status).toBe(400);
    expect(over.body.code).toBe("PHOTO_TOO_LARGE");
    expect(over.body.uploadUrl).toBeUndefined();
  });

  test("[TC-126] 업로드 주소 입력 검증: 형식·크기·용도", async () => {
    const { b, letterId } = await ownerWithDraft();
    const cases: [Record<string, unknown>, string][] = [
      [{ purpose: "LETTER_PHOTO", contentType: "text/plain", contentLength: 100 }, "UNSUPPORTED_CONTENT_TYPE"],
      [{ purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: 0 }, "INVALID_CONTENT_LENGTH"],
      [{ purpose: "LETTER_PHOTO", contentType: "image/jpeg" }, "INVALID_CONTENT_LENGTH"],
      [{ purpose: "AVATAR_QA", contentType: "image/jpeg", contentLength: 100 }, "INVALID_PURPOSE"],
    ];
    for (const [body, code] of cases) {
      const r = await b.uploadUrl(letterId, body);
      expect.soft(r.status, JSON.stringify(body)).toBe(400);
      expect.soft(r.body?.code, JSON.stringify(body)).toBe(code);
      expect.soft(r.body?.uploadUrl, "업로드 주소를 주면 안 됨").toBeUndefined();
    }
  });

  test("[TC-131] 업로드 주소 60초 만료: 유효 주소만 성공, 만료 뒤 새 주소로 성공", async () => {
    test.setTimeout(150_000);
    const { b, letterId } = await ownerWithDraft({ content: "만료" });
    const red = fixture("red.jpg");
    const blue = fixture("blue.jpg");
    const u1 = await b.uploadUrl(letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: red.length });
    const u2 = await b.uploadUrl(letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: blue.length });
    expect((await s3Request(u1.body.uploadUrl, "PUT", red, "image/jpeg")).status).toBe(200);
    await new Promise((r) => setTimeout(r, 62_000));
    const late = await s3Request(u2.body.uploadUrl, "PUT", blue, "image/jpeg");
    expect(late.status, "60초가 지난 주소는 거절").toBe(403);
    expect(late.body.toString()).toContain("expired");
    // 만료 주소의 키는 붙일 수 없음
    expect((await b.patch(letterId, { photoKey: u2.body.key })).body.code).toBe("PHOTO_NOT_UPLOADED");
    // 새 주소로 다시
    const u3 = await b.uploadUrl(letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: blue.length });
    expect((await s3Request(u3.body.uploadUrl, "PUT", blue, "image/jpeg")).status).toBe(200);
    expect((await b.patch(letterId, { photoKey: u3.body.key, photoLayout: { x: 0.5, y: 0.5, scale: 1 } })).status).toBe(204);
    expect((await b.getLetter(letterId)).body.photo.url).toContain(u3.body.key);
  });

  test("[TC-132] 서명과 다른 크기·형식으로 PUT 하면 거절되고 편지에 사진이 붙지 않음", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "불일치" });
    const jpg = fixture("snow.jpg");
    const u = await b.uploadUrl(letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: jpg.length });
    const wrongSize = await s3Request(u.body.uploadUrl, "PUT", Buffer.concat([jpg, Buffer.from("xx")]), "image/jpeg");
    expect(wrongSize.status, "바이트 수가 다르면 S3 403").toBe(403);
    const wrongType = await s3Request(u.body.uploadUrl, "PUT", jpg, "image/png");
    expect(wrongType.status, "MIME 이 다르면 S3 403").toBe(403);
    const p = await b.patch(letterId, { photoKey: u.body.key });
    expect(p.status).toBe(404);
    expect(p.body.code).toBe("PHOTO_NOT_UPLOADED");
    expect((await b.getLetter(letterId)).body.photo).toBeNull();
  });

  test("[TC-133] PUT 없이 키만으로 붙이면 404 PHOTO_NOT_UPLOADED, 본문·기존 사진 유지", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "기존 본문" });
    const oldKey = await attachPhoto(b, letterId, "red.jpg");
    const u = await b.uploadUrl(letterId, { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: 1000 });
    const p = await b.patch(letterId, { photoKey: u.body.key, content: "바뀌면 안 됨" });
    expect(p.status).toBe(404);
    expect(p.body.code).toBe("PHOTO_NOT_UPLOADED");
    const g = await b.getLetter(letterId);
    expect(g.body.content).toBe("기존 본문");
    expect(g.body.photo.url).toContain(oldKey);
  });

  test("[TC-134] 본문 사진 칸에 봉투용 키를 넣으면 400 INVALID_PHOTO_KEY", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "키 검증" });
    const oldKey = await attachPhoto(b, letterId, "red.jpg");
    const env = await upload(b, letterId, "ENVELOPE_IMAGE", fixture("transparent.png"), "image/png");
    const p = await b.patch(letterId, { photoKey: env.key });
    expect(p.status).toBe(400);
    expect(p.body.code).toBe("INVALID_PHOTO_KEY");
    expect((await b.getLetter(letterId)).body.photo.url).toContain(oldKey);
  });

  test("[TC-135] 사진 위치 형식 오류는 400 INVALID_PHOTO_LAYOUT, 정상 위치만 보내면 사진 유지", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "위치" });
    const key = await attachPhoto(b, letterId, "grid.jpg");
    const bad = await b.patch(letterId, { photoLayout: { x: "0.1", y: 0.2, scale: 1.2 } });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("INVALID_PHOTO_LAYOUT");
    expect((await b.getLetter(letterId)).body.photo.layout).toEqual({ x: 0.5, y: 0.5, scale: 1 });
    const good = await b.patch(letterId, { photoLayout: { x: 0.1, y: 0.2, scale: 1.2 } });
    expect(good.status).toBe(204);
    const g = await b.getLetter(letterId);
    expect(g.body.photo.url).toContain(key);
    expect(g.body.photo.layout).toEqual({ x: 0.1, y: 0.2, scale: 1.2 });
  });

  test("[TC-136] 사진 주소 발급·삭제는 작성자만: 다른 사용자 403, 무세션 401", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "내 것" });
    const key = await attachPhoto(b, letterId);
    const c = await Actor.fresh("C");
    await c.session();
    const anon = await Actor.fresh("anon");
    const body = { purpose: "LETTER_PHOTO", contentType: "image/jpeg", contentLength: 100 };
    const cu = await c.uploadUrl(letterId, body);
    expect(cu.status).toBe(403);
    expect(cu.body.code).toBe("NOT_LETTER_OWNER");
    const cd = await c.deletePhoto(letterId);
    expect(cd.status).toBe(403);
    const au = await anon.uploadUrl(letterId, body);
    expect(au.status).toBe(401);
    expect(au.body.code).toBe("NO_SESSION");
    expect((await anon.deletePhoto(letterId)).status).toBe(401);
    expect((await b.getLetter(letterId)).body.photo.url).toContain(key);
    expect((await s3Object(key)).status).toBe(200);
  });

  test("[TC-141] 올라간 파일 메타데이터가 허용 조건과 다르면 400 PHOTO_MISMATCH, 이전 사진·본문 유지", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "메타" });
    const oldKey = await attachPhoto(b, letterId, "red.jpg");
    const { key } = await upload(b, letterId, "LETTER_PHOTO", fixture("blue.jpg"), "image/jpeg");
    await s3Control("meta", { key, ct: "text/plain" });
    const p = await b.patch(letterId, { photoKey: key, content: "바뀌면 안 됨" });
    expect(p.status).toBe(400);
    expect(p.body.code).toBe("PHOTO_MISMATCH");
    const g = await b.getLetter(letterId);
    expect(g.body.content).toBe("메타");
    expect(g.body.photo.url).toContain(oldKey);
  });
});

test.describe("봉투·오브제 계약 (API)", () => {
  const sticker = (i: number) => ({ key: `star_${i}`, x: 0.1, y: 0.2, scale: 1, rotation: 0 });

  test("[TC-150] 봉투 디자인·꾸미기 구조 오류는 400 INVALID_ENVELOPE, 기존 값 유지", async () => {
    const { b, letterId } = await ownerWithDraft({ design: "TREE" });
    const before = letterRow(letterId).envelope;
    const big = { stickers: [{ key: "a", x: 0, y: 0, pad: "x".repeat(16 * 1024) }] };
    const bads: [string, Record<string, unknown>][] = [
      ["디자인 공백 문자", { envelopeDesign: "SO CK" }],
      ["꾸미기가 객체가 아님", { envelopeDecoration: "stickers" }],
      ["stickers 가 배열이 아님", { envelopeDecoration: { stickers: "x" } }],
      ["스티커 51개", { envelopeDecoration: { stickers: Array.from({ length: 51 }, (_, i) => sticker(i)) } }],
      ["16KB 초과", { envelopeDecoration: big }],
    ];
    for (const [label, body] of bads) {
      const r = await b.patch(letterId, body);
      expect.soft(r.status, label).toBe(400);
      expect.soft(r.body?.code, label).toBe("INVALID_ENVELOPE");
    }
    expect(letterRow(letterId).envelope, "기존 봉투 값 유지").toBe(before);
    expect((await b.getLetter(letterId)).body.envelopeDesign).toBe("TREE");
  });

  test("[TC-151] 디자인 30자·스티커 50개까지 허용, 31자·51개는 400 INVALID_ENVELOPE", async () => {
    const { b, letterId } = await ownerWithDraft();
    expect((await b.patch(letterId, { envelopeDesign: "A".repeat(30) })).status).toBe(204);
    const d31 = await b.patch(letterId, { envelopeDesign: "B".repeat(31) });
    expect(d31.status).toBe(400);
    expect(d31.body.code).toBe("INVALID_ENVELOPE");
    expect((await b.getLetter(letterId)).body.envelopeDesign).toBe("A".repeat(30));
    const s50 = { stickers: Array.from({ length: 50 }, (_, i) => sticker(i)) };
    expect((await b.patch(letterId, { envelopeDecoration: s50 })).status).toBe(204);
    const s51 = await b.patch(letterId, { envelopeDecoration: { stickers: Array.from({ length: 51 }, (_, i) => sticker(i)) } });
    expect(s51.status).toBe(400);
    expect(s51.body.code).toBe("INVALID_ENVELOPE");
    expect((await b.getLetter(letterId)).body.envelopeDecoration.stickers).toHaveLength(50);
  });

  test("[TC-152] 봉투 이미지 칸에 본문 사진 키를 넣으면 400 INVALID_ENVELOPE, 기존 봉투 유지", async () => {
    const { b, letterId } = await ownerWithDraft();
    const env = await upload(b, letterId, "ENVELOPE_IMAGE", fixture("transparent.png"), "image/png");
    expect((await b.patch(letterId, { envelopeImageKey: env.key, envelopeDesign: "PHOTO" })).status).toBe(204);
    const photoKey = await attachPhoto(b, letterId);
    const r = await b.patch(letterId, { envelopeImageKey: photoKey });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("INVALID_ENVELOPE");
    expect((await b.getLetter(letterId)).body.envelopeImageUrl).toContain(env.key);
  });

  test("[TC-240] 스티커 뒤 기본 오브제로 바꾸고 봉인하면 핀 오브제는 TREE (API)", async () => {
    const { a, map, b, letterId } = await ownerWithDraft({ content: "트리로", region: REGION.해운대구 });
    const env = await upload(b, letterId, "ENVELOPE_IMAGE", fixture("transparent.png"), "image/png");
    await b.patch(letterId, { envelopeImageKey: env.key, envelopeDesign: "PHOTO" });
    expect((await b.patch(letterId, { envelopeDesign: "TREE" })).status).toBe(204);
    expect((await b.seal(letterId)).status).toBe(200);
    const pin = (await a.getMap(map.milemapId)).body.pins[0];
    expect(pin.envelopeDesign).toBe("TREE");
    // 멘토 기대 결과에 「서버는 envelopeImageKey를 비울 수 없음」이 전제라 실패로 두지 않고 기록만 해요.
    // 핀 응답에는 옛 스티커 주소가 계속 실려 가요(친구에게도 보이는 주소). 프론트는 envelopeDesign 으로만 가려요
    test.info().annotations.push({ type: "관찰", description: `핀 envelopeImageUrl 남음: ${pin.envelopeImageUrl ? "예" : "아니오"}` });
  });
});

test.describe("봉인 계약 (API)", () => {
  test("[TC-153] 본문·출발 지역만으로 봉인: 200 shareUrl=null, 배송 1건, 편지 수 +1", async () => {
    const { a, map, b, letterId } = await ownerWithDraft({ content: "행복한 크리스마스", region: REGION.해운대구 });
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(0);
    const s = await b.seal(letterId);
    expect(s.status).toBe(200);
    expect(s.body).toEqual({ shareUrl: null });
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(1);
    expect(deliveriesOf(letterId)).toHaveLength(1);
    expect(letterRow(letterId).status).toBe("SEALED");
  });

  test("[TC-155] 본문 또는 지역이 빠지면 400 MISSING_FIELDS, 초안·지도 수 유지, 배송 없음", async () => {
    const b = await Actor.fresh("B");
    await b.session();
    const o1 = await newOwner("민지");
    const o2 = await newOwner("지수");
    const noBody = await newLetter(o1.map.milemapId, { actor: b, region: REGION.해운대구 });
    const noRegion = await newLetter(o2.map.milemapId, { actor: b, content: "지역 없음" });
    const blank = await newLetter((await newOwner("하나")).map.milemapId, { actor: b, content: "   ", region: REGION.해운대구 });
    for (const [l, o] of [[noBody, o1], [noRegion, o2]] as const) {
      const r = await b.seal(l.letterId);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("MISSING_FIELDS");
      expect(letterRow(l.letterId).status).toBe("DRAFT");
      expect(deliveriesOf(l.letterId)).toHaveLength(0);
      expect((await o.a.getMap(o.map.milemapId)).body.letterCount).toBe(0);
    }
    const r = await b.seal(blank.letterId);
    expect.soft(r.body.code, "공백만 있는 본문도 MISSING_FIELDS").toBe("MISSING_FIELDS");
  });

  test("[TC-156] 봉인 두 번·동시 두 번: 배송은 1건, 두 번째는 409 ALREADY_SEALED", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "두 번", region: REGION.해운대구 });
    const [r1, r2] = await Promise.all([b.seal(letterId), b.seal(letterId)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect([r1, r2].find((r) => r.status === 409)!.body.code).toBe("ALREADY_SEALED");
    const r3 = await b.seal(letterId);
    expect(r3.status).toBe(409);
    expect(r3.body.code).toBe("ALREADY_SEALED");
    expect(deliveriesOf(letterId)).toHaveLength(1);
  });

  test("[TC-162] 배송 저장이 실패하면 봉인도 되돌리고, 재시도하면 SEALED + 12/25 0시 배송 1건", async () => {
    const { a, map, b, letterId } = await ownerWithDraft({ content: "트랜잭션", region: REGION.해운대구 });
    const fn = `qa_c_fail_delivery_${letterId}`;
    // 이 편지의 배송 INSERT 만 한 번 실패시키는 트리거(다른 테스트에는 영향 없음)
    sql(`create or replace function ${fn}() returns trigger language plpgsql as $$ begin
           if new.letter_id = ${letterId} then raise exception 'QA 주입: 배송 저장 실패'; end if; return new; end $$`);
    sql(`create trigger ${fn} before insert on deliveries for each row execute function ${fn}()`);
    let first;
    try {
      first = await b.seal(letterId);
    } finally {
      sql(`drop trigger if exists ${fn} on deliveries`);
      sql(`drop function if exists ${fn}()`);
    }
    expect(first.status, "배송 저장 실패 시 봉인 실패").toBeGreaterThanOrEqual(500);
    expect(letterRow(letterId).status, "실패하면 초안 그대로").toBe("DRAFT");
    expect(deliveriesOf(letterId)).toHaveLength(0);
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(0);

    const again = await b.seal(letterId);
    expect(again.status).toBe(200);
    expect(letterRow(letterId).status).toBe("SEALED");
    const d = deliveriesOf(letterId);
    expect(d).toHaveLength(1);
    const [recipient, arrival, at] = d[0].split("|");
    const owner = sql(`select owner_user_id from maps where public_id = '${map.milemapId}'`);
    if (owner.length) expect(recipient).toBe(owner[0]);
    expect(arrival).toBe(REGION.마포구);
    expect(at).toBe("2026-12-25 00:00:00");
  });

  test("[TC-163] 다른 사람·무세션은 봉인 못 함: 403 NOT_LETTER_OWNER, 401 NO_SESSION", async () => {
    const { b, letterId } = await ownerWithDraft({ content: "내 초안", region: REGION.해운대구 });
    const c = await Actor.fresh("C");
    await c.session();
    const rc = await c.seal(letterId);
    expect(rc.status).toBe(403);
    expect(rc.body.code).toBe("NOT_LETTER_OWNER");
    const anon = await Actor.fresh("anon");
    const ra = await anon.seal(letterId);
    expect(ra.status).toBe(401);
    expect(ra.body.code).toBe("NO_SESSION");
    expect(letterRow(letterId).status).toBe("DRAFT");
    expect(deliveriesOf(letterId)).toHaveLength(0);
    void b;
    void API;
  });
});
