import cors from "cors";
import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import { mkdir, appendFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODEL_OPTIONS, runAudit } from "./auditEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const dataDir = path.join(rootDir, "data");
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "127.0.0.1";

const app = express();
const reports = new Map();
const checkTasks = new Map();
const buckets = new Map();

app.disable("x-powered-by");
app.use(cors({ origin: true, credentials: false }));
app.use(express.json({ limit: "1mb" }));
app.use(rateLimit());

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "relayproof-api", models: MODEL_OPTIONS });
});

app.post("/api/check", (req, res) => {
  const taskId = crypto.randomUUID();
  const payload = {
    apiUrl: req.body?.url ?? req.body?.apiUrl,
    apiKey: req.body?.apiKey,
    model: req.body?.model,
    modelLabel: req.body?.modelLabel ?? req.body?.model,
    authMode: req.body?.authMode,
    enableTokenAudit:
      req.body?.checkTokenUsage === true ||
      req.body?.enableTokenAudit === true ||
      req.body?.enableBalanceAudit === true,
    enableBalanceAudit: req.body?.enableBalanceAudit === true,
    balanceUrl: req.body?.balanceUrl,
    balanceJsonPath: req.body?.balanceJsonPath,
    balanceUnit: req.body?.balanceUnit,
    balanceScaleToUsd: req.body?.balanceScaleToUsd,
    balanceDirection: req.body?.balanceDirection,
    balanceAuthMode: req.body?.balanceAuthMode,
    balanceMethod: req.body?.balanceMethod
  };

  checkTasks.set(taskId, {
    status: "running",
    progress: 2,
    step: 0,
    phase: "queued",
    label: "等待检测",
    checkTokenUsage: payload.enableTokenAudit,
    createdAt: Date.now(),
    expiresAt: Date.now() + 1000 * 60 * 60 * 6
  });

  runAudit(payload, {
    onProgress: (patch) => updateTask(taskId, patch)
  })
    .then((report) => {
      reports.set(report.id, { report, expiresAt: Date.now() + 1000 * 60 * 60 * 6 });
      checkTasks.set(taskId, {
        ...report,
        status: "done",
        progress: 100,
        step: payload.enableTokenAudit ? 6 : 5,
        phase: "done",
        label: "检测完成",
        checkTokenUsage: payload.enableTokenAudit,
        createdAt: Date.now(),
        expiresAt: Date.now() + 1000 * 60 * 60 * 6
      });
    })
    .catch((error) => {
      checkTasks.set(taskId, {
        status: "error",
        progress: 100,
        step: 0,
        phase: "error",
        label: "检测失败",
        checkTokenUsage: payload.enableTokenAudit,
        error: error?.message ?? "检测失败",
        createdAt: Date.now(),
        expiresAt: Date.now() + 1000 * 60 * 60 * 6
      });
    });

  res.json({ taskId });
});

app.get("/api/check/:id", (req, res) => {
  pruneReports();
  const task = checkTasks.get(req.params.id);
  if (!task) {
    res.status(404).json({ ok: false, error: "Task not found" });
    return;
  }

  res.json(task);
});

app.post("/api/audits", async (req, res) => {
  try {
    const report = await runAudit(req.body);
    pruneReports();
    reports.set(report.id, { report, expiresAt: Date.now() + 1000 * 60 * 60 * 6 });
    res.json({ ok: true, report });
  } catch (error) {
    res.status(400).json({
      ok: false,
      error: error?.message ?? "检测失败"
    });
  }
});

app.get("/api/reports/:id", (req, res) => {
  pruneReports();
  const entry = reports.get(req.params.id);
  if (!entry) {
    res.status(404).json({ ok: false, error: "报告不存在或已过期" });
    return;
  }

  res.json({ ok: true, report: entry.report });
});

app.post("/api/contact", async (req, res) => {
  try {
    const name = cleanText(req.body?.name, 60);
    const email = cleanText(req.body?.email, 120);
    const message = cleanText(req.body?.message, 1600);

    if (!name || !email || !message) {
      res.status(400).json({ ok: false, error: "请完整填写姓名、邮箱和内容" });
      return;
    }

    await mkdir(dataDir, { recursive: true });
    await appendFile(
      path.join(dataDir, "contact-messages.jsonl"),
      `${JSON.stringify({ name, email, message, createdAt: new Date().toISOString() })}\n`,
      "utf8"
    );

    if (process.env.CONTACT_WEBHOOK_URL) {
      fetch(process.env.CONTACT_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, email, message })
      }).catch(() => {});
    }

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ ok: false, error: error?.message ?? "提交失败" });
  }
});

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

app.listen(port, host, () => {
  console.log(`RelayProof API listening on http://${host}:${port}`);
});

function pruneReports() {
  const now = Date.now();
  for (const [id, entry] of reports) {
    if (entry.expiresAt < now) reports.delete(id);
  }
  for (const [id, entry] of checkTasks) {
    if (entry.expiresAt < now) checkTasks.delete(id);
  }
}

function updateTask(taskId, patch) {
  const previous = checkTasks.get(taskId);
  if (!previous) return;

  checkTasks.set(taskId, {
    ...previous,
    ...patch,
    expiresAt: Date.now() + 1000 * 60 * 60 * 6
  });
}

function cleanText(value, maxLength) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function rateLimit() {
  const windowMs = 1000 * 60 * 10;
  const maxRequests = 60;

  return (req, res, next) => {
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const now = Date.now();
    const bucket = buckets.get(key) ?? { count: 0, resetAt: now + windowMs };

    if (bucket.resetAt < now) {
      bucket.count = 0;
      bucket.resetAt = now + windowMs;
    }

    bucket.count += 1;
    buckets.set(key, bucket);

    if (bucket.count > maxRequests) {
      res.status(429).json({ ok: false, error: "请求过于频繁，请稍后再试" });
      return;
    }

    next();
  };
}
