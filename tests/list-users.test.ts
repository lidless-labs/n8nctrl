import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../mcp-server.ts";
import n8nPlugin from "../index.ts";
import { N8nClient } from "../src/client.ts";
import { createListUsersTool } from "../src/tools/list-users.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const config = {
  baseUrl: "https://n8n.example.com",
  apiKeyInline: "test-users-key",
  apiKeyEnv: "N8N_API_KEY",
  enableEdit: false,
  enableCredentialsWrite: false,
  maxExecutionLogBytes: 65_536,
  requestTimeoutMs: 1_000,
};
const user = {
  id: "user-1",
  email: "user@example.com",
  firstName: "Test",
  lastName: "User",
  isPending: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
};

function makeClient() {
  return new N8nClient({ baseUrl: config.baseUrl, apiKey: config.apiKeyInline });
}

async function connect() {
  const server = buildServer(config);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "users-test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

async function call(params: Record<string, unknown>) {
  const session = await connect();
  try {
    const result = await session.client.callTool({ name: "n8n_list_users", arguments: params });
    const content = result.content as Array<{ type: string; text: string }>;
    return { result, details: result.isError ? undefined : JSON.parse(content[0].text) };
  } finally {
    await session.close();
  }
}

describe("n8n_list_users through public entry points", () => {
  let fake: FakeFetch;
  beforeEach(() => { fake = makeFakeFetch(); });
  afterEach(() => { fake.restore(); });

  it("lists users with only allowed fields and forwards all query options", async () => {
    fake.queue({ body: {
      data: [{ ...user, role: "global:owner", apiKey: "fixture-secret", password: "fixture-password", mfaEnabled: true, settings: { secret: "fixture-setting" } }],
      nextCursor: "page-2",
    } });
    const { result, details } = await call({ limit: 250, cursor: "page+1/=", includeRole: true, projectId: "project-1_test" });
    expect(result.isError).not.toBe(true);
    expect(details).toEqual({ count: 1, nextCursor: "page-2", data: [{ ...user, role: "global:owner" }] });
    expect(JSON.stringify(result)).not.toMatch(/fixture-secret|fixture-password|fixture-setting|mfaEnabled/);
    expect(fake.calls).toHaveLength(1);
    const request = fake.calls[0];
    const url = new URL(request.url);
    expect(url.origin + url.pathname).toBe("https://n8n.example.com/api/v1/users");
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: "250", cursor: "page+1/=", includeRole: "true", projectId: "project-1_test" });
    expect(request.method).toBe("GET");
    expect(request.body).toBeNull();
  });

  it("omits unspecified query options and absent role, preserving null fields", async () => {
    const pending = { ...user, email: null, firstName: null, lastName: null, isPending: true };
    fake.queue({ body: { data: [pending] } });
    const { details } = await call({});
    expect(details).toEqual({ count: 1, nextCursor: null, data: [pending] });
    expect(details.data[0]).not.toHaveProperty("role");
    expect(fake.calls[0].url).toBe("https://n8n.example.com/api/v1/users");
  });

  it("forwards explicit includeRole false and normalizes a null cursor", async () => {
    fake.queue({ body: { data: [], nextCursor: null } });
    expect((await call({ includeRole: false })).details).toEqual({ count: 0, nextCursor: null, data: [] });
    expect(new URL(fake.calls[0].url).searchParams.get("includeRole")).toBe("false");
  });

  it.each([401, 403])("returns an instance-owner hint on HTTP %s and redacts the configured API key", async (status) => {
    fake.queue({ status, body: { message: `Denied ${config.apiKeyInline}` } });
    const { details, result } = await call({});
    expect(details).toMatchObject({ ok: false, action: "list_users", reason: status === 401 ? "unauthorized" : "forbidden" });
    expect(details.hint).toMatch(/instance owner/i);
    expect(JSON.stringify(result)).not.toContain(config.apiKeyInline);
    expect(fake.calls).toHaveLength(1);
  });

  it("returns a structured result when the project id does not exist", async () => {
    fake.queue({ status: 404, body: { message: "The given projectId does not exist" } });
    const { details } = await call({ projectId: "project-old" });
    expect(details).toMatchObject({ ok: false, action: "list_users", reason: "project_not_found" });
    expect(details.hint).toMatch(/projectId/);
    expect(fake.calls).toHaveLength(1);
  });

  it.each([0, 251, 1.5, "10"])("rejects invalid limit %s before fetching", async (limit) => {
    expect((await call({ limit })).result.isError).toBe(true);
    expect(fake.calls).toHaveLength(0);
  });

  it("requires a boolean includeRole at the MCP boundary", async () => {
    expect((await call({ includeRole: "false" })).result.isError).toBe(true);
    expect(fake.calls).toHaveLength(0);
  });

  it.each(["", "../other", "project/1", "project?all=true"])("validates project id %j before fetching", async (projectId) => {
    const { result } = await call({ projectId });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Invalid project id");
    expect(fake.calls).toHaveLength(0);
  });

  it("registers and executes the read tool through the OpenClaw plugin with writes disabled", async () => {
    let registered: ReturnType<typeof createListUsersTool> | undefined;
    n8nPlugin.register?.({
      registrationMode: "full",
      pluginConfig: { ...config, apiKey: config.apiKeyInline },
      registerTool: (tool: ReturnType<typeof createListUsersTool>) => {
        if (tool.name === "n8n_list_users") registered = tool;
      },
    } as never);
    expect(registered).toBeDefined();
    fake.queue({ body: { data: [{ ...user, apiKey: "fixture-secret" }] } });
    const result = await registered!.execute("plugin-call", { includeRole: false });
    expect(result.details).toEqual({ count: 1, nextCursor: null, data: [user] });
    expect(new URL(fake.calls[0].url).searchParams.get("includeRole")).toBe("false");
  });

  it("leaves non-authorization API errors to the caller", async () => {
    fake.queue({ status: 500, body: { message: "fixture failure" } });
    await expect(createListUsersTool(makeClient).execute("call", {})).rejects.toThrow(/500/);
  });

  it("validates project ids for direct client calls too", async () => {
    await expect(makeClient().listUsers({ projectId: "../other" })).rejects.toThrow("Invalid project id");
    expect(fake.calls).toHaveLength(0);
  });
});
