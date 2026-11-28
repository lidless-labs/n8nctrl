import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { N8nClient } from "../src/client.ts";
import { createGetWorkflowTool } from "../src/tools/get-workflow.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const BASE = "https://n8n.example.com";
let fake: FakeFetch;
let client: N8nClient;
beforeEach(() => { fake = makeFakeFetch(); client = new N8nClient({ baseUrl: BASE, apiKey: ["fixture", "api", "key"].join("-") }); });
afterEach(() => fake.restore());

describe("n8n_get_workflow", () => {
  it("returns workflow metadata and node type counts without the definition by default", async () => {
    fake.queue({ body: { id: "wf-1", name: "Orders", active: true, tags: [{ id: "t1", name: "ops" }], createdAt: "created", updatedAt: "updated", nodes: [
      { name: "Start", type: "n8n-nodes-base.webhook" }, { name: "End", type: "n8n-nodes-base.code" }, { name: "Other", type: "n8n-nodes-base.code" },
    ], connections: {} } });
    const res = (await createGetWorkflowTool(() => client).execute("t", { id: "wf-1" })) as { details: Record<string, unknown> };
    expect(res.details).toMatchObject({ id: "wf-1", name: "Orders", active: true, tags: ["ops"], nodeCount: 3,
      nodeTypes: { "n8n-nodes-base.webhook": 1, "n8n-nodes-base.code": 2 } });
    expect(res.details).not.toHaveProperty("definition");
    expect(fake.calls[0]?.url).toBe(`${BASE}/api/v1/workflows/wf-1`);
    expect(fake.calls[0]?.method).toBe("GET");
  });

  it("includes the definition when requested", async () => {
    const nodes = [{ name: "Start", type: "n8n-nodes-base.manualTrigger", parameters: {} }];
    const connections = { Start: { main: [] } };
    fake.queue({ body: { id: "wf-2", name: "Full", active: false, tags: [], createdAt: "created", updatedAt: "updated", nodes, connections, settings: { timezone: "UTC" } } });
    const res = (await createGetWorkflowTool(() => client).execute("t", { id: "wf-2", includeDefinition: true })) as { details: Record<string, unknown> };
    expect(res.details).toMatchObject({ archived: false, definition: { nodes, connections, settings: { timezone: "UTC" }, staticData: null, pinData: null } });
    expect(fake.calls[0]?.method).toBe("GET");
  });

  it("suppresses upstream details on the not-found path", async () => {
    const upstreamText = "fixture upstream workflow response";
    fake.queue({ status: 404, body: { message: upstreamText } });
    const error = await createGetWorkflowTool(() => client).execute("t", { id: "404" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("n8n workflow read failed; upstream details suppressed to protect workflow secrets");
    expect((error as Error).message).not.toContain(upstreamText);
    expect(fake.calls[0]?.url).toBe(`${BASE}/api/v1/workflows/404`);
    expect(fake.calls[0]?.method).toBe("GET");
  });
});
