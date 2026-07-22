import {
  isApiFailureObservation,
  type ApiFailureObservation,
  type ApiObservationCode,
} from "./api-observation-gateway.js";
import {
  createRemediationPolicy,
  type RemediationActionId,
  type RemediationPolicy,
} from "./remediation-policy.js";

export type ConversationFaultLayer =
  | "windows-wsl"
  | "docker-compose"
  | "sub2api-service"
  | "authentication"
  | "client-request"
  | "account-pool"
  | "proxy-network"
  | "upstream-provider"
  | "ambiguous";

export type Http503Kind = "service" | "account" | "proxy" | "upstream" | "ambiguous";
export type DiagnosisConfidence = "high" | "medium" | "low";

export interface ConversationEnvironmentEvidence {
  wslInstalled?: boolean | null;
  wslRunning?: boolean | null;
  dockerDaemonReady?: boolean | null;
  composeAvailable?: boolean | null;
  containerRunning?: boolean | null;
  serviceHealthy?: boolean | null;
}

export interface ConversationAccountEvidence {
  total?: number | null;
  active?: number | null;
  activeAndSchedulable?: number | null;
  rateLimited?: number | null;
  quotaExhausted?: number | null;
  overloaded?: number | null;
}

export interface ConversationProxyEvidence {
  mode?: "direct" | "clash" | null;
  localReady?: boolean | null;
  egressReady?: boolean | null;
}

export interface ConversationUpstreamEvidence {
  sampleSize?: number | null;
  errorCount?: number | null;
  status429Count?: number | null;
  status503Count?: number | null;
  healthScore?: number | null;
  thresholdBreached?: boolean | null;
}

/** Only aggregate, already-redacted evidence may enter this classifier. */
export interface ConversationDiagnosisEvidence {
  environment?: ConversationEnvironmentEvidence;
  adminSession?: "valid" | "invalid" | "unavailable" | "not-checked";
  accountPool?: ConversationAccountEvidence;
  proxy?: ConversationProxyEvidence;
  upstream?: ConversationUpstreamEvidence;
}

/** Alias kept intentionally small for main-process integration. */
export type ConversationEvidence = ConversationDiagnosisEvidence;

export interface ConversationDiagnosisInput {
  observation: ApiFailureObservation;
  evidence?: ConversationDiagnosisEvidence;
}

export interface UnobservedConversationDiagnosisInput {
  evidence?: ConversationDiagnosisEvidence;
}

export interface ConversationDiagnosis {
  schemaVersion: 1;
  incidentKind: "codex-conversation-failure";
  privacyLevel: "metadata-only";
  faultCode: string;
  faultLayer: ConversationFaultLayer;
  confidence: DiagnosisConfidence;
  httpStatus: number | null;
  http503Kind: Http503Kind | null;
  summary: string;
  reasonCodes: readonly string[];
  recommendedActionIds: readonly RemediationActionId[];
}

const MAX_COUNT = Number.MAX_SAFE_INTEGER;
const HTTP_CODES: ReadonlyMap<ApiObservationCode, number> = new Map([
  ["http.400", 400],
  ["http.401", 401],
  ["http.403", 403],
  ["http.404", 404],
  ["http.405", 405],
  ["http.413", 413],
  ["http.422", 422],
  ["http.429", 429],
  ["http.500", 500],
  ["http.503", 503],
]);

const CODE_PATTERN = /^[a-z][a-z0-9.-]{2,127}$/;

function boundedCount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_COUNT ? value : null;
}

