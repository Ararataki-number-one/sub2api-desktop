/**
 * A deliberately small, declarative remediation vocabulary.
 *
 * The renderer (and an external AI) may only exchange action identifiers.  An
 * action identifier is later mapped by the main process to an implementation
 * that is already shipped with the application.  There is intentionally no
 * command, script, URL, or shell fragment in this contract.
 */

export const REMEDIATION_ACTION_IDS = [
  "run-full-self-check",
  "repair-wsl",
  "restart-docker-engine",
  "restart-sub2api",
  "repair-service-binding",
  "sign-in-admin",
  "review-api-credentials",
  "review-api-endpoint",
  "reduce-request-size",
  "review-account-pool",
  "retry-after-backoff",
  "retest-proxy",
  "switch-network-mode",
  "retry-upstream",
  "export-support-bundle",
] as const;

export type RemediationActionId = (typeof REMEDIATION_ACTION_IDS)[number];

export type RemediationActionKind =
  | "diagnostic"
  | "local-repair"
  | "guided"
  | "retry"
  | "report";

export interface RemediationAction {
  actionId: RemediationActionId;
  kind: RemediationActionKind;
  title: string;
  description: string;
  requiresConfirmation: boolean;
}

export interface RemediationPolicyDocument {
  schemaVersion: 1;
  policyId: "sub2api-desktop-remediation-v1";
  privacyLevel: "metadata-only";
  actions: readonly RemediationAction[];
  faultMappings: readonly {
    faultCode: string;
    actionIds: readonly RemediationActionId[];
  }[];
}

export interface AiRemediationSuggestion {
  schemaVersion: 1;
  actionIds: readonly RemediationActionId[];
}

export class RemediationPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RemediationPolicyError";
  }
}

const ACTION_ID_SET = new Set<string>(REMEDIATION_ACTION_IDS);
const ACTION_ID_PATTERN = /^[a-z][a-z0-9-]{2,63}$/;
const FAULT_CODE_PATTERN = /^[a-z][a-z0-9.-]{2,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], label: string): void {
  const expected = [...keys].sort();
  const actual = Object.keys(value).sort();
  if (expected.length !== actual.length || expected.some((key, index) => key !== actual[index])) {
    throw new RemediationPolicyError(`${label} contains unsupported fields`);
  }
}

function boundedText(value: unknown, label: string, max = 240): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max || /[\0\r\n]/.test(value)) {
    throw new RemediationPolicyError(`${label} is invalid`);
  }
  return value;
}

function actionId(value: unknown): RemediationActionId {
  if (typeof value !== "string" || !ACTION_ID_PATTERN.test(value) || !ACTION_ID_SET.has(value)) {
    throw new RemediationPolicyError("Unknown remediation actionId");
  }
  return value as RemediationActionId;
}

function parseAction(value: unknown): RemediationAction {
  if (!isRecord(value)) throw new RemediationPolicyError("Remediation action must be an object");
  exactKeys(value, ["actionId", "kind", "title", "description", "requiresConfirmation"], "Remediation action");
  const parsedId = actionId(value.actionId);
  const kinds: readonly RemediationActionKind[] = ["diagnostic", "local-repair", "guided", "retry", "report"];
  if (typeof value.kind !== "string" || !kinds.includes(value.kind as RemediationActionKind)) {
    throw new RemediationPolicyError(`Invalid remediation kind for ${parsedId}`);
  }
  if (typeof value.requiresConfirmation !== "boolean") {
    throw new RemediationPolicyError(`Invalid confirmation flag for ${parsedId}`);
  }
  return Object.freeze({
    actionId: parsedId,
    kind: value.kind as RemediationActionKind,
    title: boundedText(value.title, `${parsedId} title`),
    description: boundedText(value.description, `${parsedId} description`),
    requiresConfirmation: value.requiresConfirmation,
  });
}

