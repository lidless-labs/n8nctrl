import { Effect } from "effect";
import {
  boundResponse,
  DEFAULT_MAX_RESPONSE_BYTES,
  readTextBounded,
} from "./bounded-response.ts";
import {
  buildUrl,
  noRetry,
  sendRequest,
  UnexpectedStatusError,
  withRetry,
  type AuthStrategy,
  type HttpContext,
  type HttpMethod,
  type HttpRequest,
  type OperatorError,
} from "@lidless-labs/effect-operator-kit";

export interface N8nClientOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  /** Per-response byte budget for API and webhook calls. Default 10 MiB. */
  maxResponseBytes?: number;
}

export interface N8nWorkflowSummary {
  id: string;
  name: string;
  active: boolean;
  isArchived?: boolean;
  tags?: Array<{ id: string; name: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface N8nWorkflow extends N8nWorkflowSummary {
  nodes: unknown[];
  connections: Record<string, unknown>;
  settings?: Record<string, unknown>;
  staticData?: unknown;
  pinData?: Record<string, unknown>;
  versionId?: string;
}

export interface N8nListResponse<T> {
  data: T[];
  nextCursor?: string;
}

export type N8nSourceControlDirection = "push" | "pull";

export interface N8nSourceControlStatusItem {
  file: string;
  id: string;
  name: string;
  type: string;
  status: string;
  location: string;
}

export type N8nExecutionStatus =
  | "success"
  | "error"
  | "running"
  | "waiting"
  | "canceled"
  | "new"
  | "unknown";

export interface N8nExecutionSummary {
  id: string | number;
  finished: boolean;
  mode: string;
  retryOf?: string | number | null;
  retrySuccessId?: string | number | null;
  status?: N8nExecutionStatus | string;
  workflowId: string;
  startedAt?: string;
  stoppedAt?: string;
  createdAt?: string;
  waitTill?: string | null;
}

export interface N8nExecution extends N8nExecutionSummary {
  data?: {
    resultData?: {
      runData?: Record<string, unknown>;
      error?: unknown;
      lastNodeExecuted?: string;
    };
    executionData?: unknown;
    startData?: unknown;
  };
  workflowData?: {
    id?: string;
    name?: string;
    active?: boolean;
  };
}

export interface N8nBatchDeleteResult {
  id: string;
  ok: boolean;
  reason?: "already_deleted" | "server_error" | "error";
  message?: string;
}

export interface N8nBatchRetryResult {
  id: string;
  ok: boolean;
  newExecutionId?: string | number;
  reason?: "not_found" | "not_retryable" | "server_error" | "error";
  message?: string;
}

export interface N8nTag {
  id: string;
  name: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface N8nProject {
  id: string;
  name: string;
  type?: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * Shape returned by POST /credentials and DELETE /credentials/{id}. The
 * `data` field is `writeOnly` per n8n's OpenAPI spec — n8n never echoes it
 * back. We type it as optional+unknown so the runtime defensive-redact has
 * a slot to scrub if a future n8n release regresses, but downstream code
 * must treat any presence of `data` as a leak to suppress.
 */
export interface N8nCredentialResponse {
  id: string;
  name: string;
  type: string;
  createdAt?: string;
  updatedAt?: string;
  data?: unknown;
  isResolvable?: boolean;
  [key: string]: unknown;
}

export interface N8nCredentialSharedItem {
  id: string;
  name: string;
  role: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface N8nCredentialListItem extends N8nCredentialResponse {
  shared?: N8nCredentialSharedItem[];
}

export interface N8nUser {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  isPending: boolean;
  createdAt: string;
  updatedAt: string;
  role?: string;
}

export interface N8nAuditOptions {
  daysAbandonedWorkflow?: number;
  categories?: Array<
    "credentials" | "database" | "nodes" | "filesystem" | "instance"
  >;
}

export class N8nApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly path: string,
    message: string,
  ) {
    super(`n8n ${status} on ${path}: ${message}`);
    this.name = "N8nApiError";
  }
}

export class N8nClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(opts: N8nClientOptions) {
    this.baseUrl = normalizeBaseUrl(opts.baseUrl);
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.maxResponseBytes = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isSafeInteger(this.maxResponseBytes) || this.maxResponseBytes <= 0) {
      throw new Error("maxResponseBytes must be a positive safe integer");
    }
  }

  redact(text: string): string {
    return redactKey(text, this.apiKey);
  }

  async getSourceControlStatus(
    direction: N8nSourceControlDirection,
  ): Promise<{ data: N8nSourceControlStatusItem[] }> {
    if (direction !== "push" && direction !== "pull") {
      throw new Error('direction must be "push" or "pull"');
    }
    return this.request<{ data: N8nSourceControlStatusItem[] }>(
      `/api/v1/source-control/status?direction=${direction}`,
    );
  }

  async listWorkflows(params: {
    active?: boolean;
    tags?: string;
    name?: string;
    limit?: number;
    cursor?: string;
  } = {}): Promise<N8nListResponse<N8nWorkflowSummary>> {
    const qs = new URLSearchParams();
    if (params.active !== undefined) qs.set("active", String(params.active));
    if (params.tags) qs.set("tags", params.tags);
    if (params.name) qs.set("name", params.name);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.cursor) qs.set("cursor", params.cursor);
    return this.request<N8nListResponse<N8nWorkflowSummary>>(
      `/api/v1/workflows${qs.toString() ? `?${qs}` : ""}`,
    );
  }

