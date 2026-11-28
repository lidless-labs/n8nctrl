import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { N8nClient } from "../src/client.ts";
import { createListExecutionsTool } from "../src/tools/list-executions.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const BASE = "https://n8n.example.com";
let fake: FakeFetch;
let client: N8nClient;
beforeEach(() => { fake = makeFakeFetch(); client = new N8nClient({ baseUrl: BASE, apiKey: ["fixture", "api", "key"].join("-") }); });
afterEach(() => fake.restore());

describe("n8n_list_executions", () => {
  it("forwards status and workflow filters and enriches rows with workflow names", async () => {
    fake.queue({ body: { data: [{ id: "e-1", workflowId: "wf-1", finished: true, mode: "trigger", status: "error", startedAt: "2026-01-01" }] } },
      { body: { data: [{ id: "wf-1", name: "Orders", active: true, createdAt: "", updatedAt: "" }] } });
    const res = (await createListExecutionsTool(() => client).execute("t", { status: "error", workflowId: "wf-1", limit: 8 })) as { details: { count: number; executions: Array<Record<string, unknown>> } };
    expect(fake.calls.map((call) => call.url)).toEqual([
      `${BASE}/api/v1/executions?workflowId=wf-1&status=error&limit=8`, `${BASE}/api/v1/workflows?limit=250`,
    ]);
    expect(fake.calls.map((call) => call.method)).toEqual(["GET", "GET"]);
    expect(res.details).toMatchObject({ count: 1, executions: [{ id: "e-1", workflowId: "wf-1", workflowName: "Orders", status: "error" }] });
  });

  it("normalizes empty results and missing cursors", async () => {
    fake.queue({ body: { data: [] } }, { body: { data: [] } });
    const res = (await createListExecutionsTool(() => client).execute("t", {})) as { details: Record<string, unknown> };
    expect(res.details).toEqual({ count: 0, executions: [], nextCursor: null });
    expect(fake.calls.map((call) => call.method)).toEqual(["GET", "GET"]);
  });

  it("keeps execution rows when workflow-name lookup fails", async () => {
    fake.queue({ body: { data: [{ id: "e-2", workflowId: "wf-unknown", finished: false, mode: "manual" }] } }, { status: 500, body: { message: "unavailable" } });
    const res = (await createListExecutionsTool(() => client).execute("t", {})) as { details: { executions: Array<Record<string, unknown>> } };
    expect(res.details.executions).toMatchObject([{ id: "e-2", workflowId: "wf-unknown", workflowName: null, status: "running" }]);
    expect(fake.calls.map((call) => call.method)).toEqual(["GET", "GET"]);
  });
});
