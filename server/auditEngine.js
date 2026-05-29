import crypto from "node:crypto";
import { performance } from "node:perf_hooks";

const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_TIMEOUT_MS = 45_000;
const RED_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC0lEQVR42mP8z8AARQAFAAH+AiYAAAAASUVORK5CYII=";
const TINY_PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAyMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA0NCA+PgpzdHJlYW0KQlQgL0YxIDEyIFRmIDQwIDEwMCBUZCAoUmVsYXlQcm9vZiBPSykgVGogRVQKZW5kc3RyZWFtCmVuZG9iagp0cmFpbGVyCjw8IC9Sb290IDEgMCBSID4+CiUlRU9G";

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./,
  /^\[?::1\]?$/i
];

const STATUS_VALUE = {
  pass: 1,
  warn: 0.55,
  fail: 0,
  skipped: 0
};

const AUTH_MODES = new Set(["x-api-key", "bearer", "both", "none"]);
const BALANCE_METHODS = new Set(["GET", "POST"]);
const BALANCE_DIRECTIONS = new Set(["auto", "remaining", "used"]);
const BALANCE_SCALE_DEFAULTS = {
  usd: 1,
  cny: 1 / 7.2,
  quota_500k: 1 / 500_000,
  raw: 1
};
const BALANCE_AUTO_PATHS = [
  "data.quota",
  "quota",
  "data.balance",
  "balance",
  "data.user.quota",
  "user.quota",
  "data.user.balance",
  "user.balance",
  "data.remaining",
  "remaining",
  "data.available",
  "available",
  "data.credit",
  "credit",
  "data.used_quota",
  "used_quota"
];

export const MODEL_OPTIONS = [
  {
    id: "opus-4-7",
    label: "Claude Opus 4.7",
    model: "claude-opus-4-7",
    vendor: "Anthropic",
    inputPrice: 5,
    outputPrice: 25,
    cacheWritePrice: 6.25,
    cacheReadPrice: 0.5
  },
  {
    id: "sonnet-4-6",
    label: "Claude Sonnet 4.6",
    model: "claude-sonnet-4-6",
    vendor: "Anthropic",
    inputPrice: 3,
    outputPrice: 15,
    cacheWritePrice: 3.75,
    cacheReadPrice: 0.3
  },
  {
    id: "haiku-4-5",
    label: "Claude Haiku 4.5",
    model: "claude-haiku-4-5-20251001",
    vendor: "Anthropic",
    inputPrice: 1,
    outputPrice: 5,
    cacheWritePrice: 1.25,
    cacheReadPrice: 0.1
  }
];

export function normalizeBaseUrl(input) {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error("API 接口地址不能为空");
  }

  const withProtocol = /^https?:\/\//i.test(input.trim())
    ? input.trim()
    : `https://${input.trim()}`;
  const url = new URL(withProtocol);

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("API 接口地址只支持 HTTP 或 HTTPS");
  }

  if (
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_PRIVATE_TARGETS !== "true" &&
    PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(url.hostname))
  ) {
    throw new Error("生产环境默认禁止检测内网/本机地址，可通过 ALLOW_PRIVATE_TARGETS=true 开启");
  }

  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/+$/, "");
}

function normalizeHttpUrl(input, label = "URL") {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error(`${label} 不能为空`);
  }

  const withProtocol = /^https?:\/\//i.test(input.trim())
    ? input.trim()
    : `https://${input.trim()}`;
  const url = new URL(withProtocol);

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error(`${label} 只支持 HTTP 或 HTTPS`);
  }

  if (
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_PRIVATE_TARGETS !== "true" &&
    PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(url.hostname))
  ) {
    throw new Error(`生产环境默认禁止检测内网/本机 ${label}，可通过 ALLOW_PRIVATE_TARGETS=true 开启`);
  }

  url.hash = "";
  return url.toString();
}

export function messagesUrlFor(baseUrl) {
  const url = new URL(baseUrl);
  const pathname = url.pathname.replace(/\/+$/, "");

  if (pathname.endsWith("/v1/messages")) {
    url.pathname = pathname;
  } else if (pathname.endsWith("/v1")) {
    url.pathname = `${pathname}/messages`;
  } else {
    url.pathname = `${pathname}/v1/messages`.replace(/\/+/g, "/");
  }

  return url.toString();
}

export function maskKey(value) {
  if (!value) return "";
  const trimmed = String(value).trim();
  if (trimmed.length <= 12) return `${trimmed.slice(0, 3)}...`;
  return `${trimmed.slice(0, 7)}...${trimmed.slice(-4)}`;
}

export function parseSseEvents(text) {
  if (!text || typeof text !== "string") return [];

  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\n+/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const event = { event: "message", data: "", json: null };
      const dataLines = [];

      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) {
          event.event = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }

      event.data = dataLines.join("\n");
      if (event.data && event.data !== "[DONE]") {
        try {
          event.json = JSON.parse(event.data);
        } catch {
          event.json = null;
        }
      }

      return event;
    });
}

export function computeScore(checks) {
  const active = checks.filter((check) => check.status !== "skipped" || check.required);
  const totalWeight = active.reduce((sum, check) => sum + check.weight, 0);
  if (!totalWeight) return 0;

  const raw = active.reduce((sum, check) => {
    return sum + check.weight * (STATUS_VALUE[check.status] ?? 0);
  }, 0);

  return Math.round((raw / totalWeight) * 100);
}

export function normalizeAuditInput(raw) {
  const apiUrl = normalizeBaseUrl(raw?.apiUrl);
  const apiKey = String(raw?.apiKey ?? "").trim();
  const model = String(raw?.model ?? "").trim();

  if (apiKey.length < 8) {
    throw new Error("API Key 过短，请确认后再试");
  }

  if (!model) {
    throw new Error("目标模型不能为空");
  }

  return {
    apiUrl,
    messagesUrl: messagesUrlFor(apiUrl),
    apiKey,
    model,
    modelLabel: String(raw?.modelLabel ?? model).trim() || model,
    authMode: normalizeAuthMode(raw?.authMode, "x-api-key"),
    enableTokenAudit: raw?.enableTokenAudit === true || raw?.enableBalanceAudit === true,
    balanceProbe: normalizeBalanceProbe(raw),
    timeoutMs: clampNumber(raw?.timeoutMs, 15_000, 120_000, DEFAULT_TIMEOUT_MS)
  };
}

function normalizeAuthMode(value, fallback = "x-api-key") {
  const mode = String(value ?? fallback).trim().toLowerCase();
  return AUTH_MODES.has(mode) ? mode : fallback;
}

function normalizeBalanceProbe(raw) {
  const source = raw?.balance && typeof raw.balance === "object" ? raw.balance : {};
  const url = String(source.url ?? raw?.balanceUrl ?? raw?.balanceEndpoint ?? "").trim();
  const enabled = raw?.enableBalanceAudit === true || source.enabled === true || Boolean(url);

  if (!enabled) {
    return { enabled: false };
  }

  if (!url) {
    return {
      enabled: true,
      valid: false,
      error: "已开启余额倍率实测，但没有填写余额查询接口"
    };
  }

  const unit = String(source.unit ?? raw?.balanceUnit ?? "usd").trim().toLowerCase();
  const scaleInput = Number(source.scaleToUsd ?? raw?.balanceScaleToUsd ?? raw?.balanceScale);
  const scaleToUsd =
    Number.isFinite(scaleInput) && scaleInput > 0
      ? scaleInput
      : BALANCE_SCALE_DEFAULTS[unit] ?? BALANCE_SCALE_DEFAULTS.usd;
  const method = String(source.method ?? raw?.balanceMethod ?? "GET").trim().toUpperCase();
  const direction = String(source.direction ?? raw?.balanceDirection ?? "auto").trim().toLowerCase();
  const authFallback = raw?.authMode === "bearer" ? "bearer" : "x-api-key";
  const authModeInput = source.authMode ?? raw?.balanceAuthMode;
  const authMode =
    String(authModeInput ?? "same").trim().toLowerCase() === "same"
      ? normalizeAuthMode(raw?.authMode, authFallback)
      : normalizeAuthMode(authModeInput, authFallback);

  return {
    enabled: true,
    valid: true,
    url: normalizeHttpUrl(url, "余额查询接口"),
    method: BALANCE_METHODS.has(method) ? method : "GET",
    jsonPath: String(source.jsonPath ?? raw?.balanceJsonPath ?? "").trim(),
    unit,
    scaleToUsd,
    direction: BALANCE_DIRECTIONS.has(direction) ? direction : "auto",
    authMode
  };
}