  async getWorkflow(id: string): Promise<N8nWorkflow> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid workflow id: ${id}`);
    }
    return this.request<N8nWorkflow>(`/api/v1/workflows/${id}`);
  }

  async createWorkflow(
    body: Record<string, unknown>,
    opts: { projectId?: string; folderId?: string } = {},
  ): Promise<N8nWorkflow> {
    const qs = new URLSearchParams();
    if (opts.projectId) {
      assertSafeId(opts.projectId, "project id");
      qs.set("projectId", opts.projectId);
    }
    if (opts.folderId) {
      assertSafeId(opts.folderId, "folder id");
      qs.set("folderId", opts.folderId);
    }
    return this.request<N8nWorkflow>(
      `/api/v1/workflows${qs.toString() ? `?${qs}` : ""}`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  }

  async saveWorkflow(
    id: string,
    body: Record<string, unknown>,
  ): Promise<N8nWorkflow> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid workflow id: ${id}`);
    }
    return this.request<N8nWorkflow>(`/api/v1/workflows/${id}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  }

  async activateWorkflow(id: string): Promise<N8nWorkflow> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid workflow id: ${id}`);
    }
    return this.request<N8nWorkflow>(`/api/v1/workflows/${id}/activate`, {
      method: "POST",
    });
  }

  async deactivateWorkflow(id: string): Promise<N8nWorkflow> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid workflow id: ${id}`);
    }
    return this.request<N8nWorkflow>(`/api/v1/workflows/${id}/deactivate`, {
      method: "POST",
    });
  }

  async archiveWorkflow(id: string): Promise<N8nWorkflow> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid workflow id: ${id}`);
    }
    return this.request<N8nWorkflow>(`/api/v1/workflows/${id}/archive`, {
      method: "POST",
    });
  }

  async unarchiveWorkflow(id: string): Promise<N8nWorkflow> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid workflow id: ${id}`);
    }
    return this.request<N8nWorkflow>(`/api/v1/workflows/${id}/unarchive`, {
      method: "POST",
    });
  }

  async deleteWorkflow(id: string): Promise<N8nWorkflow> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid workflow id: ${id}`);
    }
    return this.request<N8nWorkflow>(`/api/v1/workflows/${id}`, {
      method: "DELETE",
    });
  }

  async executeWorkflow(
    id: string,
    payload?: Record<string, unknown>,
  ): Promise<unknown> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid workflow id: ${id}`);
    }
    return this.request<unknown>(`/api/v1/workflows/${id}/execute`, {
      method: "POST",
      body: JSON.stringify(payload ?? {}),
    });
  }

  async postWebhook(
    webhookPath: string,
    payload: unknown,
    opts: { method?: string } = {},
  ): Promise<{ status: number; body: unknown }> {
    const path = normalizeWebhookPath(webhookPath);
    const url = `${this.baseUrl}${path}`;
    const method = (opts.method ?? "POST").toUpperCase();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const hasBody = method !== "GET" && method !== "HEAD";
      const res = await fetch(url, {
        method,
        headers: {
          Accept: "application/json",
          ...(hasBody ? { "Content-Type": "application/json" } : {}),
        },
        body: hasBody ? JSON.stringify(payload ?? {}) : undefined,
        redirect: "error",
        signal: controller.signal,
      });
      const text = await readTextBounded(res, this.maxResponseBytes);
      let body: unknown = text;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      } else {
        body = null;
      }
      return { status: res.status, body };
    } catch (err) {
      const failure = describeFetchFailure(err);
      const msg = failure instanceof Error ? failure.message : String(failure);
      throw new Error(`n8n webhook to ${path} failed: ${redactKey(msg, this.apiKey)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async getExecution(
    id: string,
    opts: { includeData?: boolean } = {},
  ): Promise<N8nExecution> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid execution id: ${id}`);
    }
    const qs = new URLSearchParams();
    if (opts.includeData) qs.set("includeData", "true");
    return this.request<N8nExecution>(
      `/api/v1/executions/${id}${qs.toString() ? `?${qs}` : ""}`,
    );
  }

  async stopExecution(id: string): Promise<N8nExecution> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid execution id: ${id}`);
    }
    return this.request<N8nExecution>(`/api/v1/executions/${id}/stop`, {
      method: "POST",
    });
  }

  async retryExecution(
    id: string,
    opts: { loadWorkflow?: boolean } = {},
  ): Promise<N8nExecution> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid execution id: ${id}`);
    }
    const init: RequestInit = { method: "POST" };
    if (opts.loadWorkflow !== undefined) {
      init.body = JSON.stringify({ loadWorkflow: opts.loadWorkflow });
    }
    return this.request<N8nExecution>(`/api/v1/executions/${id}/retry`, init);
  }

  async deleteExecution(
    id: string,
    opts: { signal?: AbortSignal } = {},
  ): Promise<N8nExecution> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid execution id: ${id}`);
    }
    return this.request<N8nExecution>(`/api/v1/executions/${id}`, {
      method: "DELETE",
      signal: opts.signal,
    });
  }

  async deleteExecutions(
    ids: string[],
    opts: { concurrency?: number } = {},
  ): Promise<N8nBatchDeleteResult[]> {
    for (const id of ids) {
      if (!/^[A-Za-z0-9_-]+$/.test(id)) {
        throw new Error(`Invalid execution id: ${id}`);
      }
    }
    const concurrency = Math.max(1, Math.floor(opts.concurrency ?? 3));
    const results: N8nBatchDeleteResult[] = [];
    const batchCtrl = new AbortController();
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (true) {
        if (batchCtrl.signal.aborted) return;
        const index = cursor++;
        if (index >= ids.length) return;
        if (batchCtrl.signal.aborted) return;
        const id = ids[index];
        try {
          await this.deleteExecution(id, { signal: batchCtrl.signal });
          results.push({ id, ok: true });
        } catch (err) {
          if (err instanceof N8nApiError && err.status === 404) {
            results.push({ id, ok: true, reason: "already_deleted" });
            continue;
          }
          if (isAbortError(err) && batchCtrl.signal.aborted) {
            // In-flight when batch was aborted by a peer's 5xx. Don't record —
            // intentionally absent from results so the tool can surface
            // skipped = requested - attempted.
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          const redacted = redactKey(msg, this.apiKey);
          if (err instanceof N8nApiError && err.status >= 500) {
            results.push({ id, ok: false, reason: "server_error", message: redacted });
            batchCtrl.abort();
            return;
          }
          results.push({ id, ok: false, reason: "error", message: redacted });
        }
      }
    };

    const workerCount = Math.min(concurrency, Math.max(ids.length, 1));
    const workers: Promise<void>[] = [];
    for (let i = 0; i < workerCount; i++) workers.push(worker());
    await Promise.all(workers);
    return results;
  }

  async retryExecutions(
    ids: string[],
    opts: { concurrency?: number; loadWorkflow?: boolean } = {},
  ): Promise<N8nBatchRetryResult[]> {
    for (const id of ids) {
      if (!/^[A-Za-z0-9_-]+$/.test(id)) {
        throw new Error(`Invalid execution id: ${id}`);
      }
    }
    const concurrency = Math.max(1, Math.floor(opts.concurrency ?? 3));
    const results: N8nBatchRetryResult[] = [];
    const batchCtrl = new AbortController();
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (true) {
        if (batchCtrl.signal.aborted) return;
        const index = cursor++;
        if (index >= ids.length) return;
        if (batchCtrl.signal.aborted) return;
        const id = ids[index];
        try {
          // Mirror deleteExecutions: use request() with the batch signal so
          // an in-flight retry is cancelled when a peer 5xx aborts the batch.
          const init: RequestInit = { method: "POST", signal: batchCtrl.signal };
          if (opts.loadWorkflow !== undefined) {
            init.body = JSON.stringify({ loadWorkflow: opts.loadWorkflow });
          }
          const exec = await this.request<N8nExecution>(
            `/api/v1/executions/${id}/retry`,
            init,
          );
          results.push({
            id,
            ok: true,
            newExecutionId: exec.id,
          });
        } catch (err) {
          if (err instanceof N8nApiError && err.status === 404) {
            results.push({ id, ok: false, reason: "not_found" });
            continue;
          }
          if (isAbortError(err) && batchCtrl.signal.aborted) {
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          const redacted = redactKey(msg, this.apiKey);
          if (err instanceof N8nApiError && err.status === 409) {
            // Mirrors single retry-execution: 409 means n8n refused the
            // retry (e.g. execution is still running). Distinguish from
            // generic errors so batch callers can filter expected
            // refusals from real failures.
            results.push({ id, ok: false, reason: "not_retryable", message: redacted });
            continue;
          }
          if (err instanceof N8nApiError && err.status >= 500) {
            results.push({ id, ok: false, reason: "server_error", message: redacted });
            batchCtrl.abort();
            return;
          }
          results.push({ id, ok: false, reason: "error", message: redacted });
        }
      }
    };

    const workerCount = Math.min(concurrency, Math.max(ids.length, 1));
    const workers: Promise<void>[] = [];
    for (let i = 0; i < workerCount; i++) workers.push(worker());
    await Promise.all(workers);
    return results;
  }

  async listProjects(
    params: { limit?: number; cursor?: string } = {},
  ): Promise<N8nListResponse<N8nProject>> {
    const qs = new URLSearchParams();
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.cursor) qs.set("cursor", params.cursor);
    return this.request<N8nListResponse<N8nProject>>(
      `/api/v1/projects${qs.toString() ? `?${qs}` : ""}`,
    );
  }

  async listTags(params: {
    limit?: number;
    cursor?: string;
  } = {}): Promise<N8nListResponse<N8nTag>> {
    const qs = new URLSearchParams();
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.cursor) qs.set("cursor", params.cursor);
    return this.request<N8nListResponse<N8nTag>>(
      `/api/v1/tags${qs.toString() ? `?${qs}` : ""}`,
    );
  }

  async createTag(name: string): Promise<N8nTag> {
    return this.request<N8nTag>(`/api/v1/tags`, {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  }

  async deleteTag(id: string): Promise<N8nTag> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid tag id: ${id}`);
    }
    return this.request<N8nTag>(`/api/v1/tags/${id}`, {
      method: "DELETE",
    });
  }

  async getWorkflowTags(workflowId: string): Promise<N8nTag[]> {
    if (!/^[A-Za-z0-9_-]+$/.test(workflowId)) {
      throw new Error(`Invalid workflow id: ${workflowId}`);
    }
    return this.request<N8nTag[]>(`/api/v1/workflows/${workflowId}/tags`);
  }

  async setWorkflowTags(
    workflowId: string,
    tagIds: string[],
  ): Promise<N8nTag[]> {
    if (!/^[A-Za-z0-9_-]+$/.test(workflowId)) {
      throw new Error(`Invalid workflow id: ${workflowId}`);
    }
    for (const tagId of tagIds) {
      if (!/^[A-Za-z0-9_-]+$/.test(tagId)) {
        throw new Error(`Invalid tag id: ${tagId}`);
      }
    }
    const body = tagIds.map((id) => ({ id }));
    return this.request<N8nTag[]>(`/api/v1/workflows/${workflowId}/tags`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  }

  async listUsers(params: {
    limit?: number;
    cursor?: string;
    includeRole?: boolean;
    projectId?: string;
  } = {}): Promise<N8nListResponse<N8nUser>> {
    const qs = new URLSearchParams();
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.cursor !== undefined) qs.set("cursor", params.cursor);
    if (params.includeRole !== undefined) qs.set("includeRole", String(params.includeRole));
    if (params.projectId !== undefined) {
      assertSafeId(params.projectId, "project id");
      qs.set("projectId", params.projectId);
    }
    return this.request<N8nListResponse<N8nUser>>(
      `/api/v1/users${qs.toString() ? `?${qs}` : ""}`,
    );
  }

  async listCredentials(
    params: { limit?: number; cursor?: string } = {},
  ): Promise<N8nListResponse<N8nCredentialListItem>> {
    const qs = new URLSearchParams();
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.cursor) qs.set("cursor", params.cursor);
    return this.request<N8nListResponse<N8nCredentialListItem>>(
      `/api/v1/credentials${qs.toString() ? `?${qs}` : ""}`,
    );
  }

  async getCredentialSchema(
    credentialTypeName: string,
  ): Promise<Record<string, unknown>> {
    if (!/^[A-Za-z0-9._-]+$/.test(credentialTypeName)) {
      throw new Error(`Invalid credential type: ${credentialTypeName}`);
    }
    return this.request<Record<string, unknown>>(
      `/api/v1/credentials/schema/${encodeURIComponent(credentialTypeName)}`,
    );
  }

  /**
   * Create a credential. The `data` field of `body` carries plaintext
   * secrets up to n8n. On any error we deliberately replace the message
   * with a body-free synthetic — n8n's response text (or a JSON.parse
   * error from a malformed 2xx response, which V8 surfaces with a slice
   * of the body in the message) can echo back fragments of the submitted
   * `data`. We do NOT chain the original error as `cause` because the
   * cause's `.message` would carry the leak. Tool layer adds a final
   * defensive layer.
   */
  async createCredential(body: {
    name: string;
    type: string;
    data: Record<string, unknown>;
  }): Promise<N8nCredentialResponse> {
    try {
      return await this.request<N8nCredentialResponse>(`/api/v1/credentials`, {
        method: "POST",
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (err instanceof N8nApiError) {
        throw new N8nApiError(
          err.status,
          err.path,
          `credential create failed (status ${err.status})`,
        );
      }
      // Catch-all for any non-API error class: AbortError, network
      // errors, JSON.parse leaks on malformed 2xx responses, etc.
      // V8's SyntaxError messages include up to ~20 chars of the
      // unparseable text, which on a 200 echo could be the secret.
      throw new Error(
        "credential create failed: non-API error suppressed (body-free)",
      );
    }
  }

  async deleteCredential(id: string): Promise<N8nCredentialResponse> {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid credential id: ${id}`);
    }
    return this.request<N8nCredentialResponse>(
      `/api/v1/credentials/${id}`,
      { method: "DELETE" },
    );
  }

  async runAudit(
    options: N8nAuditOptions = {},
  ): Promise<Record<string, unknown>> {
    const body: { additionalOptions?: Record<string, unknown> } = {};
    const extra: Record<string, unknown> = {};
    if (options.daysAbandonedWorkflow !== undefined) {
      extra.daysAbandonedWorkflow = options.daysAbandonedWorkflow;
    }
    if (options.categories && options.categories.length > 0) {
      extra.categories = options.categories;
    }
    if (Object.keys(extra).length > 0) {
      body.additionalOptions = extra;
    }
    return this.request<Record<string, unknown>>(`/api/v1/audit`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async listExecutions(params: {
    workflowId?: string;
    status?: string;
    limit?: number;
    cursor?: string;
    includeData?: boolean;
  } = {}): Promise<N8nListResponse<N8nExecutionSummary>> {
    const qs = new URLSearchParams();
    if (params.workflowId) qs.set("workflowId", params.workflowId);
    if (params.status) qs.set("status", params.status);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.cursor) qs.set("cursor", params.cursor);
    if (params.includeData) qs.set("includeData", "true");
    return this.request<N8nListResponse<N8nExecutionSummary>>(
      `/api/v1/executions${qs.toString() ? `?${qs}` : ""}`,
    );
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const caller = init.signal as AbortSignal | null | undefined;
    const { signal: _drop, headers: initHeaders, body, method, redirect: _redirect, ...rest } = init;
    const kitBaseUrl = new URL(`${this.baseUrl}/`);
    const kitPath = toKitPath(path);
    buildUrl(kitBaseUrl, kitPath);

    const auth: AuthStrategy = {
      apply: (headers) => {
        headers.set("X-N8N-API-KEY", this.apiKey);
        return Effect.succeed(headers);
      },
    };
    const requestHeaders: HttpRequest["headers"] = {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(initHeaders ?? {}),
    };
    const req: HttpRequest = {
      method: normalizeHttpMethod(method),
      path: kitPath,
      headers: requestHeaders,
      body,
      bodyEncoding: body ? "text" : "none",
      statusMapper: ({ status, method, path: mappedPath, bodyText, expectedStatuses }) =>
        new UnexpectedStatusError({
          method,
          path: mappedPath,
          status,
          body: redactKey(bodyText, this.apiKey),
          expected: expectedStatuses,
        }),
    };
    const ctx: HttpContext = {
      baseUrl: kitBaseUrl,
      auth,
      defaultHeaders: {
        Accept: "application/json",
      },
      timeoutMs: this.timeoutMs,
      maxResponseBytes: this.maxResponseBytes,
      fetch: makeGuardedFetch(caller, this.maxResponseBytes),
      redact: (value) => redactKey(value, this.apiKey),
    };

    const result = await (async () => {
      try {
        return await Effect.runPromise(
          Effect.either(withRetry(sendRequest<T>(ctx, { ...req, ...rest }), noRetry)),
        );
      } catch (err) {
        if (err instanceof N8nApiError) throw err;
        if (isStatusOperatorError(err)) {
          throw new N8nApiError(err.status, path, redactKey(err.body, this.apiKey));
        }
        if (isAbortError(err) && caller?.aborted) {
          const e = new Error(`n8n request to ${path} aborted`);
          e.name = "AbortError";
          throw e;
        }
        const msg = operatorErrorMessage(err);
        throw new Error(`n8n request to ${path} failed: ${redactKey(msg, this.apiKey)}`);
      }
    })();

    if (result._tag === "Left") {
      throw mapRequestError(result.left, path, caller, this.apiKey);
    }
    const response = result.right;
    if (!response.bodyText) return {} as T;
    return response.body;
  }
}

