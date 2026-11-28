import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { N8nClient } from "../src/client.ts";
import { createListWebhooksTool } from "../src/tools/list-webhooks.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const BASE = "https://n8n.example.com/n8n/";
let fake: FakeFetch;
let client: N8nClient;
beforeEach(() => { fake = makeFakeFetch(); client = new N8nClient({ baseUrl: BASE, apiKey: ["fixture", "api", "key"].join("-") }); });
afterEach(() => fake.restore());

describe("n8n_list_webhooks", () => {
  it("builds production and test webhook URLs and skips empty paths", async () => {
    fake.queue({ body: { data: [{ id: "wf-1", name: "Hooks", active: true }] } }, { body: {
      id: "wf-1", name: "Hooks", active: true, nodes: [
        { name: "Hook", type: "n8n-nodes-base.webhook", parameters: { path: "/orders", httpMethod: "patch" } },
        { name: "Default method", type: "n8n-nodes-base.webhook", parameters: { path: "default-method" } },
        { name: "No path", type: "n8n-nodes-base.webhook", parameters: {} },
        { name: "Form", type: "n8n-nodes-base.formTrigger", parameters: { path: "signup" } },
      ], connections: {},
    } });
    const res = (await createListWebhooksTool({ getClient: () => client, baseUrl: BASE }).execute("t", {})) as { details: Record<string, unknown> };
    expect(res.details.count).toBe(3);
    expect(res.details.webhooks).toMatchObject([
      { method: "PATCH", path: "/webhook/orders", triggerUrl: "https://n8n.example.com/n8n/webhook/orders", testTriggerUrl: "https://n8n.example.com/n8n/webhook-test/orders" },
      { method: "POST", path: "/webhook/default-method" },
      { method: "POST", path: "/form/signup", triggerUrl: "https://n8n.example.com/n8n/form/signup" },
    ]);
    expect(fake.calls[0]?.method).toBe("GET");
    expect(fake.calls[1]?.method).toBe("GET");
  });

  it("filters inactive workflows by default", async () => {
    fake.queue({ body: { data: [{ id: "wf-2", name: "Paused", active: false }] } }, { body: {
      id: "wf-2", name: "Paused", active: false, nodes: [{ name: "Hook", type: "n8n-nodes-base.webhook", parameters: { path: "paused" } }], connections: {},
    } });
    const res = (await createListWebhooksTool({ getClient: () => client, baseUrl: BASE }).execute("t", {})) as { details: Record<string, unknown> };
    expect(res.details.activeOnly).toBe(true);
    expect(res.details.webhooks).toHaveLength(0);
    expect(fake.calls[0]?.url).toBe(`${BASE}api/v1/workflows?active=true&limit=50`);
    expect(fake.calls[0]?.method).toBe("GET");
    expect(fake.calls[1]?.method).toBe("GET");
  });

  it("includes inactive workflows when activeOnly is false", async () => {
    fake.queue({ body: { data: [{ id: "wf-2", name: "Paused", active: false }] } }, { body: {
      id: "wf-2", name: "Paused", active: false, nodes: [{ name: "Hook", type: "n8n-nodes-base.webhook", parameters: { path: "paused" } }], connections: {},
    } });
    const res = (await createListWebhooksTool({ getClient: () => client, baseUrl: BASE }).execute("t", { activeOnly: false })) as { details: Record<string, unknown> };
    expect(res.details.activeOnly).toBe(false);
    expect(res.details.webhooks).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe(`${BASE}api/v1/workflows?limit=50`);
    expect(fake.calls[0]?.method).toBe("GET");
    expect(fake.calls[1]?.method).toBe("GET");
  });

  it("fetches a requested workflow directly and limits scans", async () => {
    fake.queue({ body: { id: "wf-3", name: "One", active: true, nodes: [], connections: {} } });
    const tool = createListWebhooksTool({ getClient: () => client, baseUrl: BASE });
    await tool.execute("t", { workflowId: "wf-3" });
    expect(fake.calls[0]?.url).toBe(`${BASE}api/v1/workflows/wf-3`);
    expect(fake.calls[0]?.method).toBe("GET");
    fake.restore(); fake = makeFakeFetch();
    fake.queue({ body: { data: [] } });
    await tool.execute("t", { limit: 7 });
    expect(fake.calls[0]?.url).toBe(`${BASE}api/v1/workflows?active=true&limit=7`);
    expect(fake.calls[0]?.method).toBe("GET");
  });
});
