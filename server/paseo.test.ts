import { describe, expect, test } from "bun:test";
import { PaseoService, paseoOrigin } from "./paseo.ts";

describe("paseoOrigin", () => {
  test("defaults to Paseo's local daemon", () => expect(paseoOrigin(undefined)?.href).toBe("http://127.0.0.1:6767/"));
  test("an empty value turns it off", () => expect(paseoOrigin("")).toBeNull());
  test("keeps only the origin", () => expect(paseoOrigin("http://127.0.0.1:7000/x?y=1#z")?.href).toBe("http://127.0.0.1:7000/"));
  test("refuses credentials and other schemes", () => {
    expect(paseoOrigin("http://user:pw@127.0.0.1:6767")).toBeNull();
    expect(paseoOrigin("file:///etc/passwd")).toBeNull();
    expect(paseoOrigin("not a url")).toBeNull();
  });
});

describe("PaseoService", () => {
  test("online when the daemon answers", async () => {
    const service = new PaseoService({ url: "http://127.0.0.1:6767", fetch: async () => new Response("ok") });
    expect(await service.snapshot()).toEqual({ version: 1, state: "online", openUrl: "http://127.0.0.1:6767/" });
  });
  test("offline when it does not", async () => {
    const service = new PaseoService({ fetch: async () => { throw new Error("refused"); } });
    expect(await service.snapshot()).toEqual({ version: 1, state: "offline", openUrl: "http://127.0.0.1:6767/" });
  });
  test("not configured never fetches", async () => {
    let called = false;
    const service = new PaseoService({ url: "", fetch: async () => { called = true; return new Response(); } });
    expect((await service.snapshot()).state).toBe("not_configured");
    expect(called).toBe(false);
  });
  test("only GET", async () => {
    const response = await new PaseoService({ url: "" }).handle(new Request("http://x/api/paseo", { method: "POST" }));
    expect(response.status).toBe(405);
  });
});