function mapRequestError(
  err: OperatorError,
  path: string,
  caller: AbortSignal | null | undefined,
  apiKey: string,
): Error {
  if (isStatusOperatorError(err)) {
    return new N8nApiError(err.status, path, redactKey(err.body, apiKey));
  }
  if (isAbortError(err) && caller?.aborted) {
    const e = new Error(`n8n request to ${path} aborted`);
    e.name = "AbortError";
    return e;
  }
  const msg = operatorErrorMessage(err);
  return new Error(`n8n request to ${path} failed: ${redactKey(msg, apiKey)}`);
}

function toKitPath(path: string): string {
  return path.startsWith("/") ? path.slice(1) : path;
}

function normalizeHttpMethod(method: RequestInit["method"]): HttpMethod {
  return (method ?? "GET").toUpperCase() as HttpMethod;
}

function makeGuardedFetch(
  caller: AbortSignal | null | undefined,
  maxResponseBytes: number,
): typeof fetch {
  return async (input, init = {}) => {
    const fetchInput = input instanceof URL ? input.toString() : input;
    const kitSignal = init.signal as AbortSignal | null | undefined;
    const guarded: RequestInit = { ...init, redirect: "error" };

    const send = async (signal: AbortSignal | null | undefined) => {
      try {
        return await boundResponse(
          await fetch(fetchInput, { ...guarded, signal }),
          maxResponseBytes,
        );
      } catch (err) {
        throw describeFetchFailure(err);
      }
    };
    if (!caller) return send(kitSignal);

    const controller = new AbortController();
    const abort = () => controller.abort();
    let removeKitAbort: (() => void) | undefined;
    let removeCallerAbort: (() => void) | undefined;

    if (kitSignal) {
      if (kitSignal.aborted) controller.abort();
      else {
        kitSignal.addEventListener("abort", abort, { once: true });
        removeKitAbort = () => kitSignal.removeEventListener("abort", abort);
      }
    }
    if (caller.aborted) controller.abort();
    else {
      caller.addEventListener("abort", abort, { once: true });
      removeCallerAbort = () => caller.removeEventListener("abort", abort);
    }

    try {
      return await send(controller.signal);
    } finally {
      removeKitAbort?.();
      removeCallerAbort?.();
    }
  };
}