function parsePolicy(value: unknown): RemediationPolicyDocument {
  if (!isRecord(value)) throw new RemediationPolicyError("Remediation policy must be an object");
  exactKeys(value, ["schemaVersion", "policyId", "privacyLevel", "actions", "faultMappings"], "Remediation policy");
  if (value.schemaVersion !== 1 || value.policyId !== "sub2api-desktop-remediation-v1" || value.privacyLevel !== "metadata-only") {
    throw new RemediationPolicyError("Unsupported remediation policy version");
  }
  if (!Array.isArray(value.actions) || value.actions.length !== REMEDIATION_ACTION_IDS.length) {
    throw new RemediationPolicyError("Remediation policy must define every fixed action");
  }
  const actions = value.actions.map(parseAction);
  const actionIds = actions.map((item) => item.actionId);
  if (new Set(actionIds).size !== REMEDIATION_ACTION_IDS.length
    || REMEDIATION_ACTION_IDS.some((id) => !actionIds.includes(id))) {
    throw new RemediationPolicyError("Remediation policy action set is incomplete");
  }
  if (!Array.isArray(value.faultMappings) || value.faultMappings.length > 256) {
    throw new RemediationPolicyError("Invalid remediation fault mappings");
  }
  const mappings = value.faultMappings.map((item) => {
    if (!isRecord(item)) throw new RemediationPolicyError("Remediation mapping must be an object");
    exactKeys(item, ["faultCode", "actionIds"], "Remediation mapping");
    if (typeof item.faultCode !== "string" || !FAULT_CODE_PATTERN.test(item.faultCode)) {
      throw new RemediationPolicyError("Invalid remediation fault code");
    }
    if (!Array.isArray(item.actionIds) || item.actionIds.length > 16) {
      throw new RemediationPolicyError(`Invalid action list for ${item.faultCode}`);
    }
    const ids = item.actionIds.map(actionId);
    if (new Set(ids).size !== ids.length) throw new RemediationPolicyError(`Duplicate action for ${item.faultCode}`);
    return Object.freeze({ faultCode: item.faultCode, actionIds: Object.freeze(ids) });
  });
  return Object.freeze({
    schemaVersion: 1,
    policyId: "sub2api-desktop-remediation-v1",
    privacyLevel: "metadata-only",
    actions: Object.freeze(actions),
    faultMappings: Object.freeze(mappings),
  });
}

const action = (
  actionIdValue: RemediationActionId,
  kind: RemediationActionKind,
  title: string,
  description: string,
  requiresConfirmation: boolean,
): RemediationAction => ({ actionId: actionIdValue, kind, title, description, requiresConfirmation });

/** The shipped policy contains no executable instructions and is safe to expose to an AI. */
export const DEFAULT_REMEDIATION_POLICY: RemediationPolicyDocument = Object.freeze({
  schemaVersion: 1,
  policyId: "sub2api-desktop-remediation-v1",
  privacyLevel: "metadata-only",
  actions: Object.freeze([
    action("run-full-self-check", "diagnostic", "运行完整自检", "重新收集环境、服务、账号池和上游的只读证据。", false),
    action("repair-wsl", "local-repair", "修复 WSL 运行环境", "执行客户端内置的受控 WSL 检测与修复流程。", true),
    action("restart-docker-engine", "local-repair", "重启 Docker 引擎", "重启受支持发行版中的 Docker 服务，不删除数据卷。", true),
    action("restart-sub2api", "local-repair", "重启 Sub2API 服务", "仅重启 Sub2API 容器并重新验证健康状态。", true),
    action("repair-service-binding", "local-repair", "修复服务端口", "检查本机端口绑定并应用客户端已验证的配置。", true),
    action("sign-in-admin", "guided", "重新登录管理端", "打开 Sub2API 管理登录页面，不读取或导出密码。", false),
    action("review-api-credentials", "guided", "检查 API 凭据", "引导检查当前客户端使用的凭据是否有效。", false),
    action("review-api-endpoint", "guided", "检查 API 地址", "确认 Codex 使用的是客户端代理地址和正确路径。", false),
    action("reduce-request-size", "guided", "缩小请求", "提示检查上下文或附件大小，避免超过服务限制。", false),
    action("review-account-pool", "guided", "检查账号池", "显示脱敏后的账号聚合状态并提示补充可用账号。", false),
    action("retry-after-backoff", "retry", "稍后重试", "等待限流窗口结束后再次进行请求。", false),
    action("retest-proxy", "diagnostic", "复测代理网络", "通过已配置端口进行只读连通性和出口检查。", false),
    action("switch-network-mode", "guided", "切换网络模式", "在直连和已配置代理之间选择，不重建容器。", true),
    action("retry-upstream", "retry", "重试上游请求", "在上游供应商恢复后重新尝试，不修改本地环境。", false),
    action("export-support-bundle", "report", "导出诊断报告", "导出不含聊天正文和凭据的自包含支持包。", false),
  ].map((item) => Object.freeze(item))),
  faultMappings: Object.freeze([
    { faultCode: "conversation.environment.wsl-unavailable", actionIds: ["run-full-self-check", "repair-wsl", "export-support-bundle"] },
    { faultCode: "conversation.environment.docker-unavailable", actionIds: ["run-full-self-check", "restart-docker-engine", "export-support-bundle"] },
    { faultCode: "conversation.service.unhealthy", actionIds: ["run-full-self-check", "restart-sub2api", "repair-service-binding", "export-support-bundle"] },
    { faultCode: "conversation.auth.invalid-credential", actionIds: ["sign-in-admin", "review-api-credentials", "export-support-bundle"] },
    { faultCode: "conversation.auth.forbidden", actionIds: ["sign-in-admin", "review-api-credentials", "export-support-bundle"] },
    { faultCode: "conversation.request.invalid", actionIds: ["review-api-endpoint", "run-full-self-check", "export-support-bundle"] },
    { faultCode: "conversation.request.endpoint-not-found", actionIds: ["review-api-endpoint", "restart-sub2api", "export-support-bundle"] },
    { faultCode: "conversation.request.method-not-allowed", actionIds: ["review-api-endpoint", "export-support-bundle"] },
    { faultCode: "conversation.request.too-large", actionIds: ["reduce-request-size", "review-api-endpoint", "export-support-bundle"] },
    { faultCode: "conversation.request.unprocessable", actionIds: ["review-api-endpoint", "export-support-bundle"] },
    { faultCode: "conversation.account.rate-limited", actionIds: ["review-account-pool", "retry-after-backoff", "export-support-bundle"] },
    { faultCode: "conversation.upstream.rate-limited", actionIds: ["retry-after-backoff", "retry-upstream", "export-support-bundle"] },
    { faultCode: "conversation.rate-limit.ambiguous", actionIds: ["run-full-self-check", "review-account-pool", "retry-after-backoff", "export-support-bundle"] },
    { faultCode: "conversation.service.internal-error", actionIds: ["run-full-self-check", "restart-sub2api", "export-support-bundle"] },
    { faultCode: "conversation.service.unavailable", actionIds: ["run-full-self-check", "restart-sub2api", "export-support-bundle"] },
    { faultCode: "conversation.account.unavailable", actionIds: ["review-account-pool", "retry-after-backoff", "export-support-bundle"] },
    { faultCode: "conversation.proxy.unavailable", actionIds: ["retest-proxy", "switch-network-mode", "export-support-bundle"] },
    { faultCode: "conversation.upstream.unavailable", actionIds: ["retry-upstream", "run-full-self-check", "export-support-bundle"] },
    { faultCode: "conversation.unavailable.ambiguous", actionIds: ["run-full-self-check", "retest-proxy", "export-support-bundle"] },
    { faultCode: "conversation.transport.timeout", actionIds: ["run-full-self-check", "retest-proxy", "retry-upstream", "export-support-bundle"] },
    { faultCode: "conversation.transport.unreachable", actionIds: ["run-full-self-check", "repair-service-binding", "retest-proxy", "export-support-bundle"] },
    { faultCode: "conversation.transport.aborted", actionIds: ["run-full-self-check", "retry-upstream", "export-support-bundle"] },
    { faultCode: "conversation.observation.not-captured", actionIds: ["run-full-self-check", "export-support-bundle"] },
  ].map((item) => Object.freeze({
    ...item,
    actionIds: Object.freeze([...item.actionIds] as RemediationActionId[]),
  }))),
});

