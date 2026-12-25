import { expect, test } from "@playwright/test";
import { Actor, newLetter, newOwner, s3Request, upload } from "../support/api";
import { REGION } from "../support/env";
import { lettersOfMap } from "../support/b-helpers";
import { fixture, pngInfo } from "../support/c-helpers";
import { adminGet, adminPost, API_RL, ADMIN_PW, deleteFace, makePng, uploadFace, writerCount } from "../support/f-helpers";

/**
 * 12/24 최신화로 추가한 서버 케이스(TC-270~277).
 * 기준: backend dev 5ba2f13 (#92 캐릭터 얼굴 · #93 milemapName · #94 얼굴 주소 · #96 작성자 수 · #101 관리자 화면 · soft delete · 한 사람 한 통)
 */

// 한 워커에서 차례로: TC-277 이 지우는 편지가 TC-274 의 작성자 수를 같은 시간에 줄이지 않게(실패해도 다음 테스트는 돌아요)
test.describe.configure({ mode: "default" });

test.describe("캐릭터 얼굴 (서버)", () => {
  test("[TC-270] 얼굴 업로드 주소는 image/png · 1바이트~1MiB 만 발급", async () => {
    const { map } = await newOwner();
    const { b, letterId } = await newLetter(map.milemapId);
    const ok = await b.uploadUrl(letterId, { purpose: "CHARACTER_FACE", contentType: "image/png", contentLength: 1_048_576 });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.key).toMatch(new RegExp(`^letters/${letterId}/character-face/[0-9a-f-]{36}\\.png$`));
    for (const [why, body] of [
      ["JPEG", { contentType: "image/jpeg", contentLength: 1000 }],
      ["WEBP", { contentType: "image/webp", contentLength: 1000 }],
      ["1MiB 초과", { contentType: "image/png", contentLength: 1_048_577 }],
      ["0바이트", { contentType: "image/png", contentLength: 0 }],
    ] as const) {
      const r = await b.uploadUrl(letterId, { purpose: "CHARACTER_FACE", ...body });
      expect(r.status, `${why}: ${r.text}`).toBe(400);
      expect(r.body.code, why).toBe("INVALID_CHARACTER_FACE");
    }
  });

  test("[TC-271] 200px 초과 · 불투명 · 남의 편지 키 · 사진 키는 저장 안 되고 기존 얼굴 유지", async () => {
    const { map } = await newOwner();
    const { b, letterId } = await newLetter(map.milemapId);
    const good = await uploadFace(b, letterId, makePng(120, 120));
    expect((await b.patch(letterId, { characterFaceKey: good })).status).toBe(204);
    const before = (await b.getLetter(letterId)).body.characterFaceUrl as string;
    expect(before).toMatch(/character-face/);

    const big = await uploadFace(b, letterId, makePng(201, 120));
    let r = await b.patch(letterId, { characterFaceKey: big });
    expect([r.status, r.body.code], "가로 201px").toEqual([400, "INVALID_CHARACTER_FACE"]);
    const opaque = await uploadFace(b, letterId, makePng(100, 100, false));
    r = await b.patch(letterId, { characterFaceKey: opaque });
    expect([r.status, r.body.code], "투명한 곳 없음").toEqual([400, "INVALID_CHARACTER_FACE"]);

    const other = await newLetter((await newOwner("다른")).map.milemapId);
    const othersKey = await uploadFace(other.b, other.letterId, makePng(100, 100));
    r = await b.patch(letterId, { characterFaceKey: othersKey });
    expect([r.status, r.body.code], "남의 편지 키").toEqual([400, "INVALID_CHARACTER_FACE_KEY"]);
    const photo = await upload(b, letterId, "LETTER_PHOTO", fixture("snow.jpg"), "image/jpeg");
    r = await b.patch(letterId, { characterFaceKey: photo.key });
    expect([r.status, r.body.code], "사진 키").toEqual([400, "INVALID_CHARACTER_FACE_KEY"]);
    r = await b.patch(letterId, { characterFaceKey: `letters/${letterId}/character-face/00000000-0000-4000-8000-000000000000.png` });
    expect([r.status, r.body.code], "발급 안 한 키").toEqual([400, "INVALID_CHARACTER_FACE_KEY"]);

    const after = (await b.getLetter(letterId)).body.characterFaceUrl as string;
    expect(after.split("?")[0], "기존 얼굴 그대로").toBe(before.split("?")[0]);
  });

  test("[TC-272] 얼굴 교체 · 지우기(두 번 지워도 204), 남은 403, 봉인 뒤엔 409", async () => {
    const { map } = await newOwner();
    const { b, letterId } = await newLetter(map.milemapId, { content: "얼굴 교체", region: REGION.해운대구 });
    const k1 = await uploadFace(b, letterId, makePng(100, 100));
    expect((await b.patch(letterId, { characterFaceKey: k1 })).status).toBe(204);
    const u1 = ((await b.getLetter(letterId)).body.characterFaceUrl as string).split("?")[0];
    const k2 = await uploadFace(b, letterId, makePng(80, 160));
    expect((await b.patch(letterId, { characterFaceKey: k2 })).status).toBe(204);
    const u2 = ((await b.getLetter(letterId)).body.characterFaceUrl as string).split("?")[0];
    expect(u2, "교체하면 다른 파일").not.toBe(u1);
    expect((await b.patch(letterId, { content: "본문만 저장" })).status).toBe(204);
    expect(((await b.getLetter(letterId)).body.characterFaceUrl as string).split("?")[0], "키를 안 보내면 그대로").toBe(u2);

    const stranger = await Actor.fresh();
    await stranger.session();
    expect((await deleteFace(stranger, letterId)).status, "남의 편지 지우기").toBe(403);
    expect((await stranger.patch(letterId, { characterFaceKey: k2 })).status, "남의 편지 얼굴 저장").toBe(403);

    expect((await deleteFace(b, letterId)).status).toBe(204);
    expect((await b.getLetter(letterId)).body.characterFaceUrl).toBeNull();
    expect((await deleteFace(b, letterId)).status, "이미 기본 얼굴이어도").toBe(204);

    const k3 = await uploadFace(b, letterId, makePng(100, 100));
    expect((await b.patch(letterId, { characterFaceKey: k3 })).status).toBe(204);
    expect((await b.seal(letterId)).status).toBe(200);
    expect((await deleteFace(b, letterId)).status, "봉인 뒤 지우기").toBe(409);
    expect((await b.uploadUrl(letterId, { purpose: "CHARACTER_FACE", contentType: "image/png", contentLength: 100 })).status, "봉인 뒤 업로드 주소").toBe(409);
    expect((await b.getLetter(letterId)).body.characterFaceUrl, "봉인한 얼굴은 그대로").toMatch(/character-face/);
  });

  test("[TC-273] 섬 응답의 얼굴 주소는 주인 · 친구 · 쿠키 없는 사람 모두 같고, 기본 얼굴은 null", async () => {
    const { a, map } = await newOwner();
    const withFace = await newLetter(map.milemapId, { content: "얼굴 있음", region: REGION.해운대구 });
    const key = await uploadFace(withFace.b, withFace.letterId, makePng(150, 150));
    expect((await withFace.b.patch(withFace.letterId, { characterFaceKey: key })).status).toBe(204);
    expect((await withFace.b.seal(withFace.letterId)).status).toBe(200);
    await newLetter(map.milemapId, { content: "기본 얼굴", region: REGION.마포구, seal: true });

    const friend = await Actor.fresh();
    await friend.session();
    const anon = await Actor.fresh();
    const views = [["주인", await a.getMap(map.milemapId)], ["친구", await friend.getMap(map.milemapId)], ["쿠키 없음", await anon.getMap(map.milemapId)]] as const;
    for (const [who, r] of views) {
      expect(r.status, who).toBe(200);
      const faces = r.body.pins.map((p: { characterFaceUrl: string | null }) => p.characterFaceUrl);
      expect(faces[0], `${who}: 얼굴 편지`).toMatch(/character-face/);
      expect(faces[1], `${who}: 기본 얼굴`).toBeNull();
    }
    const got = await s3Request(views[2][1].body.pins[0].characterFaceUrl, "GET");
    expect(got.status, "쿠키 없는 사람도 읽기 주소로 받음").toBe(200);
    expect(pngInfo(got.body)?.width).toBe(150);
    expect(JSON.stringify(views[2][1].body), "본문은 섬 응답에 없음").not.toContain("얼굴 있음");
  });
});