function describeFetchFailure(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const cause = err.cause instanceof Error ? err.cause.message : "";
  if (/redirect/i.test(`${err.message} ${cause}`)) {
    return new Error("redirect refused: n8n requests do not follow redirects");
  }
  return err;
}

function isStatusOperatorError(err: unknown): err is UnexpectedStatusError {
  return err instanceof UnexpectedStatusError;
}

function isOperatorError(err: unknown): err is OperatorError {
  return Boolean(
    err &&
      typeof err === "object" &&
      "_tag" in err,
  );
}

function operatorErrorMessage(err: unknown): string {
  if (!isOperatorError(err)) {
    return err instanceof Error ? err.message : String(err);
  }
  switch (err._tag) {
    case "ResponseTooLargeError":
      return `response exceeded the ${err.maxResponseBytes} byte limit`;
    case "ConfigError":
      return err.message;
    case "TimeoutError":
      return "The operation was aborted";
    case "TransportError":
      return err.cause instanceof Error ? err.cause.message : String(err.cause);
    case "ParseError":
      return err.cause instanceof Error ? err.cause.message : err.message;
    default:
      return err instanceof Error ? err.message : String(err);
  }
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = (raw ?? "").trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Invalid n8n base URL: expected an http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Invalid n8n base URL: only http and https are supported");
  }
  if (url.username || url.password) {
    throw new Error("Invalid n8n base URL: credentials must not be embedded");
  }
  return trimmed.replace(/\/+$/, "");
}

