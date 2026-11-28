import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../mcp-server.ts";
import { N8nClient, type N8nSourceControlDirection } from "../src/client.ts";
import { createSourceControlStatusTool } from "../src/tools/source-control-status.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const config = {
  baseUrl: "https://n8n.example.com",
  apiKeyInline: "fixture-only-value",
  apiKeyEnv: "N8N_API_KEY",
  enableEdit: false,
  enableCredentialsWrite: false,
  maxExecutionLogBytes: 65_536,
  requestTimeoutMs: 1000,
};
const row = {
  file: "workflows/wf-1.json",
  id: "wf-1",
  name: "Daily report",
  type: "workflow",
  status: "modified",
  location: "local",
};

describe("source control status through the public MCP entry point", () => {
  let fake: FakeFetch;
  let client: Client;
  let server: ReturnType<typeof buildServer>;

  beforeEach(async () => {
    fake = makeFakeFetch();
    server = buildServer(config);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "source-control-test", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });
  afterEach(async () => {
    await client.close();
    await server.close();
    fake.restore();
  });

  async function call(args: Record<string, unknown>) {
    const result = await client.callTool({ name: "n8n_source_control_status", arguments: args });
    expect(result.isError).not.toBe(true);
    return JSON.parse((result.content as Array<{ text: string }>)[0].text);
  }

  it("advertises a required direction enum and read-only hints", async () => {
    const tool = (await client.listTools()).tools.find((tool) => tool.name === "n8n_source_control_status");
    expect(tool?.inputSchema.required).toEqual(["direction"]);
    expect(tool?.inputSchema.properties?.direction).toMatchObject({ enum: ["push", "pull"] });
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(fake.calls).toHaveLength(0);
  });

  it.each(["push", "pull"])("previews %s with a single GET and allowlists metadata", async (direction) => {
    fake.queue({ body: { data: [{
      ...row,
      conflict: false,
      updatedAt: "2026-01-01T00:00:00Z",
      data: { secret: "must-stay-out" },
      owner: { projectName: "must-stay-out" },
      nodes: [{ parameters: { secret: "must-stay-out" } }],
    }] } });
    expect(await call({ direction })).toEqual({
      direction, count: 1, byStatus: { modified: 1 }, byType: { workflow: 1 },
      data: [row], truncated: false,
    });
    expect(fake.calls).toEqual([expect.objectContaining({
      url: `https://n8n.example.com/api/v1/source-control/status?direction=${direction}`,
      method: "GET", body: null,
      headers: expect.objectContaining({ "x-n8n-api-key": "fixture-only-value" }),
    })]);
  });

  it.each([0, 250, 251])("summarizes all %s rows and caps inline data at 250", async (count) => {
    const data = Array.from({ length: count }, (_, i) => ({
      ...row, id: `item-${i}`, type: i < 250 ? "workflow" : "credential",
      status: i < 250 ? "modified" : "new",
    }));
    fake.queue({ body: { data } });
    const result = await call({ direction: "pull" });
    expect(result).toEqual({
      direction: "pull", count,
      byStatus: count === 0 ? {} : count === 250 ? { modified: 250 } : { modified: 250, new: 1 },
      byType: count === 0 ? {} : count === 250 ? { workflow: 250 } : { workflow: 250, credential: 1 },
      data: data.slice(0, 250), truncated: count > 250,
    });
    expect(fake.calls).toHaveLength(1);
  });

  it.each([{}, { direction: "invalid" }, { direction: "PUSH" }, { direction: null }])(
    "rejects invalid MCP input %j before any request", async (args) => {
      const result = await client.callTool({ name: "n8n_source_control_status", arguments: args });
      expect(result.isError).toBe(true);
      expect(fake.calls).toHaveLength(0);
    },
  );

  it.each([
    [401, "unauthorized"], [403, "forbidden"], [404, "not_found"],
  ])("maps HTTP %s to an actionable refusal", async (status, reason) => {
    fake.queue({ status: Number(status), body: { message: "upstream-private-detail" } });
    const result = await call({ direction: "push" });
    expect(result).toMatchObject({ ok: false, direction: "push", reason, status });
    expect(result.hint).toContain("n8n >=2.39.0");
    expect(result.hint).toContain("Enterprise with environments enabled");
    expect(result.hint).toContain("sourceControl:read");
    expect(JSON.stringify(result)).not.toContain("upstream-private-detail");
    expect(fake.calls).toHaveLength(1);
  });

  it("keeps inherited-looking summary keys as data", async () => {
    fake.queue({ body: { data: [{ ...row, status: "__proto__", type: "constructor" }] } });
    const result = await call({ direction: "push" });
    expect(Object.keys(result.byStatus)).toEqual(["__proto__"]);
    expect(result.byStatus["__proto__"]).toBe(1);
    expect(result.byType.constructor).toBe(1);
  });

  it.each([undefined, "invalid", "push&direction=pull", 1])(
    "validates direct factory and client calls for %s before HTTP", async (direction) => {
      const n8n = new N8nClient({ baseUrl: config.baseUrl, apiKey: "fixture-only-value" });
      let requestedClient = false;
      const tool = createSourceControlStatusTool(() => { requestedClient = true; return n8n; });
      const result = await tool.execute("test", { direction });
      expect(result.details).toMatchObject({ ok: false, reason: "invalid_direction" });
      expect(requestedClient).toBe(false);
      await expect(n8n.getSourceControlStatus(direction as N8nSourceControlDirection))
        .rejects.toThrow('direction must be "push" or "pull"');
      expect(fake.calls).toHaveLength(0);
    },
  );
});