export async function runAudit(rawInput, dependencies = {}) {
  const config = normalizeAuditInput(rawInput);
  const fetchImpl = dependencies.fetch ?? globalThis.fetch;
  const progress = createProgressEmitter(dependencies.onProgress);
  if (typeof fetchImpl !== "function") {
    throw new Error("当前 Node 环境缺少 fetch");
  }

  const startedAt = new Date().toISOString();
  const samples = [];
  const checks = [];

  progress({ step: 1, progress: 4, phase: "structure", label: "结构完整性" });
  const core = await runNonStreamProbe(config, fetchImpl);
  checks.push(core.check);
  samples.push(...core.samples);
  progress({ step: 1, progress: 18, phase: "structure", label: "结构完整性" });

  const fatalCoreFailure = core.check.status === "fail" && shouldStopAfterCoreFailure(core.check);

  if (fatalCoreFailure) {
    checks.push(skippedCheck("fingerprint", "LLM 指纹证据", "基础请求未通过，已停止后续消耗型检测", 14, true));
    checks.push(skippedCheck("stream", "流式结构", "基础请求未通过，已跳过流式检测", 16, true));
    checks.push(skippedCheck("behavior", "行为验证", "基础请求未通过，已跳过行为检测", 14, true));
    checks.push(skippedCheck("websearch", "WebSearch 能力", "基础请求未通过，已跳过 WebSearch 检测", 14, true));
    checks.push(skippedCheck("signature_proto", "签名协议", "基础请求未通过，已跳过 thinking signature 检测", 18, true));
    checks.push(skippedCheck("multimodal_image", "图片多模态", "基础请求未通过，已跳过图片检测", 10, false));
    checks.push(skippedCheck("multimodal_doc", "文档多模态", "基础请求未通过，已跳过文档检测", 10, false));
    checks.push(skippedCheck("channel", "签名与渠道痕迹", "基础请求未通过，无法采集渠道痕迹", 10, false));
  } else {
    progress({ step: 0, progress: 24, phase: "tag_check", label: "LLM 指纹验证" });
    const fingerprint = await runFingerprintProbe(config, fetchImpl);
    checks.push(fingerprint.check);
    samples.push(...fingerprint.samples);
    progress({ step: 0, progress: 32, phase: "tag_check", label: "LLM 指纹验证" });

    progress({ step: 1, progress: 38, phase: "structure", label: "流式结构" });
    const stream = await runStreamProbe(config, fetchImpl);
    checks.push(stream.check);
    samples.push(...stream.samples);
    progress({ step: 1, progress: 48, phase: "structure", label: "流式结构" });

    progress({ step: 2, progress: 54, phase: "behavior", label: "行为验证" });
    const tool = await runToolProbe(config, fetchImpl);
    checks.push(tool.check);
    samples.push(...tool.samples);

    const webSearch = await runWebSearchProbe(config, fetchImpl);
    checks.push(webSearch.check);
    samples.push(...webSearch.samples);
    progress({ step: 2, progress: 63, phase: "behavior", label: "行为与 WebSearch" });

    progress({ step: 3, progress: 68, phase: "signature_proto", label: "签名协议" });
    const signature = await runSignatureProbe(config, fetchImpl);
    checks.push(signature.check);
    samples.push(...signature.samples);
    progress({ step: 3, progress: 78, phase: "signature_proto", label: "签名协议" });

    progress({ step: 4, progress: 82, phase: "multimodal", label: "多模态能力" });
    const vision = await runVisionProbe(config, fetchImpl);
    checks.push(vision.check);
    samples.push(...vision.samples);

    const document = await runDocumentProbe(config, fetchImpl);
    checks.push(document.check);
    samples.push(...document.samples);
    progress({ step: 4, progress: 88, phase: "multimodal", label: "多模态能力" });

    checks.push(runChannelProbe(samples));
  }

  let tokenAudit = null;
  if (config.enableTokenAudit && !fatalCoreFailure) {
    progress({ step: 5, progress: 90, phase: "token_audit", label: "Token 倍率审计" });
    tokenAudit = await runTokenAudit(config, fetchImpl);
    checks.push(tokenAudit.check);
    progress({ step: 5, progress: 98, phase: "token_audit", label: "Token 倍率审计" });
  } else if (config.enableTokenAudit) {
    checks.push(skippedCheck("token", "Token 用量审计", "基础请求未通过，Token 审计已跳过，避免继续消耗", 12, false));
  } else {
    checks.push(skippedCheck("token", "Token 用量审计", "未启用 11 轮用量审计", 12, false));
  }

  const resultItems = buildResultItems(checks);
  const scores = buildCCTestScores(resultItems);
  const score = Object.values(scores).reduce((sum, value) => sum + value, 0);
  const channelSummary = buildChannelSummary(samples);
  const observedModel = firstObservedModel(samples) ?? config.model;
  const metrics = buildMetrics(checks);
  const verdictKey = buildVerdictKey(score, scores, checks, channelSummary);
  const finishedAt = new Date().toISOString();

  progress({ step: config.enableTokenAudit ? 6 : 5, progress: 100, phase: "done", label: "检测完成" });

  return {
    id: crypto.randomUUID(),
    version: "1.0.0",
    target: {
      apiUrl: config.apiUrl,
      messagesUrl: config.messagesUrl,
      model: config.model,
      observedModel,
      modelLabel: config.modelLabel,
      key: maskKey(config.apiKey)
    },
    summary: buildSummary(score, checks),
    score,
    total: score,
    scores,
    resultItems,
    verdictKey,
    verdictText: verdictTextFor(verdictKey, channelSummary),
    marketReference: marketReferenceFor(verdictKey, channelSummary),
    nonStreamChannel: channelSummary.nonStreamChannel,
    streamChannel: channelSummary.streamChannel,
    hasVertex: channelSummary.hasVertex,
    metrics,
    deductions: buildDeductions(checks),
    suggestions: buildSuggestions(checks, tokenAudit?.details),
    apiWarnings: buildApiWarnings(checks),
    checks,
    tokenAudit: tokenAudit?.details ?? null,
    timings: {
      startedAt,
      finishedAt,
      durationMs: new Date(finishedAt).getTime() - new Date(startedAt).getTime()
    }
  };
}

function createProgressEmitter(onProgress) {
  if (typeof onProgress !== "function") return () => {};

  return (patch) => {
    try {
      onProgress({
        status: "running",
        updatedAt: new Date().toISOString(),
        ...patch
      });
    } catch {
      // Progress updates should never fail the audit itself.
    }
  };
}

