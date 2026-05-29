import {
  Activity,
  AlertTriangle,
  Check,
  ChevronRight,
  Clipboard,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Gauge,
  KeyRound,
  LoaderCircle,
  Lock,
  MessageCircle,
  Play,
  Radar,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  SquareFunction,
  Timer,
  Wrench,
  XCircle
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

const MODEL_OPTIONS = [
  {
    id: "opus-4-7",
    label: "Opus 4.7",
    model: "claude-opus-4-7",
    vendor: "Anthropic",
    badge: "旗舰"
  },
  {
    id: "sonnet-4-6",
    label: "Sonnet 4.6",
    model: "claude-sonnet-4-6",
    vendor: "Anthropic",
    badge: "推荐"
  },
  {
    id: "haiku-4-5",
    label: "Haiku 4.5",
    model: "claude-haiku-4-5-20251001",
    vendor: "Anthropic",
    badge: "快速"
  }
];

const DEFAULT_FORM = {
  apiUrl: "https://api.anthropic.com",
  apiKey: "",
  authMode: "x-api-key",
  model: "claude-opus-4-7",
  modelLabel: "Opus 4.7",
  customModel: "",
  enableTokenAudit: true,
  enableBalanceAudit: false,
  balanceUrl: "",
  balanceJsonPath: "data.quota",
  balanceUnit: "quota_500k",
  balanceScaleToUsd: "0.000002",
  balanceDirection: "auto",
  balanceAuthMode: "same",
  balanceMethod: "GET"
};

const BALANCE_PRESETS = {
  usd: "1",
  cny: "0.1388888889",
  quota_500k: "0.000002",
  raw: "1"
};

const PROGRESS_STEPS = [
  { icon: Radar, label: "LLM 指纹" },
  { icon: Server, label: "结构完整性" },
  { icon: Wrench, label: "行为验证" },
  { icon: Activity, label: "签名校验" },
  { icon: ShieldCheck, label: "多模态" },
  { icon: Gauge, label: "倍率审计" }
];

const FAQS = [
  {
    question: "API Key 会被保存吗？",
    answer:
      "不会。后端只在本次请求内使用 Key 发起检测，报告只保存脱敏后的 Key 前后片段，并且内存报告 6 小时后过期。"
  },
  {
    question: "检测结果能证明 100% 官方吗？",
    answer:
      "不能宣称绝对证明。它通过 Messages 结构、SSE 流、工具调用、视觉输入、usage 与渠道痕迹交叉取证，输出风险等级和证据。"
  },
  {
    question: "Token 用量审计为什么要单独勾选？",
    answer:
      "该审计会连续发起 11 轮带缓存块的请求，用于观察 cache_read、cache_creation 和估算费用，会产生真实 Token 消耗。"
  },
  {
    question: "可以检测中转站吗？",
    answer:
      "可以，只要它兼容 Anthropic Messages API。地址会自动拼接到 /v1/messages，也支持直接填写完整的 /v1/messages。"
  }
];

function App() {
  const [view, setView] = useState("home");
  const [form, setForm] = useState(DEFAULT_FORM);
  const [showKey, setShowKey] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progressIndex, setProgressIndex] = useState(0);
  const [taskProgress, setTaskProgress] = useState(0);
  const [taskLabel, setTaskLabel] = useState("");
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [contact, setContact] = useState({ name: "", email: "", message: "" });
  const [contactState, setContactState] = useState("idle");

  useEffect(() => {
    if (!loading) return undefined;
    const timer = window.setInterval(() => {
      setProgressIndex((current) => (current + 1) % PROGRESS_STEPS.length);
    }, 1600);
    return () => window.clearInterval(timer);
  }, [loading]);

  const activeModel = useMemo(() => {
    return MODEL_OPTIONS.find((option) => option.model === form.model);
  }, [form.model]);

  async function handleAudit(event) {
    event.preventDefault();
    setLoading(true);
    setError("");
    setReport(null);
    setProgressIndex(0);
    setTaskProgress(0);
    setTaskLabel("等待检测");

    const model = form.customModel.trim() || form.model;
    const modelLabel = form.customModel.trim() ? "自定义模型" : form.modelLabel;

    try {
      const response = await fetch("/api/check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: form.apiUrl,
          apiKey: form.apiKey,
          authMode: form.authMode,
          model,
          modelLabel,
          checkTokenUsage: form.enableTokenAudit,
          enableBalanceAudit: form.enableBalanceAudit,
          balanceUrl: form.balanceUrl,
          balanceJsonPath: form.balanceJsonPath,
          balanceUnit: form.balanceUnit,
          balanceScaleToUsd: form.balanceScaleToUsd,
          balanceDirection: form.balanceDirection,
          balanceAuthMode: form.balanceAuthMode,
          balanceMethod: form.balanceMethod
        })
      });
      const payload = await response.json();
      if (!response.ok || !payload.taskId) {
        throw new Error(payload.error || "检测失败");
      }

      const task = await pollAuditTask(payload.taskId, (next) => {
        setTaskProgress(Number(next.progress ?? 0));
        setTaskLabel(next.label || next.phase || "检测中");
        setProgressIndex(Math.min(PROGRESS_STEPS.length - 1, Number(next.step ?? 0)));
      });

      setReport(task);
      window.setTimeout(() => document.getElementById("report")?.scrollIntoView({ behavior: "smooth" }), 80);
    } catch (err) {
      setError(err?.message || "检测失败");
    } finally {
      setLoading(false);
      setTaskLabel("");
    }
  }

  async function handleContact(event) {
    event.preventDefault();
    setContactState("loading");

    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(contact)
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) throw new Error(payload.error || "提交失败");
      setContact({ name: "", email: "", message: "" });
      setContactState("success");
    } catch {
      setContactState("error");
    }
  }

  function selectModel(option) {
    setForm((current) => ({
      ...current,
      model: option.model,
      modelLabel: option.label,
      customModel: ""
    }));
  }

  return (
    <div className="app-shell">
      <div className="hero-media" aria-hidden="true" />
      <div className="page-overlay" aria-hidden="true" />

      <header className="site-header">
        <button className="brand" type="button" onClick={() => setView("home")}>
          <span className="brand-mark">
            <ShieldCheck size={19} />
          </span>
          <span>RelayProof</span>
        </button>

        <nav className="main-nav" aria-label="主导航">
          {[
            ["home", "首页"],
            ["faq", "常见问题"],
            ["contact", "联系我们"]
          ].map(([id, label]) => (
            <button
              className={view === id ? "nav-link active" : "nav-link"}
              key={id}
              type="button"
              onClick={() => setView(id)}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="header-actions" aria-label="安全状态">
          <span className="status-pill">
            <Lock size={15} />
            本地检测
          </span>
        </div>
      </header>

      {view === "home" && (
        <main>
          <section className="hero-section">
            <div className="trust-strip">
              <div className="avatar-stack" aria-hidden="true">
                <span className="avatar a1">A</span>
                <span className="avatar a2">S</span>
                <span className="avatar a3">K</span>
                <span className="avatar a4">R</span>
              </div>
              <div>
                <div className="stars" aria-hidden="true">
                  {Array.from({ length: 5 }).map((_, index) => (
                    <Sparkles key={index} size={16} />
                  ))}
                </div>
                <p>黑盒取证，守住每一次 API 调用</p>
              </div>
            </div>

            <h1>
              中转站倍率
              <span>与掺假检测</span>
            </h1>
            <p className="hero-copy">
              对 Claude 中转站发起真实请求，核对模型真假、协议签名、缓存命中、Token 用量和费用合理性，识别乱扣倍率、换模型和异常计费。
            </p>

            <AuditForm
              activeModel={activeModel}
              error={error}
              form={form}
              loading={loading}
              onSubmit={handleAudit}
              progressIndex={progressIndex}
              taskLabel={taskLabel}
              taskProgress={taskProgress}
              selectModel={selectModel}
              setForm={setForm}
              setShowKey={setShowKey}
              showKey={showKey}
            />
          </section>

          {report && <Report report={report} />}
        </main>
      )}

      {view === "faq" && <FaqView />}
      {view === "contact" && (
        <ContactView
          contact={contact}
          contactState={contactState}
          handleContact={handleContact}
          setContact={setContact}
        />
      )}
    </div>
  );
}

async function pollAuditTask(taskId, onProgress) {
  const started = Date.now();
  const timeoutMs = 1000 * 60 * 12;

  while (Date.now() - started < timeoutMs) {
    await wait(1200);
    const response = await fetch(`/api/check/${taskId}`);
    const task = await response.json();

    if (!response.ok) {
      throw new Error(task.error || "任务不存在或已过期");
    }

    onProgress?.(task);

    if (task.status === "done") return task;
    if (task.status === "error") throw new Error(task.error || "检测失败");
  }

  throw new Error("检测超时，请稍后重试");
}

function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function AuditForm({
  activeModel,
  error,
  form,
  loading,
  onSubmit,
  progressIndex,
  taskLabel,
  taskProgress,
  selectModel,
  setForm,
  setShowKey,
  showKey
}) {
  function updateBalanceUnit(unit) {
    setForm((current) => ({
      ...current,
      balanceUnit: unit,
      balanceScaleToUsd: BALANCE_PRESETS[unit] ?? current.balanceScaleToUsd
    }));
  }

  return (
    <form className="audit-panel" onSubmit={onSubmit}>
      <div className="panel-heading">
        <div>
          <p className="eyebrow">接口配置</p>
          <h2>中转站倍率检测</h2>
        </div>
        <span className="secure-pill">
          <Lock size={14} />
          Key 不落盘
        </span>
      </div>

      <div className="form-grid">
        <label className="field">
          <span>API 接口地址</span>
          <div className="input-wrap">
            <Server size={18} />
            <input
              required
              value={form.apiUrl}
              placeholder="https://api.anthropic.com"
              onChange={(event) => setForm((current) => ({ ...current, apiUrl: event.target.value }))}
            />
          </div>
        </label>

        <label className="field">
          <span>API Key</span>
          <div className="input-wrap">
            <KeyRound size={18} />
            <input
              required
              type={showKey ? "text" : "password"}
              value={form.apiKey}
              placeholder="sk-ant-..."
              onChange={(event) => setForm((current) => ({ ...current, apiKey: event.target.value }))}
            />
            <button
              className="icon-button"
              type="button"
              title={showKey ? "隐藏 Key" : "显示 Key"}
              onClick={() => setShowKey((current) => !current)}
            >
              {showKey ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>
        </label>

        <label className="field">
          <span>鉴权方式</span>
          <div className="input-wrap">
            <Lock size={18} />
            <select
              value={form.authMode}
              onChange={(event) => setForm((current) => ({ ...current, authMode: event.target.value }))}
            >
              <option value="x-api-key">x-api-key</option>
              <option value="bearer">Bearer</option>
              <option value="both">双头兼容</option>
              <option value="none">不发送鉴权头</option>
            </select>
          </div>
        </label>
      </div>

      <div className="model-block">
        <div className="field-title">目标模型</div>
        <div className="model-grid">
          {MODEL_OPTIONS.map((option) => (
            <button
              className={form.model === option.model && !form.customModel ? "model-card active" : "model-card"}
              key={option.id}
              type="button"
              onClick={() => selectModel(option)}
            >
              <span className="model-badge">{option.badge}</span>
              <strong>{option.label}</strong>
              <small>{option.model}</small>
              {form.model === option.model && !form.customModel && (
                <span className="selected-check">
                  <Check size={12} />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <label className="field custom-model">
        <span>自定义模型 ID</span>
        <div className="input-wrap">
          <SquareFunction size={18} />
          <input
            value={form.customModel}
            placeholder={activeModel?.model || "claude-sonnet-4-6"}
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                customModel: event.target.value
              }))
            }
          />
        </div>
      </label>

      <label className="audit-toggle">
        <input
          type="checkbox"
          checked={form.enableTokenAudit}
          onChange={(event) =>
            setForm((current) => ({ ...current, enableTokenAudit: event.target.checked }))
          }
        />
        <span className="checkbox-mark">
          <Check size={14} />
        </span>
        <span>
          倍率 / Token 用量审计
          <small>11 轮真实请求，用来判断缓存命中、用量倍率和乱扣风险</small>
        </span>
      </label>

      <label className="audit-toggle">
        <input
          type="checkbox"
          checked={form.enableBalanceAudit}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              enableBalanceAudit: event.target.checked,
              enableTokenAudit: event.target.checked ? true : current.enableTokenAudit
            }))
          }
        />
        <span className="checkbox-mark">
          <Check size={14} />
        </span>
        <span>
          余额扣费差分
          <small>检测前后读取余额，直接计算中转站后台实际扣费倍率</small>
        </span>
      </label>

      {form.enableBalanceAudit && (
        <div className="advanced-panel">
          <div className="form-grid">
            <label className="field">
              <span>余额查询接口</span>
              <div className="input-wrap">
                <Server size={18} />
                <input
                  value={form.balanceUrl}
                  placeholder="https://api.example.com/api/user/self"
                  onChange={(event) =>
                    setForm((current) => ({ ...current, balanceUrl: event.target.value }))
                  }
                />
              </div>
            </label>

            <label className="field">
              <span>余额 JSON 路径</span>
              <div className="input-wrap">
                <FileJson size={18} />
                <input
                  value={form.balanceJsonPath}
                  placeholder="data.quota"
                  onChange={(event) =>
                    setForm((current) => ({ ...current, balanceJsonPath: event.target.value }))
                  }
                />
              </div>
            </label>

            <label className="field">
              <span>余额单位</span>
              <div className="input-wrap">
                <Gauge size={18} />
                <select value={form.balanceUnit} onChange={(event) => updateBalanceUnit(event.target.value)}>
                  <option value="quota_500k">One API quota</option>
                  <option value="usd">USD</option>
                  <option value="cny">CNY</option>
                  <option value="raw">自定义单位</option>
                </select>
              </div>
            </label>

            <label className="field">
              <span>折算 USD 系数</span>
              <div className="input-wrap">
                <Activity size={18} />
                <input
                  inputMode="decimal"
                  value={form.balanceScaleToUsd}
                  placeholder="0.000002"
                  onChange={(event) =>
                    setForm((current) => ({ ...current, balanceScaleToUsd: event.target.value }))
                  }
                />
              </div>
            </label>

            <label className="field">
              <span>余额变化方向</span>
              <div className="input-wrap">
                <RefreshCw size={18} />
                <select
                  value={form.balanceDirection}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, balanceDirection: event.target.value }))
                  }
                >
                  <option value="auto">自动判断</option>
                  <option value="remaining">余额减少</option>
                  <option value="used">已用额度增加</option>
                </select>
              </div>
            </label>

            <label className="field">
              <span>余额接口鉴权</span>
              <div className="input-wrap">
                <KeyRound size={18} />
                <select
                  value={form.balanceAuthMode}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, balanceAuthMode: event.target.value }))
                  }
                >
                  <option value="same">跟随 API</option>
                  <option value="x-api-key">x-api-key</option>
                  <option value="bearer">Bearer</option>
                  <option value="both">双头兼容</option>
                  <option value="none">不发送鉴权头</option>
                </select>
              </div>
            </label>
          </div>
        </div>
      )}

      {loading && (
        <div className="task-progress">
          <div className="task-progress-top">
            <span>{taskLabel || "检测中"}</span>
            <strong>{Math.max(0, Math.min(100, Math.round(taskProgress || 0)))}%</strong>
          </div>
          <div className="task-progress-bar">
            <span style={{ width: `${Math.max(4, Math.min(100, taskProgress || 4))}%` }} />
          </div>
          <div className="progress-row">
            {PROGRESS_STEPS.map((step, index) => {
              const Icon = step.icon;
              return (
                <span
                  className={
                    index === progressIndex
                      ? "progress-step active"
                      : index < progressIndex
                        ? "progress-step done"
                        : "progress-step"
                  }
                  key={step.label}
                >
                  <Icon size={15} />
                  {step.label}
                </span>
              );
            })}
          </div>
        </div>
      )}

      {error && (
        <div className="error-banner">
          <AlertTriangle size={18} />
          {error}
        </div>
      )}

      <div className="submit-row">
        <button className="primary-button" disabled={loading} type="submit">
          {loading ? <LoaderCircle className="spin" size={18} /> : <Play size={18} />}
          {loading ? "检测中" : "开始检测"}
        </button>
      </div>
    </form>
  );
}

