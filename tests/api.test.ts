import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as drawRoute from "@/app/api/draw/route";
import * as eventRoute from "@/app/api/event/route";
import { CLOSES_AT, OPENS_AT, handleDraw, handleEvent } from "@/lib/event";
import type { EventState, Ticket } from "@/lib/types";

const post = (body: unknown, query = "") =>
  new Request(`http://localhost/api/draw${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const expectNoStore = (res: Response) => expect(res.headers.get("cache-control")).toBe("private, no-store");

describe("GET /api/event", () => {
  it("returns the public window, server clock, counts and tracks", async () => {
    const res = handleEvent({ now: OPENS_AT });
    expect(res.status).toBe(200);
    expectNoStore(res);
    const body = (await res.json()) as EventState;
    expect(body).toMatchObject({ mode: "live", phase: "open", opensAt: OPENS_AT, closesAt: CLOSES_AT, now: OPENS_AT, songCount: 27, blessingCount: 27 });
    expect(body.tracks).toHaveLength(27);
    expect(body.tracks[0]).toEqual({ title: "이루리", artist: "우주소녀", videoId: "2Q9G6R2hKIQ" });
  });

  it("reports waiting before the start and closed at the end", async () => {
    expect(((await handleEvent({ now: OPENS_AT - 1 }).json()) as EventState).phase).toBe("waiting");
    expect(((await handleEvent({ now: CLOSES_AT }).json()) as EventState).phase).toBe("closed");
  });
});

describe("POST /api/draw", () => {
  it("draws for a trimmed valid name", async () => {
    const res = await handleDraw(post({ name: " 다온 " }), { now: OPENS_AT });
    expect(res.status).toBe(200);
    expectNoStore(res);
    const ticket = (await res.json()) as Ticket;
    expect(ticket.name).toBe("다온");
    expect(Object.keys(ticket).sort()).toEqual(["blessing", "blessingIndex", "name", "song", "songIndex"]);
    expect(ticket.song.videoId).toMatch(/^[\w-]{11}$/);
  });

  it("rejects bad names and bad JSON with 400", async () => {
    for (const body of [{ name: "" }, { name: "   " }, { name: "양".repeat(25) }, { name: null }, { name: 15 }, {}, [], "not json", "", "null"]) {
      const res = await handleDraw(post(body), { now: OPENS_AT });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expectNoStore(res);
    }
    const empty = new Request("http://localhost/api/draw", { method: "POST" });
    expect((await handleDraw(empty, { now: OPENS_AT })).status).toBe(400);
    const huge = post({ name: "다온", pad: "x".repeat(5000) });
    expect((await handleDraw(huge, { now: OPENS_AT })).status).toBe(400);
  });

  it.each([
    ["2026-12-31T19:59:59.999+09:00", "waiting"],
    ["2026-12-31T20:00:00.000+09:00", "open"],
    ["2027-01-01T19:59:59.999+09:00", "open"],
    ["2027-01-01T20:00:00.000+09:00", "closed"],
  ])("enforces the public window at %s and always accepts 테스트", async (time, phase) => {
    const now = Date.parse(time);
    const test = await handleDraw(post({ name: " 테스트 ", hope: "love" }), { now });
    expect(test.status).toBe(200);
    expect(await test.json()).toMatchObject({ name: "테스트", hope: "love" });
    const res = await handleDraw(post({ name: "다온" }), { now });
    expect(res.status).toBe(phase === "open" ? 200 : 403);
    if (phase !== "open") expect(await res.json()).toMatchObject({ phase });
  });

  it("rejects lookalike names and client-supplied mode flags outside the window", async () => {
    for (const name of ["테스트양", "test", "다온"]) {
      const res = await handleDraw(post({ name, mode: "test", now: OPENS_AT }, "?mode=test&name=테스트"), { now: CLOSES_AT });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ phase: "closed" });
    }
  });

  it("excludes the previous picks on a 테스트 redraw even after closing", async () => {
    const res = await handleDraw(post({ name: "테스트" }, "?song=0&wish=0"), { now: CLOSES_AT, random: () => 0 });
    expect(await res.json()).toMatchObject({ songIndex: 1, blessingIndex: 1 });
  });

  it("ignores redraw hints in live mode", async () => {
    const seen: number[] = [];
    const random = (max: number) => {
      seen.push(max);
      return 0;
    };
    await handleDraw(post({ name: "다온" }, "?song=0&wish=16"), { now: OPENS_AT, random });
    expect(seen).toEqual([27, 27]);
  });

  it("returns a failure (not a ticket) when a pool is empty", async () => {
    const res = await handleDraw(post({ name: "다온" }), { now: OPENS_AT, songs: [] });
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty("song");
  });

  it("returns the only entry when a pool has one item", async () => {
    const one = [{ title: "곡", artist: "가수", videoId: "AAAAAAAAAAA" }];
    const res = await handleDraw(post({ name: "다온" }, "?song=0&wish=0"), { now: OPENS_AT, songs: one, blessings: ["덕담"] });
    const t = (await res.json()) as Ticket;
    expect([t.songIndex, t.blessingIndex, t.blessing]).toEqual([0, 0, "덕담"]);
  });
});

describe("route modules", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([undefined, "test", "live"])("uses the server clock regardless of old EVENT_MODE=%s", async (value) => {
    vi.stubEnv("EVENT_MODE", value);
    vi.setSystemTime(OPENS_AT - 1);
    expect((await drawRoute.POST(post({ name: "테스트" }))).status).toBe(200);
    expect(await eventRoute.GET().json()).toMatchObject({ mode: "live", phase: "waiting" });
    expect((await drawRoute.POST(post({ name: "다온" }))).status).toBe(403);
    vi.setSystemTime(OPENS_AT);
    expect((await drawRoute.POST(post({ name: "다온" }))).status).toBe(200);
    vi.setSystemTime(CLOSES_AT);
    expect((await drawRoute.POST(post({ name: "다온" }))).status).toBe(403);
    expect((await drawRoute.POST(post({ name: "테스트" }))).status).toBe(200);
  });

  it("answer other methods with 405 and an Allow header", async () => {
    const r1 = drawRoute.GET();
    expect(r1.status).toBe(405);
    expect(r1.headers.get("allow")).toBe("POST");
    expectNoStore(r1);
    const r2 = eventRoute.POST();
    expect(r2.status).toBe(405);
    expect(r2.headers.get("allow")).toBe("GET");
    expect((await handleDraw(new Request("http://localhost/api/draw"))).status).toBe(405);
  });
});

describe("POST /api/draw with a wish", () => {
  it("answers with a song and blessing that suit the chosen wish", async () => {
    const { hopes } = await import("@/data/hopes");
    for (const hope of hopes) {
      const res = await handleDraw(post({ name: "다온", hope: hope.key }), { now: OPENS_AT });
      expect(res.status).toBe(200);
      const t = (await res.json()) as Ticket;
      expect(t.hope).toBe(hope.key);
      expect(hope.songs).toContain(t.songIndex);
      expect(hope.blessings).toContain(t.blessingIndex);
    }
  });

  it("rejects an unknown wish, and still works without one", async () => {
    for (const hope of ["money", 3, "", true]) {
      expect((await handleDraw(post({ name: "다온", hope }), { now: OPENS_AT })).status, String(hope)).toBe(400);
    }
    const res = await handleDraw(post({ name: "다온" }), { now: OPENS_AT });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty("hope");
  });
});