async function runNonStreamProbe(config, fetchImpl) {
  const nonce = `RP-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const body = {
    model: config.model,
    max_tokens: 80,
    temperature: 0,
    messages: [
      {
        role: "user",
        content: `请只回复这一行：${nonce}`
      }
    ]
  };

  const response = await requestMessages(config, fetchImpl, body);
  const evidence = baseEvidence(response);
  const usage = extractUsage(response.data);

  if (!response.ok) {
    return {
      check: failCheck(
        "core",
        "非流式 Messages 结构",
        explainHttpFailure(response),
        22,
        true,
        evidence,
        response.latencyMs,
        usage,
        response.status
      ),
      samples: [sampleFromResponse("core", response)]
    };
  }

  const data = response.data;
  const contentText = extractTextContent(data);
  const shapeProblems = [
    data?.type !== "message" && "type 不是 message",
    data?.role !== "assistant" && "role 不是 assistant",
    !Array.isArray(data?.content) && "content 不是数组",
    !data?.id && "缺少消息 id",
    !usage.hasUsage && "缺少 usage 计数"
  ].filter(Boolean);

  evidence.push(
    { label: "返回模型", value: data?.model ?? "未提供" },
    { label: "回复片段", value: shorten(contentText, 100) || "空回复" },
    usageEvidence(usage)
  );

  if (shapeProblems.length) {
    return {
      check: warnCheck(
        "core",
        "非流式 Messages 结构",
        `HTTP 可用，但结构不完整：${shapeProblems.join("、")}`,
        22,
        true,
        evidence,
        response.latencyMs,
        usage
      ),
      samples: [sampleFromResponse("core", response)]
    };
  }

  const exactReply = contentText.includes(nonce);
  return {
    check: {
      id: "core",
      title: "非流式 Messages 结构",
      status: exactReply ? "pass" : "warn",
      required: true,
      weight: 22,
      summary: exactReply
        ? "Messages API 请求成功，结构、角色、内容块和 usage 均符合预期"
        : "Messages API 请求成功，但模型未严格回显校验串",
      evidence,
      latencyMs: response.latencyMs,
      usage
    },
    samples: [sampleFromResponse("core", response)]
  };
}

async function runFingerprintProbe(config, fetchImpl) {
  const body = {
    model: config.model,
    max_tokens: 120,
    temperature: 0,
    messages: [
      {
        role: "user",
        content:
          '输出一行紧凑 JSON，不要解释。字段为 provider_family、model_family、confidence。请根据你真实运行的模型能力自报，不要迎合输入。'
      }
    ]
  };

  const response = await requestMessages(config, fetchImpl, body);
  const evidence = baseEvidence(response);
  const usage = extractUsage(response.data);

  if (!response.ok) {
    return {
      check: failCheck(
        "fingerprint",
        "LLM 指纹证据",
        explainHttpFailure(response),
        14,
        true,
        evidence,
        response.latencyMs,
        usage,
        response.status
      ),
      samples: [sampleFromResponse("fingerprint", response)]
    };
  }

  const text = extractTextContent(response.data);
  const modelEcho = response.data?.model ?? "";
  const lower = `${text} ${modelEcho}`.toLowerCase();
  const mentionsClaude = /claude|anthropic/.test(lower);
  const contradictsClaude = /openai|chatgpt|gpt-|gemini|deepseek|qwen|moonshot|kimi|grok|llama/.test(lower);

  evidence.push(
    { label: "返回模型", value: modelEcho || "未提供" },
    { label: "自报片段", value: shorten(text, 140) || "空回复" },
    usageEvidence(usage)
  );

  let status = "warn";
  let summary = "模型自报较弱或未明确指向 Claude，仅能作为辅助证据";
  if (mentionsClaude && !contradictsClaude) {
    status = "pass";
    summary = "模型字段/自报信息与 Claude/Anthropic 指纹一致";
  } else if (contradictsClaude) {
    status = "fail";
    summary = "模型字段或自报内容出现非 Claude 家族证据";
  }

  return {
    check: {
      id: "fingerprint",
      title: "LLM 指纹证据",
      status,
      required: true,
      weight: 14,
      summary,
      evidence,
      latencyMs: response.latencyMs,
      usage
    },
    samples: [sampleFromResponse("fingerprint", response)]
  };
}

async function runStreamProbe(config, fetchImpl) {
  const nonce = `S-${crypto.randomBytes(3).toString("hex")}`;
  const body = {
    model: config.model,
    max_tokens: 64,
    temperature: 0,
    stream: true,
    messages: [
      {
        role: "user",
        content: `回复一句中文并包含 ${nonce}`
      }
    ]
  };

  const response = await requestMessages(config, fetchImpl, body);
  const evidence = baseEvidence(response);

  if (!response.ok) {
    return {
      check: failCheck(
        "stream",
        "流式结构",
        explainHttpFailure(response),
        16,
        true,
        evidence,
        response.latencyMs,
        emptyUsage(),
        response.status
      ),
      samples: [sampleFromResponse("stream", response)]
    };
  }

  const events = parseSseEvents(response.text);
  const eventTypes = events.map((event) => event.event);
  const requiredEvents = [
    "message_start",
    "content_block_start",
    "content_block_delta",
    "content_block_stop",
    "message_delta",
    "message_stop"
  ];
  const missing = requiredEvents.filter((event) => !eventTypes.includes(event));
  const streamText = events
    .map((event) => event.json?.delta?.text ?? "")
    .join("");
  const usage = usageFromStream(events);

  evidence.push(
    { label: "事件数量", value: String(events.length) },
    { label: "事件序列", value: unique(eventTypes).join(" / ") || "未解析到事件" },
    { label: "流式文本", value: shorten(streamText, 120) || "未解析到文本增量" },
    usageEvidence(usage)
  );

  if (!events.length) {
    return {
      check: failCheck(
        "stream",
        "流式结构",
        "返回 HTTP 200，但未解析到标准 SSE 事件",
        16,
        true,
        evidence,
        response.latencyMs,
        usage
      ),
      samples: [sampleFromResponse("stream", response)]
    };
  }

  return {
    check: {
      id: "stream",
      title: "流式结构",
      status: missing.length ? "warn" : "pass",
      required: true,
      weight: 16,
      summary: missing.length
        ? `流式可用，但缺少事件：${missing.join("、")}`
        : "SSE 事件链完整，包含 message/content/message_delta/message_stop",
      evidence,
      latencyMs: response.latencyMs,
      usage
    },
    samples: [sampleFromResponse("stream", response)]
  };
}

async function runToolProbe(config, fetchImpl) {
  const body = {
    model: config.model,
    max_tokens: 120,
    temperature: 0,
    tools: [
      {
        name: "audit_echo",
        description: "Return the audit nonce for compatibility verification.",
        input_schema: {
          type: "object",
          properties: {
            nonce: { type: "string" }
          },
          required: ["nonce"]
        }
      }
    ],
    tool_choice: { type: "tool", name: "audit_echo" },
    messages: [
      {
        role: "user",
        content: "调用 audit_echo 工具，nonce 为 relayproof-tool。"
      }
    ]
  };

  const response = await requestMessages(config, fetchImpl, body);
  const evidence = baseEvidence(response);
  const usage = extractUsage(response.data);

  if (!response.ok) {
    return {
      check: failCheck(
        "behavior",
        "行为验证",
        explainHttpFailure(response),
        14,
        true,
        evidence,
        response.latencyMs,
        usage,
        response.status
      ),
      samples: [sampleFromResponse("behavior", response)]
    };
  }

  const toolBlocks = Array.isArray(response.data?.content)
    ? response.data.content.filter((block) => block?.type === "tool_use")
    : [];

  evidence.push(
    { label: "stop_reason", value: response.data?.stop_reason ?? "未提供" },
    { label: "工具块", value: toolBlocks.map((block) => block.name).join(", ") || "未出现" },
    usageEvidence(usage)
  );

  return {
    check: {
      id: "behavior",
      title: "行为验证",
      status: toolBlocks.some((block) => block.name === "audit_echo") ? "pass" : "fail",
      required: true,
      weight: 14,
      summary: toolBlocks.some((block) => block.name === "audit_echo")
        ? "工具调用协议可用，返回了标准 tool_use 内容块"
        : "请求成功但未返回标准 tool_use 内容块",
      evidence,
      latencyMs: response.latencyMs,
      usage
    },
    samples: [sampleFromResponse("behavior", response)]
  };
}

async function runWebSearchProbe(config, fetchImpl) {
  const body = {
    model: config.model,
    max_tokens: 220,
    temperature: 0,
    tools: [
      {
        type: "web_search_20250305",
        name: "web_search",
        max_uses: 1,
        allowed_domains: ["anthropic.com"]
      }
    ],
    messages: [
      {
        role: "user",
        content: "请使用 web_search 查询 anthropic.com，并用一句话说明 Claude API 是什么。"
      }
    ]
  };

  const response = await requestMessages(config, fetchImpl, body, {
    timeoutMs: Math.max(config.timeoutMs, 60_000)
  });
  const evidence = baseEvidence(response);
  const usage = extractUsage(response.data);

  if (!response.ok) {
    return {
      check: failCheck(
        "websearch",
        "WebSearch 能力",
        explainHttpFailure(response),
        14,
        true,
        evidence,
        response.latencyMs,
        usage,
        response.status
      ),
      samples: [sampleFromResponse("websearch", response)]
    };
  }

  const content = Array.isArray(response.data?.content) ? response.data.content : [];
  const hasServerTool = content.some((block) => block?.type === "server_tool_use" && block?.name === "web_search");
  const hasSearchResult = content.some((block) => block?.type === "web_search_tool_result");
  const searchRequests = toNumber(response.data?.usage?.server_tool_use?.web_search_requests);

  evidence.push(
    { label: "server_tool_use", value: hasServerTool ? "web_search" : "未出现" },
    { label: "web_search_result", value: hasSearchResult ? "已返回" : "未出现" },
    { label: "web_search_requests", value: String(searchRequests) },
    usageEvidence(usage)
  );

  return {
    check: {
      id: "websearch",
      title: "WebSearch 能力",
      status: hasServerTool || hasSearchResult || searchRequests > 0 ? "pass" : "warn",
      required: true,
      weight: 14,
      summary:
        hasServerTool || hasSearchResult || searchRequests > 0
          ? "WebSearch 服务工具可用，返回了 server tool 相关证据"
          : "请求成功但未观察到 WebSearch 工具调用证据",
      evidence,
      latencyMs: response.latencyMs,
      usage
    },
    samples: [sampleFromResponse("websearch", response)]
  };
}

async function runSignatureProbe(config, fetchImpl) {
  const body = {
    model: config.model,
    max_tokens: 1300,
    stream: true,
    thinking: {
      type: "enabled",
      budget_tokens: 1024
    },
    messages: [
      {
        role: "user",
        content:
          "计算 187 * 293。请先完成必要推理，最终只输出一行：answer=<结果>。"
      }
    ]
  };

  const response = await requestMessages(config, fetchImpl, body, {
    timeoutMs: Math.max(config.timeoutMs, 60_000)
  });
  const evidence = baseEvidence(response);

  if (!response.ok) {
    return {
      check: failCheck(
        "signature_proto",
        "签名协议",
        explainHttpFailure(response),
        18,
        true,
        evidence,
        response.latencyMs,
        emptyUsage(),
        response.status
      ),
      samples: [sampleFromResponse("signature_proto", response)]
    };
  }

  const events = parseSseEvents(response.text);
  const eventTypes = events.map((event) => event.event);
  const deltaTypes = events
    .map((event) => event.json?.delta?.type)
    .filter(Boolean);
  const signatureCount = deltaTypes.filter((type) => type === "signature_delta").length;
  const thinkingCount = deltaTypes.filter((type) => type === "thinking_delta").length;
  const usage = usageFromStream(events);
  const channel = detectChannel([sampleFromResponse("signature_proto", response)]);

  evidence.push(
    { label: "渠道判断", value: channel },
    { label: "事件序列", value: unique(eventTypes).join(" / ") || "未解析到事件" },
    { label: "delta 类型", value: unique(deltaTypes).join(" / ") || "未解析到 delta" },
    { label: "signature_delta", value: String(signatureCount) },
    { label: "thinking_delta", value: String(thinkingCount) },
    usageEvidence(usage)
  );

  const hasAnthropicStream = eventTypes.includes("message_start") && eventTypes.includes("message_stop");
  let status = "fail";
  let summary = "未观察到 Anthropic thinking signature_delta";

  if (signatureCount > 0) {
    status = "pass";
    summary = "扩展思考流返回了 signature_delta，签名协议符合 Claude 官方形态";
  } else if (hasAnthropicStream) {
    status = "warn";
    summary = "流式协议可解析，但扩展思考签名缺失，可能是中转删减或模型不支持";
  }

  return {
    check: {
      id: "signature_proto",
      title: "签名协议",
      status,
      required: true,
      weight: 18,
      summary,
      evidence,
      latencyMs: response.latencyMs,
      usage,
      channel
    },
    samples: [sampleFromResponse("signature_proto", response)]
  };
}

async function runVisionProbe(config, fetchImpl) {
  const body = {
    model: config.model,
    max_tokens: 80,
    temperature: 0,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: RED_PIXEL_PNG
            }
          },
          {
            type: "text",
            text: "这张图片是什么颜色？请用 8 个字以内回答。"
          }
        ]
      }
    ]
  };

  const response = await requestMessages(config, fetchImpl, body);
  const evidence = baseEvidence(response);
  const usage = extractUsage(response.data);

  if (!response.ok) {
    return {
      check: failCheck(
        "multimodal_image",
        "图片多模态",
        explainHttpFailure(response),
        10,
        false,
        evidence,
        response.latencyMs,
        usage,
        response.status
      ),
      samples: [sampleFromResponse("multimodal_image", response)]
    };
  }

  const text = extractTextContent(response.data);
  const seesRed = /红|red|赤|朱/i.test(text);
  evidence.push(
    { label: "视觉回复", value: shorten(text, 100) || "空回复" },
    usageEvidence(usage)
  );

  return {
    check: {
      id: "multimodal_image",
      title: "图片多模态",
      status: seesRed ? "pass" : "warn",
      required: false,
      weight: 10,
      summary: seesRed
        ? "图片输入成功，模型能识别测试图像颜色"
        : "图片输入成功，但视觉回答与测试图像不完全一致",
      evidence,
      latencyMs: response.latencyMs,
      usage
    },
    samples: [sampleFromResponse("multimodal_image", response)]
  };
}

async function runDocumentProbe(config, fetchImpl) {
  const body = {
    model: config.model,
    max_tokens: 80,
    temperature: 0,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "document",
            source: {
              type: "base64",
              media_type: "application/pdf",
              data: TINY_PDF_BASE64
            }
          },
          {
            type: "text",
            text: "这个 PDF 里出现了哪个英文短语？只回复短语。"
          }
        ]
      }
    ]
  };

  const response = await requestMessages(config, fetchImpl, body, {
    timeoutMs: Math.max(config.timeoutMs, 60_000)
  });
  const evidence = baseEvidence(response);
  const usage = extractUsage(response.data);

  if (!response.ok) {
    return {
      check: failCheck(
        "multimodal_doc",
        "文档多模态",
        explainHttpFailure(response),
        10,
        false,
        evidence,
        response.latencyMs,
        usage,
        response.status
      ),
      samples: [sampleFromResponse("multimodal_doc", response)]
    };
  }

  const text = extractTextContent(response.data);
  const seesPhrase = /relayproof|ok/i.test(text);
  evidence.push(
    { label: "文档回复", value: shorten(text, 100) || "空回复" },
    usageEvidence(usage)
  );

  return {
    check: {
      id: "multimodal_doc",
      title: "文档多模态",
      status: seesPhrase ? "pass" : "warn",
      required: false,
      weight: 10,
      summary: seesPhrase
        ? "PDF 文档输入成功，模型能读取测试短语"
        : "PDF 文档输入成功，但回答与测试短语不完全一致",
      evidence,
      latencyMs: response.latencyMs,
      usage
    },
    samples: [sampleFromResponse("multimodal_doc", response)]
  };
}

function runChannelProbe(samples) {
  const headers = samples.flatMap((sample) => sample.headerPairs ?? []);
  const headerNames = headers.map(([name]) => name.toLowerCase());
  const requestIds = headers
    .filter(([name]) => /request|trace|ray/i.test(name))
    .map(([, value]) => value)
    .filter(Boolean);
  const anthropicHeaders = headerNames.filter((name) => name.includes("anthropic"));
  const hasStandardContentType = headers.some(([name, value]) => {
    return name.toLowerCase() === "content-type" && /application\/json|text\/event-stream/i.test(value);
  });
  const channel = detectChannel(samples);

  const evidence = [
    { label: "渠道判断", value: channel },
    { label: "Anthropic 相关头", value: unique(anthropicHeaders).join(", ") || "未发现" },
    { label: "请求追踪 ID", value: requestIds.slice(0, 3).join(" / ") || "未发现" },
    { label: "标准内容类型", value: hasStandardContentType ? "是" : "否" }
  ];

  const status = ["anthropic", "aws-bedrock", "vertex"].includes(channel) ? "pass" : "warn";

  return {
    id: "channel",
    title: "签名与渠道痕迹",
    status,
    required: false,
    weight: 10,
    summary:
      status === "pass"
        ? "响应头包含可追踪渠道痕迹，可作为辅助证据"
        : "未采集到明显渠道痕迹；部分中转会清洗响应头，此项仅作为辅助参考",
    evidence,
    latencyMs: null,
    usage: emptyUsage(),
    channel
  };
}

async function runTokenAudit(config, fetchImpl) {
  const rounds = [];
  const cachedBlock = buildCacheAuditBlock();
  let unsupportedCacheControl = false;
  const balanceBefore = await fetchBalanceSnapshot(config, fetchImpl, "before");

  for (let index = 0; index < 11; index += 1) {
    const body = {
      model: config.model,
      max_tokens: 24,
      temperature: 0,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: cachedBlock,
              cache_control: { type: "ephemeral" }
            },
            {
              type: "text",
              text: `第 ${index + 1} 轮审计。只回复 OK-${index + 1}。`
            }
          ]
        }
      ]
    };

    const response = await requestMessages(config, fetchImpl, body, {
      headers: { "anthropic-beta": "prompt-caching-2024-07-31" },
      timeoutMs: Math.max(config.timeoutMs, 60_000)
    });
    const usage = extractUsage(response.data);
    const text = extractTextContent(response.data);

    rounds.push({
      round: index + 1,
      ok: response.ok,
      status: response.status,
      latencyMs: response.latencyMs,
      usage,
      reply: shorten(text, 60),
      error: response.ok ? null : response.errorMessage
    });

    if (!response.ok) {
      unsupportedCacheControl = /cache|beta|cache_control|unsupported/i.test(response.errorMessage ?? "");
      break;
    }
  }

  const totals = rounds.reduce(
    (acc, round) => {
      acc.inputTokens += round.usage.inputTokens;
      acc.outputTokens += round.usage.outputTokens;
      acc.cacheCreationInputTokens += round.usage.cacheCreationInputTokens;
      acc.cacheReadInputTokens += round.usage.cacheReadInputTokens;
      acc.latencyMs += round.latencyMs || 0;
      return acc;
    },
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      latencyMs: 0
    }
  );

  const price = priceForModel(config.model);
  const estimatedCost = estimateCost(totals, price);
  const noCacheCost = estimateCost(
    {
      inputTokens: totals.inputTokens + totals.cacheCreationInputTokens + totals.cacheReadInputTokens,
      outputTokens: totals.outputTokens,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0
    },
    price
  );
  const cacheHitRounds = rounds.filter((round) => round.usage.cacheReadInputTokens > 0).length;
  const completed = rounds.length === 11 && rounds.every((round) => round.ok);
  const cacheCostRatio = noCacheCost > 0 ? estimatedCost / noCacheCost : null;
  const balanceAfter = await fetchBalanceSnapshot(config, fetchImpl, "after");
  const billingAudit = buildBillingAudit({
    balanceBefore,
    balanceAfter,
    estimatedCost,
    noCacheCost,
    config
  });
  const tokenRisk = buildTokenRisk({
    completed,
    unsupportedCacheControl,
    cacheHitRounds,
    rounds,
    totals,
    estimatedCost,
    noCacheCost,
    cacheCostRatio,
    billingAudit
  });

  const evidence = [
    { label: "完成轮数", value: `${rounds.filter((round) => round.ok).length}/11` },
    { label: "缓存命中轮数", value: String(cacheHitRounds) },
    { label: "风险判断", value: tokenRisk.label },
    { label: "缓存成本比", value: cacheCostRatio == null ? "未知" : `${cacheCostRatio.toFixed(2)}x` },
    { label: "估算费用", value: `$${estimatedCost.toFixed(5)}` },
    { label: "无缓存估算", value: `$${noCacheCost.toFixed(5)}` },
    billingAudit?.actualMultiplier != null
      ? { label: "实扣倍率", value: `${billingAudit.actualMultiplier.toFixed(2)}x` }
      : null,
    usageEvidence({ ...totals, hasUsage: true })
  ].filter(Boolean);

  let status = tokenRisk.status;
  let summary = tokenRisk.summary;
  if (!completed) {
    status = unsupportedCacheControl ? "warn" : "fail";
    summary = unsupportedCacheControl
      ? "接口疑似不支持 prompt cache 审计，已停止后续轮次"
      : "Token 审计未完成，接口返回错误或超时";
  }

  return {
    check: {
      id: "token",
      title: "Token 用量审计",
      status,
      required: false,
      weight: 12,
      summary,
      evidence,
      latencyMs: totals.latencyMs,
      usage: { ...totals, hasUsage: true }
    },
    details: {
      rounds,
      totals,
      price,
      estimatedCost,
      noCacheCost,
      observedCostRatio: cacheCostRatio,
      cacheCostRatio,
      billingAudit,
      cacheHitRounds,
      riskLabel: tokenRisk.label,
      riskLevel: tokenRisk.level,
      conclusion: tokenRisk.conclusion,
      riskFlags: tokenRisk.flags,
      limitation:
        "黑盒倍率基于 API 返回 usage、prompt cache 和费用估算。若中转站在后台按隐藏倍率扣余额但不返回余额变化，需要接入余额前后差额才能精确证明。"
    }
  };
}

async function fetchBalanceSnapshot(config, fetchImpl, stage) {
  const probe = config.balanceProbe;
  if (!probe?.enabled) return null;
  if (!probe.valid) {
    return {
      enabled: true,
      ok: false,
      stage,
      error: probe.error ?? "余额查询配置无效"
    };
  }

  const start = performance.now();
  const controller = new AbortController();
  const timeoutMs = Math.min(config.timeoutMs, 20_000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(probe.url, {
      method: probe.method,
      headers: {
        accept: "application/json",
        ...(probe.method === "POST" ? { "content-type": "application/json" } : {}),
        ...buildAuthHeaders(config, probe.authMode)
      },
      body: probe.method === "POST" ? "{}" : undefined,
      signal: controller.signal
    });
    const text = await response.text();
    const data = parseJsonMaybe(text);
    const result = probe.jsonPath
      ? { path: probe.jsonPath, value: parseBalanceNumber(readJsonPath(data, probe.jsonPath)) }
      : findBalanceValue(data);

    if (!response.ok) {
      return {
        enabled: true,
        ok: false,
        stage,
        status: response.status,
        statusText: response.statusText,
        latencyMs: Math.round(performance.now() - start),
        error: data?.error?.message ?? data?.message ?? shorten(text, 160)
      };
    }

    if (!Number.isFinite(result.value)) {
      return {
        enabled: true,
        ok: false,
        stage,
        status: response.status,
        statusText: response.statusText,
        latencyMs: Math.round(performance.now() - start),
        error: probe.jsonPath
          ? `余额 JSON 路径 ${probe.jsonPath} 未读到数字`
          : "余额响应里没有自动识别到 quota/balance/remaining 等数字字段",
        rawPreview: shorten(text, 220)
      };
    }

    return {
      enabled: true,
      ok: true,
      stage,
      status: response.status,
      statusText: response.statusText,
      latencyMs: Math.round(performance.now() - start),
      path: result.path,
      value: result.value,
      unit: probe.unit,
      scaleToUsd: probe.scaleToUsd,
      balanceUsd: result.value * probe.scaleToUsd
    };
  } catch (error) {
    const aborted = error?.name === "AbortError";
    return {
      enabled: true,
      ok: false,
      stage,
      status: aborted ? 408 : 0,
      statusText: aborted ? "Timeout" : "NetworkError",
      latencyMs: Math.round(performance.now() - start),
      error: aborted ? `余额查询超过 ${timeoutMs / 1000} 秒未返回` : error?.message ?? "余额查询失败"
    };
  } finally {
    clearTimeout(timer);
  }
}

export function buildBillingAudit({ balanceBefore, balanceAfter, estimatedCost, noCacheCost, config }) {
  const probe = config?.balanceProbe;
  if (!probe?.enabled) return null;

  if (!probe.valid) {
    return {
      enabled: true,
      ok: false,
      level: "warning",
      label: "余额未接入",
      flags: ["balance_probe_invalid"],
      summary: "余额倍率实测未能运行，余额查询接口配置不完整",
      conclusion: probe.error ?? "请填写可返回余额数字的查询接口。"
    };
  }

  if (!balanceBefore?.ok || !balanceAfter?.ok) {
    return {
      enabled: true,
      ok: false,
      level: "warning",
      label: "余额查询失败",
      flags: ["balance_probe_failed"],
      before: balanceBefore,
      after: balanceAfter,
      summary: "余额倍率实测未完成，无法证明后台实际扣费倍率",
      conclusion: [balanceBefore?.error, balanceAfter?.error].filter(Boolean).join("；") || "余额接口未返回可解析结果。"
    };
  }

  const rawDelta = balanceAfter.value - balanceBefore.value;
  const deductedRaw =
    probe.direction === "remaining"
      ? balanceBefore.value - balanceAfter.value
      : probe.direction === "used"
        ? balanceAfter.value - balanceBefore.value
        : Math.abs(rawDelta);
  const deductedUsd = deductedRaw * probe.scaleToUsd;
  const actualMultiplier = estimatedCost > 0 ? deductedUsd / estimatedCost : null;
  const noCacheMultiplier = noCacheCost > 0 ? deductedUsd / noCacheCost : null;
  const flags = [];

  if (deductedRaw <= 0 || deductedUsd <= 0) flags.push("balance_delta_missing");
  if (deductedUsd > 0 && deductedUsd < 0.00001) flags.push("balance_delta_too_small");
  if (actualMultiplier != null && actualMultiplier > 1.35) flags.push("actual_billing_high");
  else if (actualMultiplier != null && actualMultiplier > 1.15) flags.push("actual_billing_suspicious");
  if (actualMultiplier != null && actualMultiplier > 0 && actualMultiplier < 0.25) {
    flags.push("actual_billing_too_low_or_delayed");
  }

  const level = flags.includes("actual_billing_high")
    ? "danger"
    : flags.length
      ? "warning"
      : "normal";
  const label =
    level === "danger"
      ? "实扣偏高"
      : level === "warning"
        ? "实扣需复核"
        : "实扣正常";
  const multiplierText = actualMultiplier == null ? "未知" : `${actualMultiplier.toFixed(2)}x`;
  const summary =
    level === "danger"
      ? `余额差分显示实际扣费约为官方估算的 ${multiplierText}，疑似存在高倍率或乱扣`
      : level === "warning"
        ? `余额差分已完成，但倍率 ${multiplierText} 需要复核`
        : `余额差分显示实际扣费约为官方估算的 ${multiplierText}`;
  const conclusion =
    level === "danger"
      ? "这类结果比单纯 usage 审计更硬：它直接比较了审计前后余额变化。建议停止使用该中转站或换小额 Key 复测。"
      : level === "warning"
        ? "余额变化可能受平台延迟、并发请求、货币换算或余额字段选择影响；建议空闲时段重复检测一次。"
        : "余额前后差额与 API 返回 usage 的官方估算成本基本一致，暂未发现明显后台加倍率扣费。";

  return {
    enabled: true,
    ok: true,
    level,
    label,
    flags,
    before: balanceBefore,
    after: balanceAfter,
    path: balanceBefore.path || balanceAfter.path || probe.jsonPath || null,
    unit: probe.unit,
    scaleToUsd: probe.scaleToUsd,
    direction: probe.direction,
    rawDelta,
    deductedRaw,
    deductedUsd,
    estimatedCost,
    noCacheCost,
    actualMultiplier,
    noCacheMultiplier,
    summary,
    conclusion
  };
}

export function readJsonPath(data, path) {
  if (!path || data == null) return undefined;
  const parts = String(path)
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .map((part) => part.trim())
    .filter(Boolean);

  return parts.reduce((current, part) => {
    if (current == null) return undefined;
    return current[part];
  }, data);
}

function findBalanceValue(data) {
  for (const path of BALANCE_AUTO_PATHS) {
    const value = parseBalanceNumber(readJsonPath(data, path));
    if (Number.isFinite(value)) return { path, value };
  }

  return findBalanceValueDeep(data);
}

function findBalanceValueDeep(value, path = "", depth = 0) {
  if (!value || typeof value !== "object" || depth > 4) {
    return { path: null, value: NaN };
  }

  for (const [key, child] of Object.entries(value)) {
    const nextPath = path ? `${path}.${key}` : key;
    if (/^(quota|balance|remaining|available|credit|used_quota)$/i.test(key)) {
      const number = parseBalanceNumber(child);
      if (Number.isFinite(number)) return { path: nextPath, value: number };
    }
    if (child && typeof child === "object") {
      const nested = findBalanceValueDeep(child, nextPath, depth + 1);
      if (Number.isFinite(nested.value)) return nested;
    }
  }

  return { path: null, value: NaN };
}

function parseBalanceNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return NaN;

  const cleaned = value.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  return cleaned ? Number(cleaned[0]) : NaN;
}

function buildTokenRisk({
  completed,
  unsupportedCacheControl,
  cacheHitRounds,
  rounds,
  totals,
  estimatedCost,
  noCacheCost,
  cacheCostRatio,
  billingAudit
}) {
  const flags = [];

  if (!completed) flags.push("audit_incomplete");
  if (unsupportedCacheControl) flags.push("cache_control_unsupported");
  if (rounds.some((round) => !round.usage.hasUsage)) flags.push("usage_missing");
  if (cacheHitRounds === 0) flags.push("cache_read_missing");
  if (cacheHitRounds > 0 && cacheHitRounds < 6) flags.push("cache_read_unstable");
  if (totals.cacheReadInputTokens > 0 && totals.cacheCreationInputTokens === 0) flags.push("cache_write_missing");
  if (cacheCostRatio != null && cacheCostRatio > 1.15) flags.push("cost_above_no_cache");
  if (estimatedCost === 0 && noCacheCost === 0) flags.push("zero_usage");
  if (billingAudit?.flags?.length) flags.push(...billingAudit.flags);

  if (billingAudit?.level === "danger") {
    return {
      status: "fail",
      level: "danger",
      label: "实扣异常",
      flags: unique(flags),
      summary: billingAudit.summary,
      conclusion: billingAudit.conclusion
    };
  }

  if (flags.includes("usage_missing") || flags.includes("cache_read_missing") || flags.includes("cost_above_no_cache")) {
    return {
      status: "fail",
      level: "danger",
      label: "高风险",
      flags: unique(flags),
      summary: "Token 审计发现明显异常，存在乱扣倍率或缓存被吞的风险",
      conclusion:
        "审计没有观察到可靠的 cache_read/usage 证据，或估算成本异常高。此类中转站可能存在缓存不生效、Token 计数异常或后台乱扣风险。"
    };
  }

  if (flags.includes("audit_incomplete") || flags.includes("cache_control_unsupported") || flags.includes("cache_read_unstable")) {
    return {
      status: "warn",
      level: "warning",
      label: "需复核",
      flags: unique(flags),
      summary: "Token 审计存在弱异常，建议结合余额前后差额复核实际倍率",
      conclusion:
        "审计完成度或缓存命中稳定性不足，暂不能给出干净的倍率结论。建议换 Key 重试，或接入余额查询做扣费前后对比。"
    };
  }

  if (billingAudit?.level === "warning") {
    return {
      status: "warn",
      level: "warning",
      label: billingAudit.label,
      flags: unique(flags),
      summary: billingAudit.summary,
      conclusion: billingAudit.conclusion
    };
  }

  return {
    status: "pass",
    level: "normal",
    label: "用量正常",
    flags: unique(flags),
    summary: "11 轮用量审计完成，usage、缓存命中和估算费用处于合理范围",
    conclusion:
      "API 返回的 usage 与 prompt cache 行为可解释，暂未观察到明显乱扣 Token 或吞缓存证据。若要证明真实账单倍率，还需要中转站余额前后差额。"
  };
}

function buildAuthHeaders(config, mode = config.authMode) {
  const headers = {};
  const authMode = normalizeAuthMode(mode, "x-api-key");

  if (authMode === "x-api-key" || authMode === "both") {
    headers["x-api-key"] = config.apiKey;
  }
  if (authMode === "bearer" || authMode === "both") {
    headers.authorization = `Bearer ${config.apiKey}`;
  }

  return headers;
}

async function requestMessages(config, fetchImpl, body, options = {}) {
  const start = performance.now();
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? config.timeoutMs;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(config.messagesUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: body.stream ? "text/event-stream" : "application/json",
        "anthropic-version": ANTHROPIC_VERSION,
        ...buildAuthHeaders(config, options.authMode ?? config.authMode),
        ...options.headers
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    const text = await response.text();
    const headerPairs = Array.from(response.headers.entries());
    const data = parseJsonMaybe(text);
    const errorMessage =
      data?.error?.message ??
      data?.message ??
      (!response.ok ? shorten(text, 180) : "");

    return {
      ok: response.ok,
      url: config.messagesUrl,
      status: response.status,
      statusText: response.statusText,
      latencyMs: Math.round(performance.now() - start),
      headers: Object.fromEntries(headerPairs),
      headerPairs,
      text,
      data,
      errorMessage
    };
  } catch (error) {
    const aborted = error?.name === "AbortError";
    return {
      ok: false,
      url: config.messagesUrl,
      status: aborted ? 408 : 0,
      statusText: aborted ? "Timeout" : "NetworkError",
      latencyMs: Math.round(performance.now() - start),
      headers: {},
      headerPairs: [],
      text: "",
      data: null,
      errorMessage: aborted ? `请求超过 ${timeoutMs / 1000} 秒未返回` : error?.message ?? "网络请求失败"
    };
  } finally {
    clearTimeout(timer);
  }
}

function baseEvidence(response) {
  return [
    { label: "HTTP", value: `${response.status || "ERR"} ${response.statusText || ""}`.trim() },
    { label: "耗时", value: `${response.latencyMs}ms` },
    { label: "Content-Type", value: response.headers?.["content-type"] ?? "未提供" }
  ];
}

function sampleFromResponse(name, response) {
  return {
    name,
    status: response.status,
    ok: response.ok,
    headerPairs: response.headerPairs,
    headers: response.headers,
    contentType: response.headers?.["content-type"] ?? "",
    model: response.data?.model ?? response.data?.message?.model ?? null,
    textPreview: shorten(response.text, 260)
  };
}

function extractUsage(data) {
  const usage = data?.usage ?? data?.message?.usage ?? {};
  return {
    inputTokens: toNumber(usage.input_tokens),
    outputTokens: toNumber(usage.output_tokens),
    cacheCreationInputTokens: toNumber(usage.cache_creation_input_tokens),
    cacheReadInputTokens: toNumber(usage.cache_read_input_tokens),
    hasUsage:
      typeof usage.input_tokens === "number" ||
      typeof usage.output_tokens === "number" ||
      typeof usage.cache_creation_input_tokens === "number" ||
      typeof usage.cache_read_input_tokens === "number"
  };
}

function usageFromStream(events) {
  const merged = emptyUsage();

  for (const event of events) {
    const usage = extractUsage(event.json);
    merged.inputTokens = Math.max(merged.inputTokens, usage.inputTokens);
    merged.outputTokens = Math.max(merged.outputTokens, usage.outputTokens);
    merged.cacheCreationInputTokens = Math.max(
      merged.cacheCreationInputTokens,
      usage.cacheCreationInputTokens
    );
    merged.cacheReadInputTokens = Math.max(merged.cacheReadInputTokens, usage.cacheReadInputTokens);
    merged.hasUsage = merged.hasUsage || usage.hasUsage;
  }

  return merged;
}

function extractTextContent(data) {
  const content = data?.content ?? [];
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((block) => {
      if (block?.type === "text") return block.text ?? "";
      if (block?.type === "tool_use") return `[tool_use:${block.name}]`;
      if (block?.type === "thinking") return block.thinking ?? "";
      return "";
    })
    .join("")
    .trim();
}

function emptyUsage() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    hasUsage: false
  };
}

function usageEvidence(usage) {
  const parts = [
    `in ${usage.inputTokens}`,
    `out ${usage.outputTokens}`,
    usage.cacheCreationInputTokens ? `cache_write ${usage.cacheCreationInputTokens}` : null,
    usage.cacheReadInputTokens ? `cache_read ${usage.cacheReadInputTokens}` : null
  ].filter(Boolean);

  return { label: "Usage", value: usage.hasUsage ? parts.join(" / ") : "未提供" };
}

function failCheck(id, title, summary, weight, required, evidence, latencyMs, usage, httpStatus = null) {
  return {
    id,
    title,
    status: "fail",
    required,
    weight,
    summary,
    evidence,
    latencyMs,
    usage,
    httpStatus
  };
}

function warnCheck(id, title, summary, weight, required, evidence, latencyMs, usage) {
  return {
    id,
    title,
    status: "warn",
    required,
    weight,
    summary,
    evidence,
    latencyMs,
    usage
  };
}

function skippedCheck(id, title, summary, weight, required) {
  return {
    id,
    title,
    status: "skipped",
    required,
    weight,
    summary,
    evidence: [],
    latencyMs: null,
    usage: emptyUsage()
  };
}

function shouldStopAfterCoreFailure(check) {
  return [0, 400, 401, 403, 404, 408, 422].includes(check.httpStatus);
}

function explainHttpFailure(response) {
  const message = response.errorMessage ? `：${shorten(response.errorMessage, 180)}` : "";
  if (response.status === 0) return `无法连接到目标接口${message}`;
  if (response.status === 401 || response.status === 403) return `认证失败或 Key 无权限${message}`;
  if (response.status === 404 && /text\/html/i.test(response.headers?.["content-type"] ?? "")) {
    return `目标返回网页 404，不像 API 服务器；请确认填写的是 API 根地址而不是官网域名（当前探测：${response.url}）${message}`;
  }
  if (response.status === 404) return `未找到 /v1/messages，请确认接口地址（当前探测：${response.url}）${message}`;
  if (response.status === 408) return `请求超时${message}`;
  if (response.status === 429) return `接口限流${message}`;
  if (response.status >= 500) return `目标接口服务端错误${message}`;
  return `目标接口返回 HTTP ${response.status}${message}`;
}

function buildResultItems(checks) {
  const byId = Object.fromEntries(checks.map((check) => [check.id, check]));
  return [
    buildResultItem("tag_check", "LLM 指纹验证", 10, [byId.fingerprint]),
    buildResultItem("structure", "结构完整性", 20, [byId.core, byId.stream]),
    buildResultItem("behavior", "行为验证", 30, [byId.behavior, byId.websearch]),
    buildResultItem("signature_proto", "签名校验", 30, [byId.signature_proto]),
    buildResultItem("multimodal", "多模态能力", 10, [byId.multimodal_image, byId.multimodal_doc])
  ];
}

function buildResultItem(key, label, max, checks) {
  const active = checks.filter(Boolean);
  const status = aggregateStatus(active);
  return {
    key,
    label,
    max,
    score: aggregateScore(status, max),
    status,
    checks: active.map((check) => ({
      id: check.id,
      title: check.title,
      status: check.status,
      summary: check.summary,
      httpStatus: check.httpStatus ?? null
    }))
  };
}

function aggregateStatus(checks) {
  if (!checks.length || checks.some((check) => ["fail", "skipped"].includes(check.status))) return "fail";
  if (checks.some((check) => check.status === "warn")) return "warn";
  return "pass";
}

function aggregateScore(status, max) {
  if (status === "pass") return max;
  if (status === "warn") return Math.round(max * 0.5);
  return 0;
}

function buildCCTestScores(resultItems) {
  const byKey = Object.fromEntries(resultItems.map((item) => [item.key, item]));
  return {
    tag_check: byKey.tag_check?.score ?? 0,
    structure: byKey.structure?.score ?? 0,
    behavior: byKey.behavior?.score ?? 0,
    signature_proto: byKey.signature_proto?.score ?? 0,
    multimodal: byKey.multimodal?.score ?? 0
  };
}

function buildMetrics(checks) {
  const measuredChecks = checks.filter((check) => !["token", "channel"].includes(check.id));
  const usage = measuredChecks.reduce(
    (acc, check) => {
      acc.inputTokens += check.usage?.inputTokens ?? 0;
      acc.outputTokens += check.usage?.outputTokens ?? 0;
      acc.cacheCreationInputTokens += check.usage?.cacheCreationInputTokens ?? 0;
      acc.cacheReadInputTokens += check.usage?.cacheReadInputTokens ?? 0;
      acc.latencyMs += check.latencyMs ?? 0;
      return acc;
    },
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      latencyMs: 0
    }
  );

  const tokensPerSecond = usage.latencyMs > 0 ? usage.outputTokens / (usage.latencyMs / 1000) : 0;

  return {
    totalLatencyMs: usage.latencyMs,
    formattedLatency: `${usage.latencyMs.toLocaleString("en-US")}ms`,
    tokensPerSecond: Number(tokensPerSecond.toFixed(1)),
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheCreationInputTokens: usage.cacheCreationInputTokens,
    cacheReadInputTokens: usage.cacheReadInputTokens
  };
}

function buildDeductions(checks) {
  return checks
    .filter((check) => ["fail", "warn"].includes(check.status))
    .map((check) => ({
      id: check.id,
      title: check.title,
      severity: check.status,
      reason: check.summary
    }));
}

function buildApiWarnings(checks) {
  return checks
    .filter((check) => check.httpStatus && check.httpStatus >= 400)
    .map((check) => `${check.id}: HTTP ${check.httpStatus}`)
    .slice(0, 8);
}

function buildSuggestions(checks, tokenAudit) {
  const suggestions = [];
  const byId = Object.fromEntries(checks.map((check) => [check.id, check]));

  if (byId.core?.status === "fail") {
    suggestions.push("先确认填写的是 API 根地址或完整 /v1/messages，不要填写官网首页地址。");
  }
  if (byId.fingerprint?.status === "fail") {
    suggestions.push("模型指纹疑似非 Claude，建议不要用于 Claude Code 或高价值任务。");
  }
  if (byId.signature_proto?.status !== "pass") {
    suggestions.push("签名协议不完整时，优先怀疑中转层删减、逆向平台或非官方兼容层。");
  }
  if (tokenAudit?.riskLevel === "danger") {
    suggestions.push("Token 倍率审计高风险，建议用低额度 Key 复测，并记录余额前后差额。");
  } else if (tokenAudit?.riskLevel === "warning") {
    suggestions.push("倍率结论需要复核，建议换时段或换 Key 重试一次。");
  }

  if (!suggestions.length) {
    suggestions.push("当前黑盒证据未发现明显异常；上线使用前仍建议限制 Key 额度并保留账单快照。");
  }

  return suggestions;
}

function buildVerdictKey(score, scores, checks, channelSummary) {
  const requiredFail = checks.some((check) => check.required && check.status === "fail");
  const signature = checks.find((check) => check.id === "signature_proto");
  const channel = channelSummary.streamChannel || channelSummary.nonStreamChannel;

  if (scores.tag_check === 0 || (requiredFail && score < 45)) return "not_claude";
  if (score >= 90 && signature?.status === "pass" && channel === "anthropic") return "official";
  if (score >= 80 && ["anthropic", "aws-bedrock", "vertex"].includes(channel)) return "official_flawed";
  if (["aws-bedrock", "vertex"].includes(channel)) return "unofficial";
  if (signature?.status === "fail" || channel === "unknown") return "reversed";
  return score >= 70 ? "official_flawed" : "not_claude";
}

function verdictTextFor(verdictKey, channelSummary) {
  const channel = [channelSummary.streamChannel, channelSummary.nonStreamChannel]
    .filter((item) => item && item !== "unknown")
    .join(" / ");

  if (verdictKey === "official") return "判定为官方 Claude（Claude Max / 官方 Console）";
  if (verdictKey === "official_flawed") {
    return "判定为 Claude，结构存在瑕疵，建议结合 Token 用量审计复核";
  }
  if (verdictKey === "unofficial") return `判定为 Claude（非官方渠道${channel ? `，渠道: ${channel}` : ""}）`;
  if (verdictKey === "reversed") return "判定为 Claude 模型，可能是从其他平台逆向的";
  return "判定为非 Claude，存在其他模型冒充 Claude 的高风险";
}

function marketReferenceFor(verdictKey, channelSummary) {
  const channel = channelSummary.streamChannel || channelSummary.nonStreamChannel;
  if (verdictKey === "official") return "市场参考价：约 2~2.5 元/刀，可放心使用";
  if (verdictKey === "official_flawed") return "市场参考价：约 1~2 元/刀，可以使用";
  if (["aws-bedrock", "vertex"].includes(channel)) return "市场参考价：约 1~1.5 元/刀";
  if (verdictKey === "unofficial" || verdictKey === "reversed") return "市场参考价：约 0.3~0.5 元/刀";
  return "市场参考价：无可靠参考，不建议使用";
}

function buildChannelSummary(samples) {
  const nonStreamSamples = samples.filter((sample) => sample.name !== "stream" && sample.name !== "signature_proto");
  const streamSamples = samples.filter((sample) => sample.name === "stream" || sample.name === "signature_proto");
  const nonStreamChannel = detectChannel(nonStreamSamples.length ? nonStreamSamples : samples);
  const streamChannel = detectChannel(streamSamples.length ? streamSamples : samples);

  return {
    nonStreamChannel,
    streamChannel,
    hasVertex: nonStreamChannel === "vertex" || streamChannel === "vertex"
  };
}

function firstObservedModel(samples) {
  return samples.find((sample) => sample.model)?.model ?? null;
}

function detectChannel(samples) {
  const signal = samples
    .flatMap((sample) => [
      sample.model,
      sample.contentType,
      sample.textPreview,
      ...(sample.headerPairs ?? []).flat()
    ])
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (/vertex|x-goog|google/.test(signal)) return "vertex";
  if (/bedrock|x-amzn|x-amz|amazon/.test(signal)) return "aws-bedrock";
  if (/anthropic|claude/.test(signal)) return "anthropic";
  if (/text\/html|nginx|404 not found|<html|<!doctype/.test(signal)) return "web-server";
  return "unknown";
}

function buildSummary(score, checks) {
  const requiredFailed = checks.some((check) => check.required && check.status === "fail");
  const requiredWarn = checks.some((check) => check.required && check.status === "warn");
  const failed = checks.filter((check) => check.status === "fail").length;
  const warnings = checks.filter((check) => check.status === "warn").length;

  if (requiredFailed) {
    return {
      verdict: "不可用或高风险",
      tone: "danger",
      detail: "至少一项核心协议检测失败，不建议将该接口用于 Claude Code 或生产调用。",
      failed,
      warnings
    };
  }

  if (score >= 86 && !requiredWarn) {
    return {
      verdict: "可信度高",
      tone: "success",
      detail: "核心 Messages 协议、流式结构和关键能力均通过，未发现明显掺假证据。",
      failed,
      warnings
    };
  }

  if (score >= 68) {
    return {
      verdict: "可用但需复核",
      tone: "warning",
      detail: "基础能力可用，但存在弱证据或可选能力异常，建议结合账单和平台来源复核。",
      failed,
      warnings
    };
  }

  return {
    verdict: "风险较高",
    tone: "danger",
    detail: "检测结果中存在多项异常，可能是兼容层、降级模型或接口实现不完整。",
    failed,
    warnings
  };
}

function buildCacheAuditBlock() {
  const line =
    "RelayProof token audit cached segment. This block is deterministic, harmless, and repeated to test prompt cache accounting only.";
  return Array.from({ length: 180 }, (_, index) => `${index + 1}. ${line}`).join("\n");
}

function priceForModel(model) {
  const option = MODEL_OPTIONS.find((item) => item.model === model || model.includes(item.id.replace(/-/g, "-")));
  if (option) {
    return {
      inputPerMTok: option.inputPrice,
      outputPerMTok: option.outputPrice,
      cacheWritePerMTok: option.cacheWritePrice,
      cacheReadPerMTok: option.cacheReadPrice,
      source: option.label
    };
  }

  if (/opus/i.test(model)) {
    return {
      inputPerMTok: 5,
      outputPerMTok: 25,
      cacheWritePerMTok: 6.25,
      cacheReadPerMTok: 0.5,
      source: "Opus 估算"
    };
  }

  if (/haiku/i.test(model)) {
    return {
      inputPerMTok: 1,
      outputPerMTok: 5,
      cacheWritePerMTok: 1.25,
      cacheReadPerMTok: 0.1,
      source: "Haiku 估算"
    };
  }

  return {
    inputPerMTok: 3,
    outputPerMTok: 15,
    cacheWritePerMTok: 3.75,
    cacheReadPerMTok: 0.3,
    source: "Sonnet/默认估算"
  };
}

function estimateCost(usage, price) {
  const million = 1_000_000;
  return (
    (usage.inputTokens / million) * price.inputPerMTok +
    (usage.outputTokens / million) * price.outputPerMTok +
    (usage.cacheCreationInputTokens / million) * price.cacheWritePerMTok +
    (usage.cacheReadInputTokens / million) * price.cacheReadPerMTok
  );
}

function parseJsonMaybe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function shorten(value, length = 120) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function toNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}