function assertSafeId(id: string, label: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new Error(`Invalid ${label}: ${id}`);
  }
}

// n8n only serves runtime triggers under /webhook, /webhook-test, and /form.
// Anything else (absolute URLs, scheme-relative `//host`, `..` traversal, etc.)
// would let a caller redirect the authenticated request off the base URL or to
// an unintended n8n endpoint, so it is rejected here before the request fires.
const WEBHOOK_PATH_RE =
  /^\/(webhook-test|webhook|form)(\/[^?#]*)?(\?[^#]*)?$/;

function normalizeWebhookPath(webhookPath: string): string {
  const trimmed = (webhookPath ?? "").trim();
  const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  // Block scheme-relative (`//evil.com`) and any path-traversal segments before
  // shape-matching, since `..` would not appear in a legitimate webhook path.
  if (path.startsWith("//")) {
    throw new Error(`Invalid webhook path: ${webhookPath}`);
  }
  if (/(^|\/)\.\.(\/|$)/.test(path)) {
    throw new Error(`Invalid webhook path (path traversal): ${webhookPath}`);
  }
  if (!WEBHOOK_PATH_RE.test(path)) {
    throw new Error(
      `Invalid webhook path: ${webhookPath}. Expected a path under /webhook, /webhook-test, or /form.`,
    );
  }
  return path;
}

function redactKey(text: string, apiKey: string): string {
  if (!apiKey) return text;
  return text.split(apiKey).join("***REDACTED***");
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}
