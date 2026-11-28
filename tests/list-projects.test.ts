import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { N8nApiError, N8nClient } from "../src/client.ts";
import { createListProjectsTool } from "../src/tools/list-projects.ts";
import { makeFakeClient } from "./helpers.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const BASE = "https://n8n.example.com";

describe("n8n_list_projects", () => {
  let fake: FakeFetch;
  let client: N8nClient;

  beforeEach(() => {
    fake = makeFakeFetch();
    client = new N8nClient({ baseUrl: BASE, apiKey: "test-key" });
  });

  afterEach(() => fake.restore());

  it("GETs the projects page with encoded pagination and projects explicit fields", async () => {
    const data = [{
      id: "project-1", name: "Operations", type: "team", icon: { type: "emoji", value: "x" },
      description: "internal", customTelemetryTags: ["t"], creatorId: "user-1",
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
    }];
    fake.queue({ body: { data, nextCursor: "next-page" } });
    const result = await createListProjectsTool(() => client).execute("call-1", {
      limit: 250,
      cursor: "page+/= &?",
    });

    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe(`${BASE}/api/v1/projects`);
    expect([...url.searchParams]).toEqual([
      ["limit", "250"],
      ["cursor", "page+/= &?"],
    ]);
    expect(call.method).toBe("GET");
    expect(call.body).toBeNull();
    expect(call.headers["x-n8n-api-key"]).toBe("test-key");
    expect(result.details).toEqual({
      count: 1,
      nextCursor: "next-page",
      data: [{
        id: "project-1", name: "Operations", type: "team",
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
      }],
    });
  });

  it("omits optional query parameters and normalizes an empty final page", async () => {
    fake.queue({ body: { data: [] } });
    const result = await createListProjectsTool(() => client).execute("call-1", {});

    expect(fake.calls[0].url).toBe(`${BASE}/api/v1/projects`);
    expect(result.details).toEqual({ count: 0, nextCursor: null, data: [] });
  });

  it("supports calling the client method without params", async () => {
    const page = { data: [{ id: "project-1", name: "Personal", type: "personal" }] };
    fake.queue({ body: page });

    expect(await client.listProjects()).toEqual(page);
    expect(fake.calls[0].url).toBe(`${BASE}/api/v1/projects`);
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
  ])("maps HTTP %i to an access hint and redacts the error", async (status, reason) => {
    fake.queue({ status: Number(status), body: { message: "Denied test-key" } });
    const result = await createListProjectsTool(() => client).execute("call-1", {});

    expect(result.details).toMatchObject({ ok: false, action: "list_projects", reason });
    const hint = "hint" in result.details ? result.details.hint : undefined;
    expect(hint).toMatch(/owner or admin/);
    expect(hint).toMatch(/plan/);
    expect(JSON.stringify(result)).not.toContain("test-key");
    expect(fake.calls).toHaveLength(1);
  });

  it.each([404, 500])("propagates HTTP %i without disguising it as an access error", async (status) => {
    const error = new N8nApiError(status, "/api/v1/projects", "unavailable");
    const stub = makeFakeClient({ listProjects: vi.fn().mockRejectedValue(error) });

    await expect(createListProjectsTool(() => stub).execute("call-1", {})).rejects.toBe(error);
  });

  it("propagates non-API failures", async () => {
    const error = new Error("network unavailable");
    const stub = makeFakeClient({ listProjects: vi.fn().mockRejectedValue(error) });

    await expect(createListProjectsTool(() => stub).execute("call-1", {})).rejects.toBe(error);
  });
});