test.describe("작성자 수 · 내 정보 (서버)", () => {
  test("[TC-274] 전체 작성자 수: 쿠키 없이 200, 봉인한 사람만 세고(1분 캐시) 세션을 만들지 않음", async () => {
    test.setTimeout(150_000);
    const first = await writerCount();
    expect(first.status).toBe(200);
    expect(Number.isInteger(first.count) && first.count >= 0, `count=${first.count}`).toBe(true);
    expect(first.setCookie, "세션 쿠키를 만들지 않음").toBeUndefined();

    const { map } = await newOwner();
    const sealer = await newLetter(map.milemapId, { content: "센다", region: REGION.해운대구, seal: true });
    await newLetter((await newOwner("둘째")).map.milemapId, { actor: sealer.b, content: "같은 사람 두 섬", region: REGION.해운대구, seal: true });
    await newLetter(map.milemapId, { content: "초안만" }); // 안 셈
    expect((await writerCount()).count, "1분 동안은 같은 값(캐시)").toBe(first.count);
    await new Promise((r) => setTimeout(r, 62_000));
    const later = await writerCount();
    // 다른 테스트가 동시에 봉인해서 정확한 차이는 못 봐요. 최소 1명 늘었는지만
    expect(later.count, "봉인한 사람 1명 이상 늘어남").toBeGreaterThanOrEqual(first.count + 1);
  });

  test("[TC-275] GET /api/me 의 milemapName: 주인은 마일섬 이름, 마일섬 없는 사람은 null", async () => {
    const { a, map } = await newOwner("민지");
    const me = await a.me();
    expect(me.body).toMatchObject({ milemapId: map.milemapId, milemapName: "민지", hasMailbox: true });
    const visitor = await Actor.fresh();
    await visitor.session();
    expect((await visitor.me()).body).toMatchObject({ milemapId: null, milemapName: null, hasMailbox: false });
  });
});

