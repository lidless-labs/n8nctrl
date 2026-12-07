import { annotationsFromTiers, type ToolAnnotations, type ToolTier } from "@lidless-labs/effect-operator-kit";

/**
 * Executor v2 prompts when destructiveHint is true. Reserve that tier for
 * operations that can affect credentials, workflow state or execution.
 * annotationsFor rejects tools that have no tier.
 */
export const TOOL_TIERS: Readonly<Record<string, ToolTier>> = {
  n8n_list_workflows: "read",
  n8n_source_control_status: "read",
  n8n_get_workflow: "read",
  n8n_list_executions: "read",
  n8n_get_execution: "read",
  n8n_search_executions: "read",
  n8n_list_webhooks: "read",
  n8n_validate_workflow: "read",
  n8n_audit_browser_bridge_usage: "read",
  n8n_list_schedules: "read",
  n8n_list_tags: "read",
  n8n_list_projects: "read",
  n8n_get_workflow_tags: "read",
  n8n_run_audit: "read",
  n8n_find_workflows_using_node_type: "read",
  n8n_execution_stats: "read",
  n8n_list_credentials: "read",
  n8n_list_users: "read",
  n8n_get_credential_schema: "read",
  n8n_find_workflows_using_credential: "read",
  n8n_check_disabled_nodes: "read",
  n8n_diff_workflow: "read",

  n8n_create_workflow: "additive",
  n8n_create_tag: "additive",
  n8n_scaffold_browser_bridge_node: "additive",

  n8n_trigger: "destructive",
  n8n_activate: "destructive",
  n8n_deactivate: "destructive",
  n8n_save_workflow: "destructive",
  n8n_cancel_execution: "destructive",
  n8n_retry_execution: "destructive",
  n8n_delete_execution: "destructive",
  n8n_delete_executions: "destructive",
  n8n_archive_workflow: "destructive",
  n8n_unarchive_workflow: "destructive",
  n8n_delete_workflow: "destructive",
  n8n_pin_node_data: "destructive",
  n8n_unpin_node_data: "destructive",
  n8n_set_workflow_tags: "destructive", // Replaces the complete tag set, including clearing it.
  n8n_delete_tag: "destructive",
  n8n_retry_executions: "destructive",
  n8n_create_credential: "destructive",
  n8n_delete_credential: "destructive",
};

const ANNOTATIONS = annotationsFromTiers(TOOL_TIERS, {
  n8n_trigger: { openWorld: true },
});

export function annotationsFor(name: string): ToolAnnotations {
  const annotations = ANNOTATIONS[name];
  if (!annotations) throw new Error(`no tool tier registered for ${name}`);
  return annotations;
}
