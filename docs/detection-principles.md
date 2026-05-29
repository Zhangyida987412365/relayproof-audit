# RelayProof 检测原理说明

本文档说明当前项目如何检测 Claude / Anthropic Messages API 中转站的真实性、兼容性、倍率与异常扣费风险。

先说边界：这里做的是黑盒检测，不是拿到了 Anthropic 内部系统，也不是完整复刻 CCTest 闭源后端。它通过真实请求、协议结构、能力行为、响应头、usage、prompt cache 和余额差分来交叉取证，判断一个中转站是否像官方 Claude、是否疑似逆向兼容层、是否掺假换模型、是否乱扣倍率。

## 1. 输入与任务创建

用户在前端填写：

- API 地址，例如 `https://relay.example.com`
- API Key
- 鉴权方式：`x-api-key`、`Authorization: Bearer`、双头兼容或不发送鉴权头
- 目标模型，例如 `claude-sonnet-4-6`
- 是否开启 Token / 倍率审计
- 可选余额查询接口，用于实测后台扣费倍率

后端入口是：

- `POST /api/check`
- `GET /api/check/:taskId`

`POST /api/check` 会创建异步任务，前端轮询任务状态。这样长检测不会卡死浏览器。

对应代码：

- `server/index.js`
- `server/auditEngine.js`

## 2. URL 标准化

后端会把用户输入的 API 地址标准化：

- 如果没有协议，默认补 `https://`
- 如果地址是根路径，自动拼成 `/v1/messages`
- 如果用户已经填了 `/v1/messages`，就直接使用

示例：

```text
https://relay.example.com
=> https://relay.example.com/v1/messages

https://relay.example.com/v1
=> https://relay.example.com/v1/messages

https://relay.example.com/v1/messages
=> https://relay.example.com/v1/messages
```

生产环境默认会拦截 localhost、127.0.0.1、10.x、192.168.x、172.16-31.x 等内网地址，避免被拿来做 SSRF 扫描。

## 3. 鉴权兼容

不同中转站鉴权方式不一样，所以支持四种模式：

```text
x-api-key:       x-api-key: <key>
bearer:          Authorization: Bearer <key>
both:            同时发送 x-api-key 和 Authorization
none:            不发送鉴权头
```

官方 Anthropic 通常使用 `x-api-key`。很多中转站为了兼容 OpenAI 风格，会使用 Bearer。

## 4. 非流式 Messages 结构检测

第一步发一个最基础的非流式 Messages 请求。

目的：

- 检查 `/v1/messages` 是否存在
- 检查 Key 是否可用
- 检查返回结构是否接近 Anthropic Messages API
- 检查是否返回标准 `usage`
- 检查模型能否按要求返回 nonce

核心判断点：

```text
HTTP 是否 2xx
type 是否为 message
role 是否为 assistant
content 是否为数组
是否有 message id
usage 是否存在
回复中是否包含本轮 nonce
```

如果这里出现 401、403、404、422、超时或网络错误，会停止后续高消耗检测，避免继续浪费用户 Key。

能识别的典型问题：

- 填的是官网首页，不是 API 根地址
- `/v1/messages` 不存在
- Key 无效
- 中转站不兼容 Anthropic Messages API
- 只套了一个网页服务或错误代理

## 5. LLM 指纹验证

第二步让模型用极短 JSON 自报运行家族，例如：

```json
{
  "provider_family": "...",
  "model_family": "...",
  "confidence": "..."
}
```

然后结合响应中的 `model` 字段判断：

- 是否出现 `claude` / `anthropic`
- 是否出现 `openai`、`chatgpt`、`gpt-`、`gemini`、`deepseek`、`qwen`、`kimi`、`grok`、`llama` 等非 Claude 家族痕迹

这一步不是单独定罪证据，因为模型可能被提示词影响，但它是很有用的弱证据。

典型风险：

- 中转站宣称 Claude，实际接的是 GPT / Gemini / Qwen
- 返回模型字段被伪造，但模型自报露馅
- 模型自报不稳定，需要结合后续结构和能力项判断

## 6. 流式 SSE 结构检测

第三步发 `stream: true` 请求，检查 Anthropic SSE 事件链。

标准事件大致应包含：

```text
message_start
content_block_start
content_block_delta
content_block_stop
message_delta
message_stop
```

检测内容：

- 返回是否是可解析 SSE
- 事件顺序和类型是否完整
- 是否能解析出文本增量
- 流式 usage 是否能被识别

很多简陋中转只实现了非流式 JSON，流式会露出问题。

典型风险：

- 返回的是普通 JSON，不是 SSE
- SSE 事件名仿得不完整
- 只转发文本，丢失 `message_delta` / `message_stop`
- 流式 usage 异常

## 7. 工具调用行为验证

第四步强制模型调用一个测试工具：

```text
tool_choice: { type: "tool", name: "audit_echo" }
```

期望响应里出现：

