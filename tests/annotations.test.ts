import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { assertNoDrift, assertToolAnnotations, type ToolAnnotations } from "@lidless-labs/effect-operator-kit";
import { buildServer, type ServerOptions } from "../mcp-server.ts";
import type { N8nPluginConfig } from "../src/config.ts";
import { TOOL_TIERS } from "../src/tools/annotations.ts";
import { jsonToolResult } from "../src/tools/result.ts";

function config(overrides: Partial<N8nPluginConfig> = {}): N8nPluginConfig {
  return {
    baseUrl: "https://n8n.example.com",
    apiKeyInline: "test-key",
    apiKeyEnv: "N8N_API_KEY",
    enableEdit: false,
    enableCredentialsWrite: false,
    maxExecutionLogBytes: 65_536,
    requestTimeoutMs: 15_000,
    ...overrides,
  };
}

async function listed(overrides: Partial<N8nPluginConfig>) {
  const server = buildServer(config(overrides));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "annotations-test", version: "0.0.0" });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    return new Map(tools.map(({ name, annotations }) => [name, annotations]));
  } finally {
    await client.close();
    await server.close();
  }
}

describe("tool annotations on tools/list", () => {
  let full: Map<string, ToolAnnotations | undefined>;

  beforeAll(async () => {
    full = await listed({ enableEdit: true, enableCredentialsWrite: true });
  });

  it("classifies exactly the registered tools with explicit hints", () => {
    assertNoDrift(full.keys(), TOOL_TIERS);
    assertToolAnnotations(full);
    expect(full.size).toBe(43);
  });

  it("requires approval for destructive tools", () => {
    const destructiveNames = [...full]
      .filter(([, annotations]) => annotations?.destructiveHint === true)
      .map(([name]) => name)
      .sort();

    expect(destructiveNames).toEqual([
      "n8n_activate",
      "n8n_archive_workflow",
      "n8n_cancel_execution",
      "n8n_create_credential",
      "n8n_deactivate",
      "n8n_delete_credential",
      "n8n_delete_execution",
      "n8n_delete_executions",
      "n8n_delete_tag",
      "n8n_delete_workflow",
      "n8n_pin_node_data",
      "n8n_retry_execution",
      "n8n_retry_executions",
      "n8n_save_workflow",
      "n8n_trigger",
      "n8n_unarchive_workflow",
      "n8n_unpin_node_data",
    ]);
  });

  it.each([
    ["n8n_create_workflow", false],
    ["n8n_create_tag", false],
    ["n8n_set_workflow_tags", true],
    ["n8n_scaffold_browser_bridge_node", false],
  ])("publishes %s as non-destructive", (name, idempotentHint) => {
    expect(full.get(name)).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint,
    });
  });

  it("marks trigger open-world", () => {
    expect(full.get("n8n_trigger")?.openWorldHint).toBe(true);
  });

  it("registers reads and the local scaffold when editing is disabled", async () => {
    const editDisabled = await listed({ enableEdit: false, enableCredentialsWrite: true });
    expect(editDisabled.size).toBe(23);
    expect(editDisabled.has("n8n_scaffold_browser_bridge_node")).toBe(true);
    for (const [name, annotations] of editDisabled) {
      expect(annotations?.readOnlyHint, name).toBe(name !== "n8n_scaffold_browser_bridge_node");
      expect(annotations?.destructiveHint, name).toBe(false);
    }
  });

  it("requires the separate credential write gate", async () => {
    const editOnly = await listed({ enableEdit: true });
    expect([...full.keys()].filter((name) => !editOnly.has(name)).sort()).toEqual([
      "n8n_create_credential",
      "n8n_delete_credential",
    ]);
  });
});

describe("jsonToolResult", () => {
  it("returns content and the repo-owned details, uncapped", () => {
    expect(jsonToolResult({ a: 1 })).toEqual({
      content: [{ type: "text", text: JSON.stringify({ a: 1 }, null, 2) }],
      details: { a: 1 },
    });
    expect(jsonToolResult({ rows: "x".repeat(200_000) }).content[0]!.text).not.toContain("[truncated");
  });
});

describe("MCP boundary byte cap", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function call(name: string, args: Record<string, unknown>, options: ServerOptions = {}) {
    const server = buildServer(config(), options);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "cap-test", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      return await client.callTool({ name, arguments: args });
    } finally {
      await client.close();
      await server.close();
    }
  }

  it("forwards the truncation flag for an oversize success result", async () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ id: String(i), name: "é".repeat(400), active: false }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: rows }), { status: 200, headers: { "content-type": "application/json" } })));
    const result = await call("n8n_list_workflows", { limit: 250 });
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(90_000);
    expect(JSON.stringify(result.content)).toContain("[truncated: output was");
    expect(result.structuredContent).toMatchObject({ truncated: true, maxBytes: 90_000 });
  });

  it("forwards the truncation flag for an oversize error and leaves a short error flag-free", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("x".repeat(200_000)); }));
    const big = await call("n8n_list_workflows", {});
    expect(big.isError).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(big), "utf8")).toBeLessThanOrEqual(90_000);
    expect(big.structuredContent).toMatchObject({ truncated: true });

    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("boom"); }));
    const small = await call("n8n_list_workflows", {});
    expect(small.isError).toBe(true);
    expect(small).not.toHaveProperty("structuredContent");
  });

  it("redacts a secret before the cap, so the cut cannot leave a recognizable fragment", async () => {
    const token = "tok_" + "k".repeat(28);
    const total = 100_000;
    const serve = (name: string) =>
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "1", name, active: false }] }), { status: 200, headers: { "content-type": "application/json" } })));
    const textOf = (result: Awaited<ReturnType<typeof call>>) => (result.content as Array<{ text: string }>)[0]!.text;

    // Find where the cap cuts the text, then straddle that cut with the token.
    serve("x".repeat(total));
    const probe = textOf(await call("n8n_list_workflows", {}));
    const cut = probe.indexOf("[truncated");
    const nameStart = probe.indexOf("xxxxxxxx");
    expect(cut).toBeGreaterThan(nameStart);
    const before = cut - nameStart - 16;
    const name = "x".repeat(before) + token + "x".repeat(total - before - token.length);

    serve(name);
    const unredacted = textOf(await call("n8n_list_workflows", {}));
    expect(unredacted).toContain(token.slice(0, 12)); // the cut really splits the token
    expect(unredacted).not.toContain(token);

    const redacted = textOf(await call("n8n_list_workflows", {}, { redact: (text) => text.split(token).join("[redacted]") }));
    expect(redacted).not.toContain(token.slice(0, 12));
    expect(redacted).toContain("[redacted]");
  });
});
