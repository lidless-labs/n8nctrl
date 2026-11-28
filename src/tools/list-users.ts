import { Type } from "@sinclair/typebox";
import { N8nApiError, type N8nClient } from "../client.ts";
import { jsonToolResult } from "./result.ts";

const Schema = Type.Object(
  {
    limit: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: 250,
        description: "Max users returned (default 100).",
      }),
    ),
    cursor: Type.Optional(
      Type.String({ description: "Pagination cursor from a previous call's `nextCursor`." }),
    ),
    includeRole: Type.Optional(
      Type.Boolean({ description: "Include each user's role (default false)." }),
    ),
    projectId: Type.Optional(
      Type.String({ description: "Filter to users in this project." }),
    ),
  },
  { additionalProperties: false },
);

export function createListUsersTool(getClient: () => N8nClient) {
  return {
    name: "n8n_list_users",
    label: "n8n: list users",
    description:
      "List users via GET /users. Read-only. Requires an instance-owner API key. Returns only id, email, firstName, lastName, isPending, createdAt, updatedAt, and role when present. Supports pagination, optional roles, and filtering by project.",
    parameters: Schema,
    execute: async (_toolCallId: string, rawParams: Record<string, unknown>) => {
      const { limit, cursor, includeRole, projectId } = rawParams as {
        limit?: number;
        cursor?: string;
        includeRole?: boolean;
        projectId?: string;
      };
      const client = getClient();
      try {
        const page = await client.listUsers({ limit, cursor, includeRole, projectId });
        const data = page.data.map((user) => {
          const { id, email, firstName, lastName, isPending, createdAt, updatedAt, role } = user;
          return {
            id, email, firstName, lastName, isPending, createdAt, updatedAt,
            ...(role !== undefined ? { role } : {}),
          };
        });
        return jsonToolResult({
          count: data.length,
          nextCursor: page.nextCursor ?? null,
          data,
        });
      } catch (err) {
        if (err instanceof N8nApiError && (err.status === 401 || err.status === 403)) {
          return jsonToolResult({
            ok: false,
            action: "list_users",
            reason: err.status === 401 ? "unauthorized" : "forbidden",
            error: client.redact(err.message),
            hint: "GET /users is only available to the instance owner. Use a valid API key belonging to the instance owner; a scoped key also needs the user:list scope.",
          });
        }
        if (err instanceof N8nApiError && err.status === 404 && projectId !== undefined) {
          return jsonToolResult({
            ok: false,
            action: "list_users",
            reason: "project_not_found",
            error: client.redact(err.message),
            hint: "No project has that projectId. Use n8n_list_projects or the n8n UI to find the project id.",
          });
        }
        throw err;
      }
    },
  };
}
