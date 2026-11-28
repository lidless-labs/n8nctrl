import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { N8nClient } from "../src/client.ts";
import { createValidateWorkflowTool } from "../src/tools/validate-workflow.ts";
import { makeFakeFetch, type FakeFetch } from "./helpers-fetch.ts";

const BASE = "https://n8n.example.com";
let fake: FakeFetch;
let client: N8nClient;

beforeEach(() => {
  fake = makeFakeFetch();
  client = new N8nClient({ baseUrl: BASE, apiKey: ["fixture", "api", "key"].join("-") });
});
afterEach(() => fake.restore());

async function validate(workflow: Record<string, unknown>) {
  fake.queue({ body: workflow });
  return (await createValidateWorkflowTool(() => client).execute("call", { id: "wf-1" })) as {
    details: { summary: { errors: number; warnings: number; info: number; ok: boolean }; issues: Array<{ code: string }> };
  };
}

describe("n8n_validate_workflow", () => {
  it("reports a missing trigger and disconnected nodes", async () => {
    const result = await validate({ id: "wf-1", name: "No trigger", active: false, nodes: [
      { name: "Manual step", type: "n8n-nodes-base.set", parameters: {} },
    ], connections: {} });
    expect(result.details.issues.map((issue) => issue.code)).toEqual(["missing-trigger", "orphan-node"]);
    expect(result.details.summary).toEqual({ errors: 1, warnings: 1, info: 0, ok: false });
    expect(fake.calls[0]?.method).toBe("GET");
  });

  it("reports deprecated nodes, legacy Code APIs, and disabled nodes", async () => {
    const result = await validate({ id: "wf-1", name: "Legacy", active: true, nodes: [
      { name: "Webhook", type: "n8n-nodes-base.webhook", parameters: {} },
      { name: "Old function", type: "n8n-nodes-base.function", parameters: { functionCode: "return items.map(x => $node['Webhook']); require('x');" }, disabled: true },
    ], connections: { Webhook: { main: [[{ node: "Old function", type: "main", index: 0 }]] } } });
    expect(result.details.issues.map((issue) => issue.code)).toEqual([
      "deprecated-node-type", "code-node-require", "code-node-old-node-ref", "code-node-items-global", "disabled-node",
    ]);
    expect(result.details.summary).toEqual({ errors: 0, warnings: 4, info: 1, ok: true });
    expect(fake.calls[0]?.method).toBe("GET");
  });

  it("returns no issues for a connected trigger workflow using the current Code API", async () => {
    const result = await validate({ id: "wf-1", name: "Current", active: true, nodes: [
      { name: "Trigger", type: "n8n-nodes-base.manualTrigger", parameters: {} },
      { name: "Transform", type: "n8n-nodes-base.code", parameters: { jsCode: "return $input.all();" } },
    ], connections: { Trigger: { main: [[{ node: "Transform", type: "main", index: 0 }]] } } });
    expect(result.details).toMatchObject({ workflowId: "wf-1", workflowName: "Current", nodeCount: 2,
      summary: { errors: 0, warnings: 0, info: 0, ok: true }, issues: [] });
    expect(fake.calls[0]?.url).toBe(`${BASE}/api/v1/workflows/wf-1`);
    expect(fake.calls[0]?.method).toBe("GET");
  });
});