function Report({ report }) {
  const reportText = useMemo(() => JSON.stringify(report, null, 2), [report]);
  const observedModel = report.target?.observedModel || report.target?.model;
  const resultItems = report.resultItems?.length
    ? report.resultItems
    : [
        { key: "tag_check", label: "LLM 指纹验证", status: report.scores?.tag_check ? "pass" : "fail" },
        { key: "structure", label: "结构完整性", status: report.scores?.structure ? "pass" : "fail" },
        { key: "behavior", label: "行为验证", status: report.scores?.behavior ? "pass" : "fail" },
        { key: "signature_proto", label: "签名校验", status: report.scores?.signature_proto ? "pass" : "fail" },
        { key: "multimodal", label: "多模态能力", status: report.scores?.multimodal ? "pass" : "fail" }
      ];

  function downloadReport() {
    const blob = new Blob([reportText], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `relayproof-${report.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function copyReportId() {
    await navigator.clipboard.writeText(report.id);
  }

  return (
    <section className="report-section" id="report">
      <div className="cctest-card">
        <div className="cctest-header">
          <div>
            <h2>检测结果</h2>
            <span>@RelayProof （Claude 中转站倍率与掺假检测）</span>
          </div>
          <div className="report-actions">
            <button className="secondary-button" type="button" onClick={downloadReport}>
              <Download size={17} />
              下载报告
            </button>
            <button className="secondary-button id-only" type="button" onClick={copyReportId}>
              <Clipboard size={16} />
              {report.id}
            </button>
          </div>
        </div>

        <div className="cctest-overview">
          <div className="percent-wrap">
            <div className={`percent-ring ${scoreTone(report.score)}`} style={{ "--score": report.score }}>
              <span>{report.score}%</span>
            </div>
            <p>
              <span>{report.target.model}</span>
              <ChevronRight size={13} />
              <strong>{observedModel}</strong>
            </p>
          </div>

          <div className="result-list">
            {resultItems.map((item) => (
              <div className="result-line" key={item.key}>
                <span className={`mini-status ${item.status}`}>
                  {item.status === "pass" ? (
                    <Check size={12} />
                  ) : item.status === "warn" ? (
                    <AlertTriangle size={12} />
                  ) : (
                    <XCircle size={12} />
                  )}
                </span>
                <strong>{item.label}</strong>
                <em className={`status-pill-result ${item.status}`}>{statusText(item.status)}</em>
              </div>
            ))}
          </div>
        </div>

        <div className="cctest-metrics">
          <Metric label="延迟" value={report.metrics?.formattedLatency || `${report.metrics?.totalLatencyMs ?? 0}ms`} />
          <Metric label="TOKENS/秒" value={report.metrics?.tokensPerSecond ?? 0} />
          <Metric label="输入 TOKENS" value={report.metrics?.inputTokens ?? 0} />
          <Metric label="输出 TOKENS" value={report.metrics?.outputTokens ?? 0} />
        </div>

        <div className="verdict-box">
          {report.apiWarnings?.length > 0 && (
            <p className="api-warning">
              部分检测项出现 API 错误（{report.apiWarnings.join("、")}），推荐重试，多次出现说明该 API 存在问题。
            </p>
          )}
          <p>
            <span>判定结论：</span>
            <strong>{report.verdictText || report.summary.detail}</strong>
          </p>
          <small>{report.marketReference || "市场参考价：需结合倍率审计和供应商账单复核"}</small>
        </div>

        <details className="raw-details">
          <summary>查看详细证据</summary>
          <div className="checks-grid">
            {report.checks.map((check) => (
              <CheckCard check={check} key={check.id} />
            ))}
          </div>
        </details>
      </div>

      {report.tokenAudit && <TokenAudit details={report.tokenAudit} />}
    </section>
  );
}

function scoreTone(score) {
  if (score >= 90) return "success";
  if (score >= 70) return "warning";
  return "danger";
}

function statusText(status) {
  if (status === "pass") return "通过";
  if (status === "warn") return "警告";
  return "失败";
}

function ScoreBreakdown({ scores = {}, metrics = {}, suggestions = [] }) {
  const rows = [
    ["LLM 指纹验证", scores.tag_check ?? 0, 10],
    ["结构完整性", scores.structure ?? 0, 20],
    ["行为验证", scores.behavior ?? 0, 30],
    ["签名校验", scores.signature_proto ?? 0, 30],
    ["多模态能力", scores.multimodal ?? 0, 10]
  ];

  return (
    <section className="score-panel">
      <div className="score-bars">
        {rows.map(([label, value, max]) => (
          <div className="score-row" key={label}>
            <div className="score-row-head">
              <span>{label}</span>
              <strong>
                {value}/{max}
              </strong>
            </div>
            <div className="score-track">
              <span style={{ width: `${Math.max(0, Math.min(100, (value / max) * 100))}%` }} />
            </div>
          </div>
        ))}
      </div>
      <div className="metric-row compact">
        <Metric label="总耗时" value={`${metrics.totalLatencyMs ?? 0}ms`} />
        <Metric label="Input Tokens" value={metrics.inputTokens ?? 0} />
        <Metric label="Output Tokens" value={metrics.outputTokens ?? 0} />
        <Metric label="Cache Read" value={metrics.cacheReadInputTokens ?? 0} />
      </div>
      <div className="suggestion-box">
        {(suggestions.length ? suggestions : ["暂无额外建议"]).map((item) => (
          <p key={item}>
            <ChevronRight size={15} />
            {item}
          </p>
        ))}
      </div>
    </section>
  );
}

function CheckCard({ check }) {
  const Icon = {
    pass: Check,
    warn: AlertTriangle,
    fail: XCircle,
    skipped: Timer
  }[check.status];

  return (
    <article className={`check-card ${check.status}`}>
      <div className="check-head">
        <span className="status-icon">
          <Icon size={18} />
        </span>
        <div>
          <h3>{check.title}</h3>
          <p>{check.summary}</p>
        </div>
      </div>

      <div className="evidence-list">
        {(check.evidence || []).slice(0, 5).map((item) => (
          <div className="evidence-item" key={`${check.id}-${item.label}`}>
            <span>{item.label}</span>
            <strong>{item.value}</strong>
          </div>
        ))}
      </div>
    </article>
  );
}

function TokenAudit({ details }) {
  const billing = details.billingAudit;

  return (
    <section className="token-panel">
      <div className="section-heading">
        <p className="eyebrow">Token Audit</p>
        <h2>倍率与用量明细</h2>
      </div>
      <div className="metric-row">
        <Metric label="风险判断" value={details.riskLabel || "待判断"} />
        {billing?.actualMultiplier != null && (
          <Metric label="实扣倍率" value={`${billing.actualMultiplier.toFixed(2)}x`} />
        )}
        <Metric label="缓存成本比" value={formatRatio(details.cacheCostRatio)} />
        <Metric label="估算费用" value={`$${details.estimatedCost.toFixed(5)}`} />
        <Metric label="无缓存估算" value={`$${details.noCacheCost.toFixed(5)}`} />
      </div>
      <div className="token-note">
        {details.conclusion ||
          "该倍率是基于 API 返回 usage 与 prompt cache 行为的黑盒判断；若中转站后台单独扣余额且不暴露余额接口，需要结合余额前后差额复核。"}
      </div>
      <div className="metric-row compact">
        <Metric label="缓存命中" value={`${details.cacheHitRounds}/11`} />
        <Metric label="输入 Token" value={details.totals.inputTokens} />
        <Metric label="输出 Token" value={details.totals.outputTokens} />
        <Metric label="Cache Read" value={details.totals.cacheReadInputTokens} />
      </div>
      {billing && <BillingAudit details={billing} />}
      <div className="round-table">
        <div className="round-head">
          <span>轮次</span>
          <span>状态</span>
          <span>Input</span>
          <span>Output</span>
          <span>Cache Read</span>
          <span>耗时</span>
        </div>
        {details.rounds.map((round) => (
          <div className="round-row" key={round.round}>
            <span>#{round.round}</span>
            <span>{round.ok ? "OK" : "ERR"}</span>
            <span>{round.usage.inputTokens}</span>
            <span>{round.usage.outputTokens}</span>
            <span>{round.usage.cacheReadInputTokens}</span>
            <span>{round.latencyMs}ms</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function BillingAudit({ details }) {
  const multiplier =
    details.actualMultiplier == null ? "未知" : `${details.actualMultiplier.toFixed(2)}x`;
  const deducted = details.deductedUsd == null ? "未知" : `$${details.deductedUsd.toFixed(6)}`;
  const raw = details.deductedRaw == null ? "未知" : Number(details.deductedRaw).toLocaleString("en-US");

  return (
    <div className={`billing-box ${details.level || "normal"}`}>
      <div className="billing-head">
        <strong>{details.label || "余额倍率实测"}</strong>
        <span>{multiplier}</span>
      </div>
      <div className="metric-row compact">
        <Metric label="扣费折算" value={deducted} />
        <Metric label="原始差额" value={raw} />
        <Metric label="余额字段" value={details.path || "自动识别"} />
        <Metric label="折算系数" value={details.scaleToUsd ?? "未知"} />
      </div>
      <p>{details.conclusion || details.summary}</p>
    </div>
  );
}

function formatRatio(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "未知";
  return `${value.toFixed(2)}x`;
}

function Metric({ label, value }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function FaqView() {
  return (
    <main className="subpage">
      <section className="subpage-hero">
        <p className="eyebrow">FAQ</p>
        <h1>常见问题</h1>
        <p>围绕安全、准确性、用量审计和中转站兼容性的关键说明。</p>
      </section>
      <section className="faq-list">
        {FAQS.map((item) => (
          <article className="faq-item" key={item.question}>
            <h2>{item.question}</h2>
            <p>{item.answer}</p>
          </article>
        ))}
      </section>
    </main>
  );
}

function ContactView({ contact, contactState, handleContact, setContact }) {
  return (
    <main className="subpage">
      <section className="subpage-hero">
        <p className="eyebrow">Contact</p>
        <h1>联系我们</h1>
        <p>可用于私有化部署、企业检测面板、账单校验规则和定制报告模板。</p>
      </section>
      <form className="contact-panel" onSubmit={handleContact}>
        <label className="field">
          <span>姓名</span>
          <div className="input-wrap">
            <MessageCircle size={18} />
            <input
              required
              value={contact.name}
              onChange={(event) => setContact((current) => ({ ...current, name: event.target.value }))}
            />
          </div>
        </label>
        <label className="field">
          <span>邮箱</span>
          <div className="input-wrap">
            <FileJson size={18} />
            <input
              required
              type="email"
              value={contact.email}
              onChange={(event) => setContact((current) => ({ ...current, email: event.target.value }))}
            />
          </div>
        </label>
        <label className="field">
          <span>内容</span>
          <textarea
            required
            rows={7}
            value={contact.message}
            onChange={(event) => setContact((current) => ({ ...current, message: event.target.value }))}
          />
        </label>
        <button className="primary-button" disabled={contactState === "loading"} type="submit">
          {contactState === "loading" ? <LoaderCircle className="spin" size={18} /> : <Send size={18} />}
          {contactState === "loading" ? "提交中" : "发送"}
        </button>
        {contactState === "success" && <p className="form-note success">已收到，我们会尽快处理。</p>}
        {contactState === "error" && <p className="form-note danger">提交失败，请稍后重试。</p>}
      </form>
    </main>
  );
}

export default App;
