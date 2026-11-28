import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { N8nClient } from "../src/client.ts";
import { createListWorkflowsTool } from "../src/tools/list-workflows.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const BASE = "https://n8n.example.com";
let fake: FakeFetch;
let client: N8nClient;
beforeEach(() => { fake = makeFakeFetch(); client = new N8nClient({ baseUrl: BASE, apiKey: ["fixture", "api", "key"].join("-") }); });
afterEach(() => fake.restore());

describe("n8n_list_workflows", () => {
  it("forwards API filters and applies case-insensitive name filtering", async () => {
    fake.queue({ body: { data: [
      { id: "wf-1", name: "Daily Orders", active: true, tags: [{ id: "t1", name: "ops" }], createdAt: "created", updatedAt: "updated" },
      { id: "wf-2", name: "Nightly Report", active: true, tags: [], createdAt: "created", updatedAt: "updated" },
    ], nextCursor: "next" } });
    const res = (await createListWorkflowsTool(() => client).execute("t", { active: true, tags: "ops", name: "ORDERS", limit: 5 })) as { details: Record<string, unknown> };
    expect(fake.calls[0]?.url).toBe(`${BASE}/api/v1/workflows?active=true&tags=ops&limit=5`);
    expect(fake.calls[0]?.method).toBe("GET");
    expect(res.details).toEqual({ count: 1, workflows: [{ id: "wf-1", name: "Daily Orders", active: true, archived: false, tags: ["ops"], updatedAt: "updated" }], nextCursor: "next" });
  });

  it("uses default limit and normalizes an absent cursor", async () => {
    fake.queue({ body: { data: [] } });
    const res = (await createListWorkflowsTool(() => client).execute("t", {})) as { details: Record<string, unknown> };
    expect(fake.calls[0]?.url).toBe(`${BASE}/api/v1/workflows?limit=100`);
    expect(fake.calls[0]?.method).toBe("GET");
    expect(res.details).toEqual({ count: 0, workflows: [], nextCursor: null });
  });

  it("returns no rows when the name does not match", async () => {
    fake.queue({ body: { data: [{ id: "wf-1", name: "Orders", active: false, createdAt: "", updatedAt: "" }] } });
    const res = (await createListWorkflowsTool(() => client).execute("t", { name: "billing" })) as { details: { workflows: unknown[]; count: number } };
    expect(res.details).toEqual({ count: 0, workflows: [], nextCursor: null });
    expect(fake.calls[0]?.method).toBe("GET");
  });
});
