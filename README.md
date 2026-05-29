# RelayProof Claude API 检测站

一个可本地运行、可部署的 Claude / Anthropic Messages API 兼容检测网站。前端负责配置与报告展示，后端会对用户填写的接口发起真实请求，并生成结构化风险报告。

## 功能

- LLM 指纹验证，判断是否疑似 Claude 或其他模型冒充
- 结构完整性检测，覆盖非流式 Messages 和 SSE 流式事件链
- 行为验证，覆盖工具调用 `tool_use`
- 签名协议检测，覆盖扩展思考 `signature_delta`
- 多模态能力检测，覆盖图片输入
- 默认 11 轮 Token usage / prompt cache 倍率审计
- 可选余额扣费差分：检测前后读取余额接口，计算后台实扣倍率
- 兼容 `x-api-key`、`Authorization: Bearer`、双鉴权头等中转站常见鉴权方式
- 异步任务接口：`POST /api/check`，`GET /api/check/:taskId`
- 报告导出 JSON
- API Key 仅在单次请求内使用，报告只保存脱敏 Key

## 运行

```bash
npm install
npm run dev
```

访问：

- 前端：http://127.0.0.1:5173
- 后端健康检查：http://127.0.0.1:8787/api/health

## 构建与生产启动

```bash
npm run build
npm run start
```

生产环境默认禁止检测本机和常见内网地址，避免 SSRF 风险。确实需要检测内网兼容接口时：

```bash
ALLOW_PRIVATE_TARGETS=true npm run start
```

Windows PowerShell 可使用：

```powershell
$env:ALLOW_PRIVATE_TARGETS="true"; npm run start
```

## 说明

检测结果是证据化评分，不宣称能 100% 证明接口来源。它会按 LLM 指纹、结构完整性、行为验证、签名协议、多模态能力五类评分，并把 usage 和响应头痕迹汇总成风险判断；真正上线时建议结合供应商账单、请求日志和密钥权限策略一起使用。

真实倍率要以余额差分为准：如果中转站后台按隐藏倍率扣余额，但 `/v1/messages` 仍返回正常 usage，单靠 usage 只能做风险判断。启用余额扣费差分后，可填写类似 `/api/user/self` 的余额查询接口、JSON 路径（如 `data.quota`）和折算 USD 系数。常见 One API / New API 风格 quota 可使用 `500000 quota = 1 USD` 的预设。

兼容目标站的异步任务形态：

```bash
curl -X POST http://127.0.0.1:8787/api/check \
  -H "content-type: application/json" \
  -d "{\"url\":\"https://api.anthropic.com/v1/messages\",\"apiKey\":\"sk-ant-...\",\"authMode\":\"x-api-key\",\"model\":\"claude-sonnet-4-6\",\"checkTokenUsage\":true}"
```

带余额倍率实测：

```bash
curl -X POST http://127.0.0.1:8787/api/check \
  -H "content-type: application/json" \
  -d "{\"url\":\"https://relay.example.com\",\"apiKey\":\"sk-...\",\"authMode\":\"bearer\",\"model\":\"claude-sonnet-4-6\",\"enableBalanceAudit\":true,\"balanceUrl\":\"https://relay.example.com/api/user/self\",\"balanceJsonPath\":\"data.quota\",\"balanceUnit\":\"quota_500k\",\"balanceScaleToUsd\":\"0.000002\"}"
```

返回 `taskId` 后轮询：

```bash
curl http://127.0.0.1:8787/api/check/<taskId>
```
