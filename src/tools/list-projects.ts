import { Type } from "@sinclair/typebox";
import { N8nApiError, type N8nClient } from "../client.ts";
import { jsonToolResult } from "./result.ts";

const Schema = Type.Object(
  {
    limit: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 250,
        description: "Max projects returned (default 100).",
      }),
    ),
    cursor: Type.Optional(
      Type.String({
        description:
          "Pagination cursor from a previous call's `nextCursor`. Omit on first page.",
      }),
    ),
  },
  { additionalProperties: false },
);

export function createListProjectsTool(getClient: () => N8nClient) {
  return {
    name: "n8n_list_projects",
    label: "n8n: list projects",
    description:
      "List projects via GET /api/v1/projects. Returns count, nextCursor, and data with project ids for n8n_create_workflow's projectId. Read-only. Access may require an instance owner/admin API key and a plan that supports projects.",
    parameters: Schema,
    execute: async (_toolCallId: string, rawParams: Record<string, unknown>) => {
      const { limit, cursor } = rawParams as {
        limit?: number;
        cursor?: string;
      };
      const client = getClient();
      try {
        const page = await client.listProjects({ limit, cursor });
        return jsonToolResult({
          count: page.data.length,
          nextCursor: page.nextCursor ?? null,
          // Explicit projection: the API also returns creator ids, descriptions and telemetry tags.
          data: page.data.map((project) => ({
            id: project.id,
            name: project.name,
            type: project.type ?? null,
            createdAt: project.createdAt ?? null,
            updatedAt: project.updatedAt ?? null,
          })),
        });
      } catch (err) {
        if (err instanceof N8nApiError && (err.status === 401 || err.status === 403)) {
          return jsonToolResult({
            ok: false,
            action: "list_projects",
            reason: err.status === 401 ? "unauthorized" : "forbidden",
            error: client.redact(err.message),
            hint: "Check that the API key belongs to an instance owner or admin and has permission to list projects. Confirm that this n8n instance's plan supports projects and the projects API.",
          });
        }
        throw err;
      }
    },
  };
}
