import type { Page, Route } from "@playwright/test";
import { Actor } from "./api";
import { sql } from "./infra";

/** 마일맵의 편지들(DB) */
export function lettersOfMap(milemapId: string): { id: number; status: string; senderId: string; nickname: string; hidden: boolean }[] {
  return sql(
    `select l.letter_id, l.status, l.sender_id, l.sender_nickname, (l.hidden_at is not null) from letters l join maps m on m.map_id = l.map_id where m.public_id = '${milemapId}' order by l.letter_id`,
  ).map((l) => {
    const [id, status, senderId, nickname, hidden] = l.split("|");
    return { id: Number(id), status, senderId, nickname, hidden: hidden === "t" };
  });
}

/** 사용자가 쓴 편지 수(DB) */
export function letterCountOfUser(userId: string): number {
  return Number(sql(`select count(*) from letters where sender_id = ${Number(userId)}`)[0]);
}

/** 편지 숨기기(숨기기 API 가 없어 DB 로) */
export function hideLetter(letterId: number) {
  sql(`update letters set hidden_at = now() where letter_id = ${letterId}`);
}

/** 이 브라우저의 세션 쿠키 값 */
export async function browserSession(page: Page): Promise<string | undefined> {
  return (await page.context().cookies()).find((c) => c.name === "session")?.value;
}

/** 브라우저와 쿠키를 같이 쓰는 사용자 */
export const asBrowser = (page: Page) => new Actor(page.request, "browser");

/**
 * PATCH /api/letters/* 응답 붙잡기: 요청은 서버로 보내고(서버엔 반영), 브라우저에 응답을 주는 건 release() 때까지 미뤄요.
 * match 로 붙잡을 요청을 고르고, 나머지는 그대로 통과해요
 */
export async function holdPatchResponse(page: Page, match: (body: any) => boolean) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let held = false;
  let reached!: () => void;
  const reachedP = new Promise<void>((r) => (reached = r));
  await page.route("**/api/letters/*", async (route: Route) => {
    const req = route.request();
    if (req.method() !== "PATCH") return route.fallback();
    let body: any = null;
    try {
      body = req.postDataJSON();
    } catch {
      /* 본문 없음 */
    }
    if (held || !match(body)) return route.fallback();
    held = true;
    const res = await route.fetch();
    reached();
    await released;
    await route.fulfill({ response: res });
  });
  return { release, reached: reachedP };
}

/** 캔버스에 쓴 글자 기록(스토리 카드 내용 확인용). window.__texts */
export async function recordCanvasText(page: Page) {
  await page.addInitScript(() => {
    (window as any).__texts = [];
    const orig = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text: string, ...rest: any[]) {
      (window as any).__texts.push(String(text));
      return (orig as any).call(this, text, ...rest);
    };
  });
}
export const canvasTexts = (page: Page) => page.evaluate(() => (window as any).__texts as string[]);

/** 파일 공유(navigator.share)를 흉내: canShare=true, share 는 호출을 기록하고 mode 에 따라 취소(AbortError) 또는 성공 */
export async function fakeWebShare(page: Page, mode: "cancel" | "ok" | "unsupported") {
  await page.addInitScript((m) => {
    (window as any).__shares = [];
    if (m === "unsupported") {
      Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true });
      Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
      return;
    }
    Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: (data: any) => {
        (window as any).__shares.push({ files: (data?.files ?? []).map((f: File) => ({ name: f.name, type: f.type })), url: data?.url ?? null, text: data?.text ?? null });
        return m === "cancel" ? Promise.reject(new DOMException("cancel", "AbortError")) : Promise.resolve();
      },
    });
  }, mode);
}
export const shares = (page: Page) => page.evaluate(() => (window as any).__shares as { files: { name: string; type: string }[]; url: string | null }[]);

/** 클립보드에 쓴 값 기록(실제 클립보드 권한 없이). block: clipboard API 막기 / 대체(execCommand)도 막기 */
export async function fakeClipboard(page: Page, block: "none" | "api" | "all") {
  await page.addInitScript((b) => {
    (window as any).__clip = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (t: string) => {
          if (b !== "none") return Promise.reject(new DOMException("blocked", "NotAllowedError"));
          (window as any).__clip.push(t);
          return Promise.resolve();
        },
        readText: () => Promise.resolve((window as any).__clip.at(-1) ?? ""),
      },
    });
    const origExec = document.execCommand.bind(document);
    document.execCommand = ((cmd: string, ...rest: any[]) => {
      if (cmd === "copy") {
        if (b === "all") return false;
        const el = document.activeElement as HTMLTextAreaElement | null;
        (window as any).__clip.push(el?.value ?? "");
        return true;
      }
      return (origExec as any)(cmd, ...rest);
    }) as any;
  }, block);
}
export const clipboard = (page: Page) => page.evaluate(() => (window as any).__clip as string[]);