/** Validate a policy loaded from a packaged resource before using it. */
export function createRemediationPolicy(document: unknown = DEFAULT_REMEDIATION_POLICY): RemediationPolicy {
  return new RemediationPolicy(parsePolicy(document));
}

export class RemediationPolicy {
  private readonly byFaultCode: ReadonlyMap<string, readonly RemediationActionId[]>;
  private readonly byActionId: ReadonlyMap<RemediationActionId, RemediationAction>;

  constructor(readonly document: RemediationPolicyDocument = parsePolicy(DEFAULT_REMEDIATION_POLICY)) {
    this.byFaultCode = new Map(document.faultMappings.map((mapping) => [mapping.faultCode, mapping.actionIds]));
    this.byActionId = new Map(document.actions.map((item) => [item.actionId, item]));
  }

  action(actionIdValue: RemediationActionId): RemediationAction {
    const item = this.byActionId.get(actionIdValue);
    if (!item) throw new RemediationPolicyError("Unknown remediation actionId");
    return item;
  }

  actionsForFault(faultCode: string): readonly RemediationActionId[] {
    if (!FAULT_CODE_PATTERN.test(faultCode)) return Object.freeze([]);
    return this.byFaultCode.get(faultCode) ?? Object.freeze([]);
  }

  /**
   * Parse the only shape accepted from an external AI.  Deliberately reject
   * explanations, shell commands, scripts, and unknown fields here.
   */
  validateAiSuggestion(value: unknown): AiRemediationSuggestion {
    if (!isRecord(value)) throw new RemediationPolicyError("AI remediation suggestion must be an object");
    exactKeys(value, ["schemaVersion", "actionIds"], "AI remediation suggestion");
    if (value.schemaVersion !== 1 || !Array.isArray(value.actionIds) || value.actionIds.length > 8) {
      throw new RemediationPolicyError("Invalid AI remediation suggestion");
    }
    const ids = value.actionIds.map(actionId);
    if (new Set(ids).size !== ids.length) throw new RemediationPolicyError("AI remediation suggestion repeats an action");
    return Object.freeze({ schemaVersion: 1, actionIds: Object.freeze(ids) });
  }
}

export function validateAiRemediationSuggestion(
  value: unknown,
  policy: RemediationPolicy = createRemediationPolicy(),
): AiRemediationSuggestion {
  return policy.validateAiSuggestion(value);
}
