import { describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { buildServer } from "../mcp-server.ts";
import n8nPlugin from "../index.ts";
import type { N8nPluginConfig } from "../src/config.ts";
import { createExecutionStatsTool } from "../src/tools/execution-stats.ts";
import { createGetWorkflowTool } from "../src/tools/get-workflow.ts";
import { createListCredentialsTool } from "../src/tools/list-credentials.ts";
import { createListUsersTool } from "../src/tools/list-users.ts";
import { createListTagsTool } from "../src/tools/list-tags.ts";
import { createListProjectsTool } from "../src/tools/list-projects.ts";
import { createListWorkflowsTool } from "../src/tools/list-workflows.ts";
import { makeFakeClient } from "./helpers.ts";

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  details: Record<string, unknown>;
};

async function execute(
  tool: { execute: (toolCallId: string, rawParams: Record<string, unknown>) => Promise<unknown> },
  params: Record<string, unknown>,
): Promise<ToolResult> {
  return (await tool.execute("golden-call", params)) as ToolResult;
}

function baseConfig(overrides: Partial<N8nPluginConfig> = {}): N8nPluginConfig {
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

function registeredToolNames(server: McpServer): string[] {
  const tools = (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
  return Object.keys(tools).sort();
}

function registeredToolParameterNames(server: McpServer, toolName: string): string[] {
  const tools = (server as unknown as {
    _registeredTools: Record<string, { inputSchema?: { shape?: Record<string, unknown> } }>;
  })._registeredTools;
  const schema = tools[toolName]?.inputSchema;
  expect(schema, `${toolName} should be registered`).toBeDefined();
  return schema?.shape ? Object.keys(schema.shape) : [];
}

function pluginToolParameters(
  config: N8nPluginConfig,
  toolName: string,
): Record<string, unknown> {
  let parameters: Record<string, unknown> | undefined;
  n8nPlugin.register?.({
    registrationMode: "full",
    pluginConfig: {
      baseUrl: config.baseUrl,
      apiKey: config.apiKeyInline,
      apiKeyEnv: config.apiKeyEnv,
      enableEdit: config.enableEdit,
      enableCredentialsWrite: config.enableCredentialsWrite,
      maxExecutionLogBytes: config.maxExecutionLogBytes,
      requestTimeoutMs: config.requestTimeoutMs,
      backupDir: config.backupDir,
    },
    registerTool: (tool: { name: string; parameters?: { properties?: Record<string, unknown> } }) => {
      if (tool.name === toolName) {
        parameters = tool.parameters?.properties;
      }
    },
  } as never);
  expect(parameters, `${toolName} should be registered`).toBeDefined();
  return parameters ?? {};
}

function pluginRegisteredToolNames(config: N8nPluginConfig): string[] {
  const names: string[] = [];
  n8nPlugin.register?.({
    registrationMode: "full",
    pluginConfig: {
      baseUrl: config.baseUrl,
      apiKey: config.apiKeyInline,
      apiKeyEnv: config.apiKeyEnv,
      enableEdit: config.enableEdit,
      enableCredentialsWrite: config.enableCredentialsWrite,
      maxExecutionLogBytes: config.maxExecutionLogBytes,
      requestTimeoutMs: config.requestTimeoutMs,
      backupDir: config.backupDir,
    },
    registerTool: (tool: { name: string }) => {
      names.push(tool.name);
    },
  } as never);
  return names.sort();
}

function expectDetailsField(result: ToolResult, expected: Record<string, unknown>): void {
  expect(result).toHaveProperty("details");
  expect(result.details).toMatchObject(expected);
  expect(result.content).toEqual([
    { type: "text", text: JSON.stringify(result.details, null, 2) },
  ]);
}

describe("golden result details contracts", () => {
  it("keeps details on representative tool results that currently expose details", async () => {
    const client = makeFakeClient({
      listWorkflows: vi.fn().mockResolvedValue({
        data: [
          {
            id: "wf-1",
            name: "Nightly sync",
            active: true,
            tags: [{ id: "tag-1", name: "prod" }],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-02T00:00:00.000Z",
          },
        ],
        nextCursor: "wf-next",
      }),
      getWorkflow: vi.fn().mockResolvedValue({
        id: "wf-1",
        name: "Nightly sync",
        active: true,
        tags: [{ id: "tag-1", name: "prod" }],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        nodes: [{ name: "Webhook", type: "n8n-nodes-base.webhook" }],
        connections: {},
        settings: {},
      }),
      listTags: vi.fn().mockResolvedValue({
        data: [{ id: "tag-1", name: "prod" }],
        nextCursor: "tag-next",
      }),
      listProjects: vi.fn().mockResolvedValue({
        data: [{ id: "project-1", name: "Operations", type: "team" }],
        nextCursor: "project-next",
      }),
      listCredentials: vi.fn().mockResolvedValue({
        data: [{ id: "cred-1", name: "GitHub", type: "githubApi" }],
        nextCursor: "cred-next",
      }),
      listUsers: vi.fn().mockResolvedValue({
        data: [{ id: "user-1", email: "user@example.com", apiKey: "fixture-secret" }],
        nextCursor: "user-next",
      }),
      listExecutions: vi.fn().mockResolvedValue({
        data: [
          {
            id: "ex-1",
            workflowId: "wf-1",
            status: "success",
            finished: true,
            mode: "trigger",
            startedAt: new Date(Date.now() - 60_000).toISOString(),
            stoppedAt: new Date().toISOString(),
          },
        ],
      }),
    });

    const listWorkflows = await execute(createListWorkflowsTool(() => client), {});
    expectDetailsField(listWorkflows, {
      count: 1,
      nextCursor: "wf-next",
      workflows: [{ id: "wf-1", name: "Nightly sync" }],
    });

    const getWorkflow = await execute(createGetWorkflowTool(() => client), { id: "wf-1" });
    expect(getWorkflow.details).toMatchObject({
      id: "wf-1",
      name: "Nightly sync",
      nodeCount: 1,
    });
    expect(getWorkflow.content[0].text).toContain("<untrusted_workflow_data>");
    const workflowJson = getWorkflow.content[0].text.split("<untrusted_workflow_data>\n")[1].split("\n</untrusted_workflow_data>")[0];
    expect(JSON.parse(workflowJson)).toEqual(getWorkflow.details);

    const listTags = await execute(createListTagsTool(() => client), {});
    expectDetailsField(listTags, {
      count: 1,
      nextCursor: "tag-next",
      data: [{ id: "tag-1", name: "prod" }],
    });

    const listProjects = await execute(createListProjectsTool(() => client), {});
    expectDetailsField(listProjects, {
      count: 1,
      nextCursor: "project-next",
      data: [{ id: "project-1", name: "Operations", type: "team" }],
    });

    const listCredentials = await execute(createListCredentialsTool(() => client), {});
    expectDetailsField(listCredentials, {
      count: 1,
      nextCursor: "cred-next",
      data: [{ id: "cred-1", name: "GitHub", type: "githubApi" }],
    });

    const listUsers = await execute(createListUsersTool(() => client), {});
    expectDetailsField(listUsers, {
      count: 1,
      nextCursor: "user-next",
      data: [{ id: "user-1", email: "user@example.com" }],
    });
    expect(JSON.stringify(listUsers)).not.toContain("fixture-secret");

    const executionStats = await execute(createExecutionStatsTool(() => client), {
      sinceHours: 24,
      maxExecutions: 50,
      pageSize: 50,
    });
    expectDetailsField(executionStats, {
      scannedExecutions: 1,
      workflowCount: 1,
      totals: { total: 1, success: 1 },
    });
  });
});

describe("golden project read registration contract", () => {
  it.each([false, true])("registers projects in both adapters with enableEdit=%s", (enableEdit) => {
    const config = baseConfig({ enableEdit });
    const server = buildServer(config);
    expect(registeredToolNames(server)).toContain("n8n_list_projects");
    expect(pluginRegisteredToolNames(config)).toContain("n8n_list_projects");
    expect(registeredToolParameterNames(server, "n8n_list_projects")).toEqual(["limit", "cursor"]);
    const properties = pluginToolParameters(config, "n8n_list_projects");
    expect(properties.limit).toMatchObject({ type: "integer", minimum: 1, maximum: 250 });
    expect(properties.cursor).toMatchObject({ type: "string" });
    const schema = (server as unknown as {
      _registeredTools: Record<string, { inputSchema: { safeParse: (value: unknown) => { success: boolean } } }>;
    })._registeredTools.n8n_list_projects.inputSchema;
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ limit: 250, cursor: "next-page" }).success).toBe(true);
    for (const limit of [0, 251, 1.5]) expect(schema.safeParse({ limit }).success).toBe(false);
  });
});

