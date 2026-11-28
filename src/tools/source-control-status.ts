import { Type } from "@sinclair/typebox";
import { N8nApiError, type N8nClient } from "../client.ts";
import { jsonToolResult } from "./result.ts";

const MAX_INLINE_ROWS = 250;
const Schema = Type.Object(
  {
    direction: Type.Union([Type.Literal("push"), Type.Literal("pull")], {
      description: "Preview outgoing (push) or incoming (pull) changes.",
    }),
  },
  { additionalProperties: false },
);

export function createSourceControlStatusTool(getClient: () => N8nClient) {
  return {
    name: "n8n_source_control_status",
    label: "n8n: source control status",
    description:
      "Preview pending source control changes via GET /source-control/status. Required direction: push or pull. Read-only. Returns full-result count, byStatus and byType summaries, plus up to 250 metadata rows (file, id, name, type, status, location); truncated indicates omitted rows. Requires n8n >=2.39.0, Enterprise with environments enabled, and sourceControl:read scope.",
    parameters: Schema,
    execute: async (_toolCallId: string, rawParams: Record<string, unknown>) => {
      const { direction } = rawParams;
      if (direction !== "push" && direction !== "pull") {
        return jsonToolResult({
          ok: false,
          action: "source_control_status",
          reason: "invalid_direction",
          error: 'direction must be "push" or "pull"',
        });
      }
      const client = getClient();
      try {
        const { data } = await client.getSourceControlStatus(direction);
        const byStatus: Record<string, number> = Object.create(null);
        const byType: Record<string, number> = Object.create(null);
        for (const row of data) {
          byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
          byType[row.type] = (byType[row.type] ?? 0) + 1;
        }
        return jsonToolResult({
          direction,
          count: data.length,
          byStatus,
          byType,
          data: data.slice(0, MAX_INLINE_ROWS).map(({ file, id, name, type, status, location }) =>
            ({ file, id, name, type, status, location })),
          truncated: data.length > MAX_INLINE_ROWS,
        });
      } catch (err) {
        if (err instanceof N8nApiError && [401, 403, 404].includes(err.status)) {
          const reason = err.status === 401 ? "unauthorized"
            : err.status === 403 ? "forbidden" : "not_found";
          return jsonToolResult({
            ok: false,
            action: "source_control_status",
            direction,
            reason,
            status: err.status,
            hint: "GET /source-control/status requires n8n >=2.39.0, Enterprise with environments enabled, and an API key with sourceControl:read scope. Check the instance version, feature configuration, and API key permissions.",
          });
        }
        throw err;
      }
    },
  };
}