```text
content block type = tool_use
tool name = audit_echo
input.nonce = relayproof-tool
```

检测目的：

- 判断中转站是否完整支持 Anthropic tool use
- 判断是否只是文本模型包装层
- 判断强制工具选择是否被正确处理

典型风险：

- 不支持 `tools`
- 忽略 `tool_choice`
- 把工具调用伪装成普通文本
- 降级到了不支持工具的模型

## 8. Web Search 能力检测

第五步尝试使用 Anthropic 风格的 server tool：

```text
web_search_20250305
```

这一步主要用来检测高级能力通道是否被保留。

结果解释：

- 通过：说明中转站支持相关 server tool
- 403：常见，说明 Key 或中转通道没有该能力
- 400 / 422：可能是不支持该工具格式
- 404 / HTML：可能不是标准 API 服务

这项不是所有 Claude Key 都一定支持，所以它在判定中更偏向行为完整性证据，而不是唯一真假标准。

## 9. Thinking Signature 签名协议检测

第六步开启扩展思考：

```json
{
  "thinking": {
    "type": "enabled",
    "budget_tokens": 1024
  },
  "stream": true
}
```

然后检查流式事件中是否出现：

```text
thinking_delta
signature_delta
```

检测目的：

- 官方 Anthropic 的 extended thinking 流式协议会包含特殊 thinking / signature 增量
- 一些逆向平台或兼容层只模拟普通文本，不完整支持签名协议
- 如果签名协议缺失，说明链路可能被删减、反代平台不完整，或模型/Key 不具备该能力

这一步权重较高，因为它比普通文本回复更难完整仿造。

典型风险：

- 只返回普通 `text_delta`
- 没有 `thinking_delta`
- 没有 `signature_delta`
- 中转站过滤了 thinking block
- 逆向兼容层没有实现 Anthropic 原生流式协议

## 10. 图片多模态检测

第七步发送一个 1x1 红色 PNG，让模型识别颜色。

检测目的：

- 判断是否支持 Anthropic 图片输入 block
- 判断中转是否把图片 block 丢掉
- 判断实际模型是否具备视觉能力

期望回复包含红色相关描述。

典型风险：

- 400 / 422：不支持图片 block
- 403：Key 没权限
- 回复完全无关：可能图片未传到模型
- 文字模型冒充多模态模型

## 11. PDF 文档多模态检测

第八步发送一个内联 PDF，里面包含测试短语 `RelayProof OK`。

检测目的：

- 判断是否支持 PDF document block
- 判断文档输入是否被转发
- 判断多模态文档能力是否完整

期望回复能识别 PDF 中的英文短语。

典型风险：

- 不支持 `document` block
- 中转站丢弃 PDF 内容
- 只支持图片，不支持文档
- 模型实际能力降级

## 12. 响应头与渠道痕迹检测

每次请求都会收集响应头和文本预览，辅助判断渠道：

```text
anthropic
aws-bedrock
vertex
web-server
unknown
```

检测信号包括：

- `anthropic` 相关 header
- `x-amzn` / `bedrock` 痕迹
- `x-goog` / `vertex` 痕迹
- `nginx`、HTML、404 页面等网页服务痕迹
- request id / trace id / ray id

这一步只做辅助判断，因为很多中转站会清洗响应头。

## 13. Token / Prompt Cache 审计

如果开启 Token 审计，会连续发 11 轮请求。

每轮都包含一个重复的大文本块，并加：

```json
{
  "cache_control": {
    "type": "ephemeral"
  }
}
```

请求头包含：

```text
anthropic-beta: prompt-caching-2024-07-31
```

检测内容：

- 每轮是否成功
- 是否返回 usage
- `input_tokens`
- `output_tokens`
- `cache_creation_input_tokens`
- `cache_read_input_tokens`
- cache 命中轮数
- 估算费用
- 无缓存情况下的估算费用
- 缓存成本比

如果缓存正常，后续轮次应出现 `cache_read_input_tokens`。如果一直没有 cache read，可能说明：

- 中转站不支持 prompt cache
- 中转站吞掉了 cache_control
- 中转站后台没有按缓存价格结算
- 模型或 Key 不支持缓存

## 14. 官方价格估算

项目内置了模型估算价格：

```text
Opus:   input $5 / MTok, output $25 / MTok
Sonnet: input $3 / MTok, output $15 / MTok
Haiku:  input $1 / MTok, output $5 / MTok
```

同时估算：

```text
cache write price
cache read price
```

计算公式：

```text
estimatedCost =
  inputTokens / 1_000_000 * inputPrice
+ outputTokens / 1_000_000 * outputPrice
+ cacheCreationInputTokens / 1_000_000 * cacheWritePrice
+ cacheReadInputTokens / 1_000_000 * cacheReadPrice
```

注意：这是按 API 返回 usage 做的估算。如果中转站后台偷偷加倍率扣余额，但仍返回正常 usage，单靠 usage 无法证明真实扣费倍率。

## 15. 余额扣费差分