describe("golden credential write registration gates", () => {
  it("hides credential write tools when edit is disabled", () => {
    const names = registeredToolNames(buildServer(baseConfig({ enableEdit: false })));

    expect(names).not.toContain("n8n_create_credential");
    expect(names).not.toContain("n8n_delete_credential");
    expect(names).not.toContain("n8n_save_workflow");
  });

  it("hides all write tools when edit is disabled even if the credential write gate is enabled", () => {
    const names = registeredToolNames(
      buildServer(
        baseConfig({ enableEdit: false, enableCredentialsWrite: true }),
      ),
    );

    expect(names).not.toContain("n8n_save_workflow");
    expect(names).not.toContain("n8n_delete_workflow");
    expect(names).not.toContain("n8n_create_credential");
    expect(names).not.toContain("n8n_delete_credential");
  });

  it("still hides credential write tools when edit is enabled without the credential write gate", () => {
    const names = registeredToolNames(
      buildServer(baseConfig({ enableEdit: true, enableCredentialsWrite: false })),
    );

    expect(names).toContain("n8n_save_workflow");
    expect(names).toContain("n8n_delete_workflow");
    expect(names).not.toContain("n8n_create_credential");
    expect(names).not.toContain("n8n_delete_credential");
  });

  it("exposes credential write tools only when both edit and credential-write gates are enabled", () => {
    const names = registeredToolNames(
      buildServer(baseConfig({ enableEdit: true, enableCredentialsWrite: true })),
    );

    expect(names).toContain("n8n_create_credential");
    expect(names).toContain("n8n_delete_credential");
  });

  it("uses the same credential write gates on the OpenClaw plugin surface", () => {
    const disabled = pluginRegisteredToolNames(
      baseConfig({ enableEdit: false, enableCredentialsWrite: true }),
    );
    expect(disabled).not.toContain("n8n_save_workflow");
    expect(disabled).not.toContain("n8n_delete_workflow");
    expect(disabled).not.toContain("n8n_create_credential");
    expect(disabled).not.toContain("n8n_delete_credential");

    const editOnly = pluginRegisteredToolNames(
      baseConfig({ enableEdit: true, enableCredentialsWrite: false }),
    );
    expect(editOnly).toContain("n8n_save_workflow");
    expect(editOnly).toContain("n8n_delete_workflow");
    expect(editOnly).not.toContain("n8n_create_credential");
    expect(editOnly).not.toContain("n8n_delete_credential");

    const full = pluginRegisteredToolNames(
      baseConfig({ enableEdit: true, enableCredentialsWrite: true }),
    );
    expect(full).toContain("n8n_create_credential");
    expect(full).toContain("n8n_delete_credential");
  });
});