test.describe("관리자 화면 · 지운 편지 (서버)", () => {
  test("[TC-276] 관리자 화면: 비밀번호를 안 넣은 서버는 404, 넣은 서버는 인증 없으면 401, 맞으면 200", async () => {
    expect((await adminGet("/api/admin", ADMIN_PW, API_RL)).status, "비밀번호 없는 서버(8081)").toBe(404);
    const none = await adminGet("/api/admin", null);
    expect(none.status).toBe(401);
    expect(none.auth).toContain("Basic");
    expect((await adminGet("/api/admin", "wrong")).status, "틀린 비밀번호").toBe(401);
    const ok = await adminGet();
    expect(ok.status).toBe(200);
    expect(ok.text).toContain("<html");
  });

  test("[TC-277] 관리자가 지운 편지는 섬 · 편지 수 · 편지 보기에서 빠지고 되돌리면 돌아옴. 다른 사이트 폼(Origin 없음)은 403", async () => {
    const { a, map } = await newOwner("민지");
    const keep = await newLetter(map.milemapId, { content: "남는 편지", region: REGION.해운대구, seal: true });
    const gone = await newLetter(map.milemapId, { content: "지울 편지", region: REGION.마포구, seal: true });
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(2);
    const del = `/api/admin/maps/${map.milemapId}/letters/${gone.letterId}/delete`;
    expect((await adminPost(del, {}, false)).status, "Origin 없는 POST").toBe(403);
    expect((await a.getMap(map.milemapId)).body.letterCount, "403 이면 안 지워짐").toBe(2);

    const d = await adminPost(del);
    expect(d.status, d.text.slice(0, 200)).toBe(200);
    expect(d.text).toContain("휴지통으로 옮겼습니다");
    const m = await a.getMap(map.milemapId);
    expect(m.body.letterCount).toBe(1);
    expect(m.body.pins.map((p: { letterId: number }) => p.letterId)).toEqual([keep.letterId]);
    expect((await gone.b.getLetter(gone.letterId)).status, "지운 편지 보기").toBe(404);
    expect(lettersOfMap(map.milemapId).map((l) => l.id), "DB 에는 남음(soft delete)").toContain(gone.letterId);

    const back = await adminPost(`/api/admin/maps/${map.milemapId}/letters/${gone.letterId}/restore`);
    expect(back.text).toContain("되돌렸습니다");
    expect((await a.getMap(map.milemapId)).body.letterCount).toBe(2);
    expect((await gone.b.getLetter(gone.letterId)).body.content).toBe("지울 편지");
  });

  test("[TC-277] 지운 뒤 같은 사람이 새로 쓰면 되돌리기는 막힘(한 사람 한 통)", async () => {
    const { a, map } = await newOwner("민지");
    const first = await newLetter(map.milemapId, { content: "첫 편지", region: REGION.마포구, seal: true });
    expect((await adminPost(`/api/admin/maps/${map.milemapId}/letters/${first.letterId}/delete`)).status).toBe(200);
    const again = await first.b.createLetter({ milemapId: map.milemapId });
    expect(again.status, "지운 뒤에는 다시 쓸 수 있음").toBe(201);
    expect((await first.b.patch(again.body.letterId, { content: "다시 쓴 편지", sigunguCode: REGION.마포구 })).status).toBe(204);
    expect((await first.b.seal(again.body.letterId)).status).toBe(200);
    const back = await adminPost(`/api/admin/maps/${map.milemapId}/letters/${first.letterId}/restore`);
    expect(back.text).toContain("되돌릴 수 없습니다");
    expect((await a.getMap(map.milemapId)).body.letterCount, "여전히 한 통").toBe(1);
  });
});
