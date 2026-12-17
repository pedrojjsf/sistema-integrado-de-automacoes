/**
 * Tipos da API do SIA, gerados de sia-server/src/main/resources/openapi.yaml.
 * NAO EDITE A MAO: rode `mvnw -pl sia-server test -Dtest=ApiTypesUpToDateTest`
 * (ou apague o arquivo e rode o teste) para regerar.
 */

export type HttpMethod = "GET" | "POST" | "DELETE";

export interface Error {
  error?: string;
}

export interface Me {
  name?: string;
  role?: "viewer" | "operator" | "admin";
  auth?: "none" | "dev" | "chaves";
  canManageAccess?: boolean;
}

export interface AccessKey {
  id?: string;
  name?: string;
  role?: "viewer" | "operator" | "admin";
  prefix?: string;
  createdAt?: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
  active?: boolean;
}

export interface AccessKeyCreated {
}

export interface AccessKeyRequest {
  name: string;
  role: "viewer" | "operator" | "admin";
}

export interface Health {
  status?: string;
  version?: string;
  builtAt?: string | null;
  auth?: "none" | "dev" | "chaves";
  plugins?: number;
  running?: number;
  failures?: string[];
}

export interface Param {
  name?: string;
  type?: "STRING" | "INTEGER" | "BOOLEAN" | "PATH" | "CHOICE";
  required?: boolean;
  sensitive?: boolean;
  description?: string;
  defaultValue?: string | null;
  ui?: ParamUi;
}

export interface ParamUi {
  kind?: "text" | "file" | "folder" | "month" | "date" | "period" | "choice" | "choices";
  accept?: string;
  advanced?: boolean;
  choices?: { value: string; label: string }[];
}

export interface FileBrowse {
  path?: string;
  parent?: string | null;
  truncated?: boolean;
  entries?: { name: string; path: string; dir: boolean }[];
}

export interface Automation {
  id?: string;
  name?: string;
  description?: string;
  persistOutputs?: boolean;
  params?: Param[];
}

export interface Plugin {
  id: string;
  name: string;
  version: string;
  description?: string | null;
  state: "DISCOVERED" | "VALIDATED" | "LOADED" | "INITIALIZED" | "ENABLED" | "DISABLED" | "UNLOADED" | "FAILED";
  automations: string[];
  ui: { entry: string; width: number; height: number; fit: "area" | "content"; bridge: boolean };
}

export interface Run {
  id?: string;
  plugin?: string;
  automation?: string;
  actor?: string;
  status?: "QUEUED" | "RUNNING" | "SUCCESS" | "FAILURE" | "SKIPPED" | "CANCELLED";
  startedAt?: string | null;
  finishedAt?: string | null;
  trigger?: "api" | "schedule" | "workflow" | "manual";
  errorCode?: string | null;
  message?: string | null;
  params?: string[];
  outputs?: string[];
}

export interface Trigger {
  type: "cron" | "interval" | "event";
  expression?: string;
  zone?: string;
  every?: number;
}

export interface ScheduleRules {
  skipIfRunning?: boolean;
  retries?: number;
  retryDelayMinutes?: number;
  continueParts?: boolean;
}

export interface ScheduleSummaryItem {
  label?: string;
  value?: string;
}

export interface ScheduleLastResult {
  status?: string;
  message?: string | null;
  at?: string;
  parts?: number;
  attempts?: number;
}

export interface Schedule {
  id?: string;
  name?: string;
  kind?: "automation" | "workflow";
  automation?: string;
  trigger?: Trigger;
  params?: Record<string, string>;
  rules?: ScheduleRules;
  summary?: ScheduleSummaryItem[];
  origin?: "form" | "panel";
  enabled?: boolean;
  nextFireAt?: string | null;
  owner?: string;
  running?: boolean;
  lastResult?: ScheduleLastResult;
}

export interface RunRequest {
  automation: string;
  params?: Record<string, unknown>;
}

export interface RunAccepted {
  runId?: string;
}

export interface RunWaited {
  runId?: string;
  automation?: string;
  status?: "SUCCESS" | "FAILURE" | "SKIPPED" | "CANCELLED";
  errorCode?: string | null;
  message?: string | null;
  outputs?: Record<string, unknown>;
  durationMillis?: number | null;
}

export interface ScheduleRequest {
  name?: string;
  kind?: "automation" | "workflow";
  automation: string;
  workflow?: string;
  trigger: Trigger;
  params?: Record<string, string>;
  rules?: ScheduleRules;
  summary?: ScheduleSummaryItem[];
  origin?: "form" | "panel";
}

export interface WorkflowRunRequest {
  inputs?: Record<string, unknown>;
}

export interface PluginPathRequest {
  path: string;
}

export interface PluginValidation {
  id?: string;
  version?: string;
  kind?: "java" | "process";
  mainClassPresent?: boolean;
}

export interface WorkflowRun {
  id?: string;
  name?: string;
  status?: "RUNNING" | "SUCCESS" | "PARTIAL" | "FAILURE";
  nodes?: Record<string, "PENDING" | "RUNNING" | "DONE" | "FAILED" | "SKIPPED">;
}