describe("golden list-users registration contract", () => {
  it("exposes the same four optional parameters in MCP and OpenClaw with writes disabled", () => {
    const expected = ["cursor", "includeRole", "limit", "projectId"];
    expect(registeredToolParameterNames(buildServer(baseConfig()), "n8n_list_users").sort()).toEqual(expected);
    const properties = pluginToolParameters(baseConfig(), "n8n_list_users");
    expect(Object.keys(properties).sort()).toEqual(expected);
    expect(properties.limit).toMatchObject({ type: "integer", minimum: 1, maximum: 250 });
    expect(properties.cursor).toMatchObject({ type: "string" });
    expect(properties.includeRole).toMatchObject({ type: "boolean" });
    expect(properties.projectId).toMatchObject({ type: "string" });
    expect(createListUsersTool(() => makeFakeClient()).parameters.required).toBeUndefined();
    expect(pluginRegisteredToolNames(baseConfig())).toEqual(registeredToolNames(buildServer(baseConfig())));
  });
});

describe("golden source control status registration contract", () => {
  it.each([false, true])("registers read-only status on both surfaces with edit=%s", (enableEdit) => {
    const config = baseConfig({ enableEdit });
    const server = buildServer(config);
    expect(registeredToolNames(server)).toContain("n8n_source_control_status");
    expect(pluginRegisteredToolNames(config)).toContain("n8n_source_control_status");
    expect(registeredToolParameterNames(server, "n8n_source_control_status")).toEqual(["direction"]);
    const properties = pluginToolParameters(config, "n8n_source_control_status");
    expect(Object.keys(properties)).toEqual(["direction"]);
    expect(properties.direction).toMatchObject({ anyOf: [{ const: "push" }, { const: "pull" }] });
  });
});

describe("golden confirm-gated write registration contracts", () => {
  const CONFIRM_GATED_WRITE_TOOLS = [
    "n8n_unarchive_workflow",
    "n8n_cancel_execution",
    "n8n_retry_execution",
  ] as const;

  it.each(CONFIRM_GATED_WRITE_TOOLS)(
    "MCP registration for %s exposes confirm when edit is enabled",
    (toolName) => {
      const parameterNames = registeredToolParameterNames(
        buildServer(baseConfig({ enableEdit: true })),
        toolName,
      );
      expect(parameterNames).toContain("confirm");
    },
  );

  it.each(CONFIRM_GATED_WRITE_TOOLS)(
    "OpenClaw plugin registration for %s exposes confirm when edit is enabled",
    (toolName) => {
      const properties = pluginToolParameters(
        baseConfig({ enableEdit: true }),
        toolName,
      );
      expect(properties).toHaveProperty("confirm");
    },
  );
});
