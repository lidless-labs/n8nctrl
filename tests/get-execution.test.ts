import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { N8nClient } from "../src/client.ts";
import { createGetExecutionTool } from "../src/tools/get-execution.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const BASE = "https://n8n.example.com";
let fake: FakeFetch;
let client: N8nClient;
beforeEach(() => { fake = makeFakeFetch(); client = new N8nClient({ baseUrl: BASE, apiKey: ["fixture", "api", "key"].join("-") }); });
afterEach(() => fake.restore());
const tool = (maxLogBytes = 1024) => createGetExecutionTool({ getClient: () => client, maxLogBytes });

describe("n8n_get_execution", () => {
  it("returns execution summary and requests data while hiding run data by default", async () => {
    fake.queue({ body: { id: "9", workflowId: "wf-1", workflowData: { name: "Flow" }, finished: true, mode: "trigger", status: "success", data: { resultData: { lastNodeExecuted: "Done", runData: { Done: [] } } } } });
    const res = (await tool().execute("t", { id: "9" })) as { details: Record<string, unknown> };
    expect(res.details).toMatchObject({ id: "9", workflowId: "wf-1", workflowName: "Flow", status: "success", lastNodeExecuted: "Done" });
    expect(res.details).not.toHaveProperty("runData");
    expect(fake.calls[0]?.url).toBe(`${BASE}/api/v1/executions/9?includeData=true`);
    expect(fake.calls[0]?.method).toBe("GET");
  });

  it("includes run data below the configured byte cap", async () => {
    const runData = { Node: [{ result: "short" }] };
    fake.queue({ body: { id: "9", workflowId: "wf-1", finished: false, mode: "manual", data: { resultData: { runData } } } });
    const res = (await tool(1024).execute("t", { id: "9", includeRunData: true })) as { details: Record<string, unknown> };
    expect(res.details.runData).toEqual(runData);
    expect(res.details.runData).not.toHaveProperty("_truncated");
    expect(fake.calls[0]?.method).toBe("GET");
  });

  it("returns run data whole when its serialized size equals the byte cap", async () => {
    const runData = { Node: [{ result: "exact" }] };
    const maxLogBytes = Buffer.byteLength(JSON.stringify(runData));
    fake.queue({ body: { id: "9", workflowId: "wf-1", finished: true, mode: "manual", data: { resultData: { runData } } } });
    const res = (await tool(maxLogBytes).execute("t", { id: "9", includeRunData: true })) as { details: Record<string, unknown> };
    expect(res.details.runData).toEqual(runData);
    expect(res.details.runData).not.toHaveProperty("_truncated");
    expect(fake.calls[0]?.method).toBe("GET");
  });

  it("truncates oversized run data and reports the serialized byte size", async () => {
    const runData = { Node: [{ result: "x".repeat(100) }] };
    fake.queue({ body: { id: "9", workflowId: "wf-1", finished: true, mode: "manual", data: { resultData: { runData } } } });
    const res = (await tool(24).execute("t", { id: "9", includeRunData: true })) as { details: Record<string, unknown> };
    const truncated = res.details.runData as { _truncated: boolean; _hint: string; _tail: string };
    expect(truncated._truncated).toBe(true);
    expect(truncated._hint).toContain(`actual ${Buffer.byteLength(JSON.stringify(runData))}`);
    expect(truncated._tail).toBe(JSON.stringify(runData).slice(-24));
    expect(fake.calls[0]?.method).toBe("GET");
  });

  it("surfaces the not-found path without upstream response details", async () => {
    const upstreamText = "fixture upstream execution response";
    fake.queue({ status: 404, body: { message: upstreamText } });
    const error = await tool().execute("t", { id: "404" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("n8n execution read failed; upstream details suppressed to protect execution secrets");
    expect((error as Error).message).not.toContain(upstreamText);
    expect(fake.calls[0]?.url).toBe(`${BASE}/api/v1/executions/404?includeData=true`);
    expect(fake.calls[0]?.method).toBe("GET");
  });
});