这是倍率检测里最硬的一步。

如果用户配置余额查询接口，系统会：

1. Token 审计前读取一次余额
2. 执行 11 轮 Token / cache 审计
3. Token 审计后再读取一次余额
4. 计算前后余额差
5. 把余额差折算成 USD
6. 与官方 usage 估算成本对比

公式：

```text
deductedUsd = deductedRaw * scaleToUsd
actualMultiplier = deductedUsd / estimatedCost
```

余额方向支持：

```text
remaining: 余额减少
used:      已用额度增加
auto:      自动取前后差额绝对值
```

常见 One API / New API 风格：

```text
500000 quota = 1 USD
scaleToUsd = 0.000002
```

判定逻辑：

```text
actualMultiplier > 1.35  => 实扣偏高，高风险
actualMultiplier > 1.15  => 实扣可疑，需复核
actualMultiplier 过低    => 可能是账单延迟、字段选错或并发干扰
```

为什么这一步重要：

- usage 是接口返回的声明值
- 余额差分是后台实际扣费结果
- 判断“有没有乱扣倍率”，最终要以余额差分为准

## 16. 五类 CCTest 风格评分

最终报告聚合为五类：

```text
LLM 指纹验证     10 分
结构完整性       20 分
行为验证         30 分
签名校验         30 分
多模态能力       10 分
```

对应关系：

```text
LLM 指纹验证:
  fingerprint

结构完整性:
  core
  stream

行为验证:
  behavior
  websearch

签名校验:
  signature_proto

多模态能力:
  multimodal_image
  multimodal_doc
```

单项聚合规则：

```text
全部通过 => pass，拿满分
有 warn  => warn，拿一半分
有 fail / skipped => fail，拿 0 分
```

最后把五类分数相加得到总分。

## 17. 判定结论

报告会输出类似这些结论：

```text
official
official_flawed
unofficial
reversed
not_claude
```

大致含义：

```text
official:
  高分，签名通过，渠道像官方 Anthropic

official_flawed:
  基本是 Claude，但存在瑕疵，需要结合 Token / 余额复核

unofficial:
  像 Claude，但渠道可能是 Bedrock / Vertex 等非官方 Console 直连

reversed:
  像 Claude 模型，但签名、渠道或协议不完整，可能是其他平台逆向或兼容层

not_claude:
  指纹失败或核心结构失败，疑似非 Claude 冒充
```

## 18. 报告证据

报告会保存结构化证据：

- HTTP 状态
- 耗时
- Content-Type
- 返回模型
- 回复片段
- usage
- SSE 事件序列
- 工具调用结果
- WebSearch 结果
- thinking / signature 事件
- 图片 / PDF 回复
- 响应头渠道痕迹
- Token 审计轮次
- 余额差分结果

API Key 不会原文保存，报告里只保留脱敏片段。

## 19. 为什么能识别“逆向”或“黑中转”

很多中转站能伪造简单文本回复，但完整仿造以下组合很难：

```text
Messages 非流式结构
SSE 流式事件链
tool_use 行为
server tool 行为
extended thinking signature
图片 block
PDF document block
usage / prompt cache
余额扣费差分
响应头渠道痕迹
```

只要其中几项明显异常，就能形成风险画像。

特别是：

- 普通文本正常，但 tool_use 不行：可能是简化兼容层
- 非流式正常，但 SSE 不完整：可能是半成品代理
- 模型像 Claude，但 signature 缺失：可能是逆向或删减通道
- 多模态失败：可能是模型降级或 block 被吞
- usage 正常，但余额扣费过高：可能是后台加倍率
- 返回 HTML / 404：多半填错地址或不是 API 服务

## 20. 局限与误判来源

这些情况可能导致误判或需要复测：

- Key 本身没有 WebSearch、thinking、PDF 等权限
- Anthropic 官方能力随模型和日期变化
- 中转站限流或临时故障
- 网络抖动导致超时
- 余额接口有延迟结算
- 用户选错余额 JSON 路径
- 服务器同时有其他请求消耗同一个 Key
- 某些平台清洗响应头，导致渠道判断变弱

所以报告不是一句“绝对真假”，而是一组证据和风险等级。

## 21. 最推荐的实测流程

如果要检测一个中转站，建议按这个流程：

1. 先用小额 Key
2. 填 API 根地址，不要填官网页面
3. 选择正确鉴权方式
4. 开启 Token / 倍率审计
5. 如果供应商有余额接口，开启余额扣费差分
6. 确保检测期间这个 Key 没有其他请求
7. 跑完看五类评分
8. 再看 Token 审计和余额实扣倍率
9. 对异常项重复测一次，排除临时网络问题
10. 多次异常才下最终结论

## 22. 当前实现对应文件

核心后端：

```text
server/auditEngine.js
```

接口服务：

```text
server/index.js
```

前端表单和报告：

```text
src/App.jsx
src/styles.css
```

测试：

```text
tests/auditEngine.test.js
```