function boundedPercent(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function bool(value: boolean | null | undefined): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function exactEvidence(value: ConversationDiagnosisEvidence | undefined): ConversationDiagnosisEvidence {
  if (!value) return {};
  // Copy only the fields defined by this module.  This prevents accidental
  // inclusion of a server payload if a caller forwards an unchecked object.
  const environment = value.environment ? {
    ...(typeof value.environment.wslInstalled === "boolean" ? { wslInstalled: value.environment.wslInstalled } : {}),
    ...(typeof value.environment.wslRunning === "boolean" ? { wslRunning: value.environment.wslRunning } : {}),
    ...(typeof value.environment.dockerDaemonReady === "boolean" ? { dockerDaemonReady: value.environment.dockerDaemonReady } : {}),
    ...(typeof value.environment.composeAvailable === "boolean" ? { composeAvailable: value.environment.composeAvailable } : {}),
    ...(typeof value.environment.containerRunning === "boolean" ? { containerRunning: value.environment.containerRunning } : {}),
    ...(typeof value.environment.serviceHealthy === "boolean" ? { serviceHealthy: value.environment.serviceHealthy } : {}),
  } : undefined;
  const accountPool = value.accountPool ? {
    ...(boundedCount(value.accountPool.total) === null ? {} : { total: boundedCount(value.accountPool.total) }),
    ...(boundedCount(value.accountPool.active) === null ? {} : { active: boundedCount(value.accountPool.active) }),
    ...(boundedCount(value.accountPool.activeAndSchedulable) === null ? {} : { activeAndSchedulable: boundedCount(value.accountPool.activeAndSchedulable) }),
    ...(boundedCount(value.accountPool.rateLimited) === null ? {} : { rateLimited: boundedCount(value.accountPool.rateLimited) }),
    ...(boundedCount(value.accountPool.quotaExhausted) === null ? {} : { quotaExhausted: boundedCount(value.accountPool.quotaExhausted) }),
    ...(boundedCount(value.accountPool.overloaded) === null ? {} : { overloaded: boundedCount(value.accountPool.overloaded) }),
  } : undefined;
  const proxy = value.proxy ? {
    ...(value.proxy.mode === "direct" || value.proxy.mode === "clash" ? { mode: value.proxy.mode } : {}),
    ...(typeof value.proxy.localReady === "boolean" ? { localReady: value.proxy.localReady } : {}),
    ...(typeof value.proxy.egressReady === "boolean" ? { egressReady: value.proxy.egressReady } : {}),
  } : undefined;
  const upstream = value.upstream ? {
    ...(boundedCount(value.upstream.sampleSize) === null ? {} : { sampleSize: boundedCount(value.upstream.sampleSize) }),
    ...(boundedCount(value.upstream.errorCount) === null ? {} : { errorCount: boundedCount(value.upstream.errorCount) }),
    ...(boundedCount(value.upstream.status429Count) === null ? {} : { status429Count: boundedCount(value.upstream.status429Count) }),
    ...(boundedCount(value.upstream.status503Count) === null ? {} : { status503Count: boundedCount(value.upstream.status503Count) }),
    ...(boundedPercent(value.upstream.healthScore) === null ? {} : { healthScore: boundedPercent(value.upstream.healthScore) }),
    ...(typeof value.upstream.thresholdBreached === "boolean" ? { thresholdBreached: value.upstream.thresholdBreached } : {}),
  } : undefined;
  return {
    ...(environment ? { environment } : {}),
    ...(value.adminSession === "valid" || value.adminSession === "invalid" || value.adminSession === "unavailable" || value.adminSession === "not-checked"
      ? { adminSession: value.adminSession }
      : {}),
    ...(accountPool ? { accountPool } : {}),
    ...(proxy ? { proxy } : {}),
    ...(upstream ? { upstream } : {}),
  };
}

function statusFor(observation: ApiFailureObservation): number | null {
  return HTTP_CODES.get(observation.code) ?? null;
}

function environmentFault(evidence: ConversationDiagnosisEvidence): {
  faultCode: string;
  faultLayer: ConversationFaultLayer;
  confidence: DiagnosisConfidence;
  reasonCodes: readonly string[];
} | null {
  const environment = evidence.environment;
  if (!environment) return null;
  if (environment.wslInstalled === false || environment.wslRunning === false) {
    return {
      faultCode: "conversation.environment.wsl-unavailable",
      faultLayer: "windows-wsl",
      confidence: "high",
      reasonCodes: Object.freeze([environment.wslInstalled === false ? "wsl-not-installed" : "wsl-not-running"]),
    };
  }
  if (environment.dockerDaemonReady === false || environment.composeAvailable === false || environment.containerRunning === false) {
    return {
      faultCode: "conversation.environment.docker-unavailable",
      faultLayer: "docker-compose",
      confidence: "high",
      reasonCodes: Object.freeze([
        ...(environment.dockerDaemonReady === false ? ["docker-daemon-not-ready"] : []),
        ...(environment.composeAvailable === false ? ["compose-not-available"] : []),
        ...(environment.containerRunning === false ? ["container-not-running"] : []),
      ]),
    };
  }
  if (environment.serviceHealthy === false) {
    return {
      faultCode: "conversation.service.unhealthy",
      faultLayer: "sub2api-service",
      confidence: "high",
      reasonCodes: Object.freeze(["health-check-failed"]),
    };
  }
  return null;
}

function accountUnavailable(evidence: ConversationDiagnosisEvidence): boolean {
  const account = evidence.accountPool;
  return account?.activeAndSchedulable === 0
    || (account?.total !== undefined && account.total !== null && account.total === 0);
}

function accountHasCapacity(evidence: ConversationDiagnosisEvidence): boolean | null {
  const count = evidence.accountPool?.activeAndSchedulable;
  return count === undefined || count === null ? null : count > 0;
}

function proxyUnavailable(evidence: ConversationDiagnosisEvidence): boolean {
  const proxy = evidence.proxy;
  if (!proxy) return false;
  if (proxy.egressReady === false) return true;
  return proxy.mode === "clash" && proxy.localReady === false;
}

function proxyReady(evidence: ConversationDiagnosisEvidence): boolean | null {
  const proxy = evidence.proxy;
  if (!proxy) return null;
  if (proxy.egressReady === false) return false;
  if (proxy.mode === "direct") return proxy.egressReady === true ? true : null;
  if (proxy.localReady === false) return false;
  if (proxy.localReady === true && proxy.egressReady === true) return true;
  return null;
}

function upstreamEvidence(evidence: ConversationDiagnosisEvidence): boolean {
  const upstream = evidence.upstream;
  if (!upstream) return false;
  const sample = upstream.sampleSize ?? 0;
  return sample >= 10 && (
    (upstream.status503Count ?? 0) > 0
    || (upstream.errorCount ?? 0) > 0
    || upstream.thresholdBreached === true
    || (upstream.healthScore !== null && upstream.healthScore !== undefined && upstream.healthScore < 70)
  );
}

function classify503(evidence: ConversationDiagnosisEvidence): {
  kind: Http503Kind;
  faultCode: string;
  faultLayer: ConversationFaultLayer;
  confidence: DiagnosisConfidence;
  reasonCodes: readonly string[];
} {
  const environment = environmentFault(evidence);
  if (environment) {
    return {
      kind: "service",
      faultCode: environment.faultCode === "conversation.environment.wsl-unavailable"
        ? environment.faultCode
        : environment.faultCode === "conversation.environment.docker-unavailable"
          ? environment.faultCode
          : "conversation.service.unavailable",
      faultLayer: environment.faultLayer,
      confidence: environment.confidence,
      reasonCodes: environment.reasonCodes,
    };
  }
  if (accountUnavailable(evidence)) {
    const account = evidence.accountPool;
    return {
      kind: "account",
      faultCode: "conversation.account.unavailable",
      faultLayer: "account-pool",
      confidence: "high",
      reasonCodes: Object.freeze([
        ...(account?.total === 0 ? ["account-pool-empty"] : []),
        ...(account?.activeAndSchedulable === 0 ? ["no-schedulable-account"] : []),
        ...(account?.quotaExhausted && account.quotaExhausted > 0 ? ["quota-exhausted"] : []),
        ...(account?.rateLimited && account.rateLimited > 0 ? ["accounts-rate-limited"] : []),
      ]),
    };
  }
  if (proxyUnavailable(evidence)) {
    return {
      kind: "proxy",
      faultCode: "conversation.proxy.unavailable",
      faultLayer: "proxy-network",
      confidence: "high",
      reasonCodes: Object.freeze([
        ...(evidence.proxy?.localReady === false ? ["proxy-local-unavailable"] : []),
        ...(evidence.proxy?.egressReady === false ? ["proxy-egress-unavailable"] : []),
      ]),
    };
  }
  const capacity = accountHasCapacity(evidence);
  const proxyState = proxyReady(evidence);
  if (evidence.environment?.serviceHealthy === true && capacity === true && proxyState === true && upstreamEvidence(evidence)) {
    return {
      kind: "upstream",
      faultCode: "conversation.upstream.unavailable",
      faultLayer: "upstream-provider",
      confidence: "high",
      reasonCodes: Object.freeze(["upstream-error-evidence"]),
    };
  }
  return {
    kind: "ambiguous",
    faultCode: "conversation.unavailable.ambiguous",
    faultLayer: "ambiguous",
    confidence: "low",
    reasonCodes: Object.freeze(["insufficient-separating-evidence"]),
  };
}

function genericTransport(
  observation: ApiFailureObservation,
  evidence: ConversationDiagnosisEvidence,
): {
  faultCode: string;
  faultLayer: ConversationFaultLayer;
  confidence: DiagnosisConfidence;
  reasonCodes: readonly string[];
} {
  const environment = environmentFault(evidence);
  if (environment) return environment;
  if (proxyUnavailable(evidence)) {
    return {
      faultCode: "conversation.proxy.unavailable",
      faultLayer: "proxy-network",
      confidence: "high",
      reasonCodes: Object.freeze(["proxy-unavailable"]),
    };
  }
  if (observation.code === "transport.timeout" && evidence.environment?.serviceHealthy === true && accountHasCapacity(evidence) === true && proxyReady(evidence) === true && upstreamEvidence(evidence)) {
    return {
      faultCode: "conversation.transport.timeout",
      faultLayer: "upstream-provider",
      confidence: "medium",
      reasonCodes: Object.freeze(["upstream-timeout-likely"]),
    };
  }
  if (observation.code === "transport.aborted") {
    return {
      faultCode: "conversation.transport.aborted",
      faultLayer: "ambiguous",
      confidence: "medium",
      reasonCodes: Object.freeze(["client-request-aborted"]),
    };
  }
  return {
    faultCode: observation.code === "transport.timeout" ? "conversation.transport.timeout" : "conversation.transport.unreachable",
    faultLayer: "ambiguous",
    confidence: "low",
    reasonCodes: Object.freeze(["no-local-root-cause-evidence"]),
  };
}

function fixedHttp(
  status: number,
  evidence: ConversationDiagnosisEvidence,
): {
  faultCode: string;
  faultLayer: ConversationFaultLayer;
  confidence: DiagnosisConfidence;
  reasonCodes: readonly string[];
  http503Kind: Http503Kind | null;
} {
  if (status === 401) return { faultCode: "conversation.auth.invalid-credential", faultLayer: "authentication", confidence: "high", reasonCodes: Object.freeze(["http-401"]), http503Kind: null };
  if (status === 403) return { faultCode: "conversation.auth.forbidden", faultLayer: "authentication", confidence: "high", reasonCodes: Object.freeze(["http-403"]), http503Kind: null };
  if (status === 400) return { faultCode: "conversation.request.invalid", faultLayer: "client-request", confidence: "high", reasonCodes: Object.freeze(["http-400"]), http503Kind: null };
  if (status === 404) return { faultCode: "conversation.request.endpoint-not-found", faultLayer: "client-request", confidence: "high", reasonCodes: Object.freeze(["http-404"]), http503Kind: null };
  if (status === 405) return { faultCode: "conversation.request.method-not-allowed", faultLayer: "client-request", confidence: "high", reasonCodes: Object.freeze(["http-405"]), http503Kind: null };
  if (status === 413) return { faultCode: "conversation.request.too-large", faultLayer: "client-request", confidence: "high", reasonCodes: Object.freeze(["http-413"]), http503Kind: null };
  if (status === 422) return { faultCode: "conversation.request.unprocessable", faultLayer: "client-request", confidence: "high", reasonCodes: Object.freeze(["http-422"]), http503Kind: null };
  if (status === 429) {
    if (accountUnavailable(evidence)) {
      return { faultCode: "conversation.account.rate-limited", faultLayer: "account-pool", confidence: "high", reasonCodes: Object.freeze(["account-capacity-exhausted", "http-429"]), http503Kind: null };
    }
    if ((evidence.upstream?.status429Count ?? 0) > 0 && upstreamEvidence(evidence)) {
      return { faultCode: "conversation.upstream.rate-limited", faultLayer: "upstream-provider", confidence: "medium", reasonCodes: Object.freeze(["upstream-429", "http-429"]), http503Kind: null };
    }
    return { faultCode: "conversation.rate-limit.ambiguous", faultLayer: "ambiguous", confidence: "low", reasonCodes: Object.freeze(["http-429"]), http503Kind: null };
  }
  if (status === 500) return { faultCode: "conversation.service.internal-error", faultLayer: "sub2api-service", confidence: "high", reasonCodes: Object.freeze(["http-500"]), http503Kind: null };
  if (status === 503) {
    const result = classify503(evidence);
    return { ...result, http503Kind: result.kind };
  }
  if (status >= 400 && status < 500) return { faultCode: "conversation.request.invalid", faultLayer: "client-request", confidence: "medium", reasonCodes: Object.freeze(["http-other-4xx"]), http503Kind: null };
  return { faultCode: "conversation.service.internal-error", faultLayer: "sub2api-service", confidence: "medium", reasonCodes: Object.freeze(["http-other-5xx"]), http503Kind: null };
}

function categorizedHttp(code: "http.other-4xx" | "http.other-5xx"): {
  faultCode: string;
  faultLayer: ConversationFaultLayer;
  confidence: DiagnosisConfidence;
  reasonCodes: readonly string[];
  http503Kind: null;
} {
  return code === "http.other-4xx"
    ? {
        faultCode: "conversation.request.invalid",
        faultLayer: "client-request",
        confidence: "medium",
        reasonCodes: Object.freeze(["http-other-4xx"]),
        http503Kind: null,
      }
    : {
        faultCode: "conversation.service.internal-error",
        faultLayer: "sub2api-service",
        confidence: "medium",
        reasonCodes: Object.freeze(["http-other-5xx"]),
        http503Kind: null,
      };
}

function userSummary(faultCode: string, kind: Http503Kind | null): string {
  if (faultCode === "conversation.environment.wsl-unavailable") return "Windows/WSL 运行环境不可用";
  if (faultCode === "conversation.environment.docker-unavailable") return "Docker 或容器没有正常运行";
  if (faultCode === "conversation.service.unhealthy") return "Sub2API 服务健康检查失败";
  if (faultCode === "conversation.auth.invalid-credential") return "登录凭据无效或已过期";
  if (faultCode === "conversation.auth.forbidden") return "当前凭据没有调用权限";
  if (faultCode === "conversation.request.endpoint-not-found") return "请求地址不存在，请检查 API 地址";
  if (faultCode === "conversation.request.method-not-allowed") return "请求方法与当前 API 不匹配";
  if (faultCode === "conversation.request.too-large") return "请求内容超过服务允许的大小";
  if (faultCode === "conversation.request.unprocessable") return "服务无法处理当前请求格式";
  if (faultCode === "conversation.request.invalid") return "请求参数或 API 地址无效";
  if (faultCode === "conversation.account.rate-limited" || faultCode === "conversation.account.unavailable") return "账号池当前没有可用账号";
  if (faultCode === "conversation.upstream.rate-limited") return "上游供应商正在限流";
  if (faultCode === "conversation.rate-limit.ambiguous") return "检测到限流，但暂时无法判断来自账号池还是上游供应商";
  if (faultCode === "conversation.service.internal-error") return "Sub2API 服务发生内部错误";
  if (faultCode === "conversation.proxy.unavailable") return "代理本地端口或出口网络不可用";
  if (faultCode === "conversation.upstream.unavailable") return "上游供应商请求质量异常";
  if (faultCode === "conversation.transport.timeout") return "请求超时，暂时无法判断具体故障层";
  if (faultCode === "conversation.transport.unreachable") return "无法连接到 Sub2API 服务";
  if (faultCode === "conversation.transport.aborted") return "请求在完成前被中断";
  if (faultCode === "conversation.observation.not-captured") return "本机链路当前未发现明确故障";
  if (kind === "service") return "服务暂时不可用";
  if (kind === "account") return "账号池暂时不可用";
  if (kind === "proxy") return "代理网络暂时不可用";
  if (kind === "upstream") return "上游供应商暂时不可用";
  return "服务返回不可用，现有证据不足以确定原因";
}

export class ConversationClassifier {
  constructor(private readonly policy: RemediationPolicy = createRemediationPolicy()) {}

  classify(input: ConversationDiagnosisInput): ConversationDiagnosis {
    if (!input || !isApiFailureObservation(input.observation)) {
      throw new TypeError("Conversation diagnosis requires a valid metadata-only observation");
    }
    const evidence = exactEvidence(input.evidence);
    const status = statusFor(input.observation);
    const fixed = input.observation.code === "http.other-4xx" || input.observation.code === "http.other-5xx"
      ? categorizedHttp(input.observation.code)
      : status === null
        ? { ...genericTransport(input.observation, evidence), http503Kind: null as Http503Kind | null }
        : fixedHttp(status, evidence);
    if (!CODE_PATTERN.test(fixed.faultCode)) throw new Error("Classifier produced an invalid fault code");
    const actionIds = this.policy.actionsForFault(fixed.faultCode);
    return Object.freeze({
      schemaVersion: 1,
      incidentKind: "codex-conversation-failure",
      privacyLevel: "metadata-only",
      faultCode: fixed.faultCode,
      faultLayer: fixed.faultLayer,
      confidence: fixed.confidence,
      httpStatus: status,
      http503Kind: fixed.http503Kind,
      summary: userSummary(fixed.faultCode, fixed.http503Kind),
      reasonCodes: Object.freeze([...fixed.reasonCodes]),
      recommendedActionIds: Object.freeze([...actionIds]),
    });
  }

  classifyWithoutObservation(input: UnobservedConversationDiagnosisInput = {}): ConversationDiagnosis {
    const evidence = exactEvidence(input.evidence);
    const separated = classify503(evidence);
    const fixed = separated.kind === "ambiguous"
      ? {
          faultCode: "conversation.observation.not-captured",
          faultLayer: "ambiguous" as const,
          confidence: "low" as const,
          reasonCodes: Object.freeze(["conversation-status-not-captured"]),
        }
      : {
          faultCode: separated.faultCode,
          faultLayer: separated.faultLayer,
          confidence: separated.confidence,
          reasonCodes: Object.freeze([...separated.reasonCodes, "conversation-status-not-captured"]),
        };
    const actionIds = this.policy.actionsForFault(fixed.faultCode);
    return Object.freeze({
      schemaVersion: 1,
      incidentKind: "codex-conversation-failure",
      privacyLevel: "metadata-only",
      faultCode: fixed.faultCode,
      faultLayer: fixed.faultLayer,
      confidence: fixed.confidence,
      httpStatus: null,
      http503Kind: null,
      summary: `本机链路检查结果：${userSummary(fixed.faultCode, null)}；但未捕获该次对话的 HTTP 状态码`,
      reasonCodes: fixed.reasonCodes,
      recommendedActionIds: Object.freeze([...actionIds]),
    });
  }
}

export function classifyConversationFailure(
  input: ConversationDiagnosisInput,
  policy: RemediationPolicy = createRemediationPolicy(),
): ConversationDiagnosis {
  return new ConversationClassifier(policy).classify(input);
}

export function classifyConversationWithoutObservation(
  input: UnobservedConversationDiagnosisInput = {},
  policy: RemediationPolicy = createRemediationPolicy(),
): ConversationDiagnosis {
  return new ConversationClassifier(policy).classifyWithoutObservation(input);
}

export const diagnoseConversationFailure = classifyConversationFailure;
