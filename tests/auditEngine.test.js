import { describe, expect, it } from "vitest";
import {
  buildBillingAudit,
  computeScore,
  maskKey,
  messagesUrlFor,
  normalizeAuditInput,
  normalizeBaseUrl,
  parseSseEvents,
  readJsonPath
} from "../server/auditEngine.js";

describe("auditEngine helpers", () => {
  it("normalizes base URLs and messages endpoints", () => {
    expect(normalizeBaseUrl("api.example.com/")).toBe("https://api.example.com");
    expect(messagesUrlFor("https://api.example.com")).toBe("https://api.example.com/v1/messages");
    expect(messagesUrlFor("https://api.example.com/v1")).toBe("https://api.example.com/v1/messages");
    expect(messagesUrlFor("https://api.example.com/v1/messages")).toBe("https://api.example.com/v1/messages");
  });

  it("parses anthropic-style SSE blocks", () => {
    const events = parseSseEvents(
      [
        "event: message_start",
        'data: {"type":"message_start","message":{"usage":{"input_tokens":7}}}',
        "",
        "event: content_block_delta",
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}'
      ].join("\n")
    );

    expect(events).toHaveLength(2);
    expect(events[0].event).toBe("message_start");
    expect(events[0].json.message.usage.input_tokens).toBe(7);
    expect(events[1].json.delta.text).toBe("Hi");
  });

  it("masks API keys without exposing the secret", () => {
    expect(maskKey("sk-ant-1234567890abcd")).toBe("sk-ant-...abcd");
    expect(maskKey("short")).toBe("sho...");
  });

  it("scores weighted checks", () => {
    const score = computeScore([
      { status: "pass", weight: 10 },
      { status: "warn", weight: 10 },
      { status: "fail", weight: 10 }
    ]);

    expect(score).toBe(52);
  });

  it("normalizes auth and balance audit options", () => {
    const config = normalizeAuditInput({
      apiUrl: "https://relay.example.com",
      apiKey: "sk-ant-test-key",
      model: "claude-sonnet-4-6",
      authMode: "bearer",
      enableBalanceAudit: true,
      balanceUrl: "https://relay.example.com/api/user/self",
      balanceJsonPath: "data.quota",
      balanceUnit: "quota_500k"
    });

    expect(config.authMode).toBe("bearer");
    expect(config.balanceProbe.enabled).toBe(true);
    expect(config.balanceProbe.scaleToUsd).toBe(1 / 500000);
    expect(config.balanceProbe.authMode).toBe("bearer");
  });

  it("reads JSON paths and computes observed billing multipliers", () => {
    expect(readJsonPath({ data: { quota: 24997909 } }, "data.quota")).toBe(24997909);

    const audit = buildBillingAudit({
      balanceBefore: { ok: true, value: 500000, path: "data.quota" },
      balanceAfter: { ok: true, value: 495000, path: "data.quota" },
      estimatedCost: 0.005,
      noCacheCost: 0.006,
      config: {
        balanceProbe: {
          enabled: true,
          valid: true,
          unit: "quota_500k",
          scaleToUsd: 1 / 500000,
          direction: "remaining"
        }
      }
    });

    expect(audit.deductedUsd).toBeCloseTo(0.01);
    expect(audit.actualMultiplier).toBeCloseTo(2);
    expect(audit.level).toBe("danger");
  });
});
