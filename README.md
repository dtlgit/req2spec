# req2spec

统一需求输入，输出一份完整前端接口需求说明书供后端对齐。文本、表格、转写、Demo 同等可用，有什么分析什么。**规范只有两份载体：使用方法以本文件为准，Agent 分析与输出规范见 [AGENT.md](./AGENT.md)；`skills/` 只给操作步骤，不复制规范。**

## 1. 安装

Node.js >= 22。源码目录构建安装包：

```powershell
npm ci
npm pack
```

在使用项目安装，路径按实际位置调整：

```powershell
npm install E:/agent-create/req2spec/req2spec-0.1.0.tgz
npx --offline req2spec --help
```

严格离线需预备 tarball 和依赖。

可选方法论手册（不装也能用）：把 `node_modules/req2spec/skills/interface-contract-analysis` 复制到项目的 `.codebuddy/skills/` 或用户级 `~/.codebuddy/skills/`。它只给操作步骤，规范仍以本文件和 [AGENT.md](./AGENT.md) 为准。

## 2. 接入 MCP

stdio 配置：

```json
{
  "mcpServers": {
    "req2spec": {
      "command": "node",
      "args": ["E:/使用项目/node_modules/req2spec/release/cli.mjs", "--offline"],
      "env": { "MCP_OFFLINE": "1" }
    }
  }
}
```

源码先 `npm run build`，入口改为 `packages/mcp-server/dist/index.js`，见 [stdio 示例](./examples/mcp-client.stdio.json)。不要用 `npm start` 启动 stdio；更新后重连。

HTTP：

```powershell
node node_modules/req2spec/release/cli.mjs --offline --transport http --port 3000
```

连接 [本地 MCP](http://127.0.0.1:3000/mcp)，占用则换端口；可设 `MCP_HTTP_TOKEN` 并发送 `Authorization: Bearer <token>`，仅供受信任本地客户端。

## 3. 准备输入

| 参数 | 内容 |
|---|---|
| `requirements` | 文本、UTF-8 Markdown/文本、本地 DOCX/XLSX、图片或最多 16 份 `sources`；旧名 `prd` 二选一 |
| `demo` | 可选 Vue3/静态 HTML 源码目录，仅静态读取 |
| `project/feature` | 项目/功能名称；更新保持原名 |
| `outputDirectory` | 功能目录的父根，建议绝对路径 |

- 不要求 Demo、字段表或接口路径；缺什么只记来源限制，不反复声明。图片只登记，由 Agent 转写后与文本同等分析。
- `prd.uiModel` 抽取控件组：`label`、`control`、`options[].selected`、`optionCount`、`container/page` 与逐行证据；它是渲染依据，不是接口结论。选项由服务端下发时用 `businessAnalysis.requirements[].optionQuery` 声明选项查询，请求为无，响应为 `list[]` 分组选项；选择值属于另一个报表查询。
- 每份文本最多 2 MiB；Office 原文件 16 MiB、解压 32 MiB。Office 仅本地，不执行宏/OCR；旧 `.doc/.xls`、PDF 先导出文本。
- 图片只作证据：工具只登记 PNG/JPEG/WebP（单张 8 MiB、合计 24 MiB、最多 8 张）并返回 `imageRef`，不识别内容。先提交图片与文本取得 `imageRef`，再在同一 `ingest_prd` 提交图片与 `transcript`（`imageRef` 等于 `hash`）。转写属二手来源，覆盖最高 `candidate`，见 [AGENT.md](./AGENT.md#统一输入与证据等级)。
- Demo 最多 500 文件/16 MiB，不接受符号链接。支持 Vue3 SFC、JS/TS 类型/mock、路由/常见请求、静态 HTML 表单/绑定；不承诺 Vue2、React/TSX、bundle、运行时求值或任意动态调用图，限制保留未知项。
- 流水线默认离线；URL 需显式允许联网，`--offline/MCP_OFFLINE=1` 不能被 `offline:false` 覆盖。
- 已移除 `apiDoc/apiDocRef` 及后端比较工具，旧配置须删除对应参数。

## 4. 生成与核查

让 Agent 按 AGENT.md 阅读、补充 `businessAnalysis` 并解决阻塞，再以 `qualityMode: "strict"` 发布；工具不隐式调用模型，直接运行只得到静态候选。

先读 `read_analysis` 的 `digest`：一次给出来源、`uiModel`、章节、场景、需求、字段与阻塞；再按 `focus` 取逐字证据。`shape=collection` 的设置/口径面板按一个无请求参数的选项查询建模（`optionQuery`，响应统一 `{code,message,data}`，业务在 `data.list`）；有结果区的筛选面板才把选择组作为报表查询参数。

最小 `run_pipeline` 输入（默认保存未验证草稿）：

```json
{
  "project": "广告平台",
  "feature": "广告报表",
  "requirements": { "text": "用户可查询订单列表，按状态筛选并分页。" },
  "outputDirectory": "E:/使用项目/req2spec-output",
  "offline": true
}
```

compact 模式先 `ingest_prd` 获取 `prdRef`；`build_contract` 用 `prdRef`，流水线用 `requirementsRef` 替换原文输入，`requirements/prd/requirementsRef` 三选一。有 Demo 可复用 `demoRef`。`read_analysis` 查看 `quality` 及契约明细；阻塞未解时 strict 拒绝覆盖旧文档。`checks-passed` 不等于业务准确率或人工批准。

可向 Agent 提出：

```text
按 AGENT.md 分析 [需求路径]，项目 [project]，功能 [feature]，输出根 [绝对路径]。
完整核查交互和嵌套字段后 strict 发布一份说明书；已有产物在原路径更新。
```

## 5. 更新产物

```text
<输出根>/<project>-<feature>/          # 含连字符时追加 -<12位摘要> 消歧
  <feature>前端接口需求说明书.md
  分析文件/  # 契约/清单/覆盖/字段/质量审计/latest.json；state/ 评审运行；runs/ 历史
```

使用返回的 `outputs.document1File`、`featureDirectory`，不手工拼路径。省略 `feature` 时新运行用 `project`，已有目录从 manifest 恢复。

下次提交新来源及 `publication.updateTarget`；无上一响应则传原 `existingFeatureDirectory`。根目录取 `outputs.outputRootDirectory`，不要使用功能目录别名 `outputs.outputDirectory`。

发布先建目录，再按 manifest 删除本次不再产出的旧生成文件，只留可复用分析文件、用户文件与 `runs/` 历史；`created/updated/unchanged` 表示主文档状态。相同内容复用历史，旧两级目录不自动迁移；重生成替换原文档，不合并手工润色。

## 6. CLI 批量运行

创建 `req2spec.config.json`，路径相对配置文件：

```json
{
  "pipeline": {
    "project": "my-project",
    "feature": "产品管理",
    "requirements": { "path": "./prd.md" },
    "offline": true
  },
  "outputDirectory": "./req2spec-output"
}
```

```powershell
npx --offline req2spec run --config req2spec.config.json --offline
npx --offline req2spec watch --config req2spec.config.json --offline
```

`run` 返回路径和状态；`watch` 每两秒检查，Ctrl+C 停止。CLI 不替代 Agent 语义核对；[集成样例](./examples/integration/README.md)仅用于工程验证。

## 7. 工具与审核

| 工具 | 用途（compact） |
|---|---|
| `echo` | 连通性，必须传 `message`，原样返回 |
| `ingest_prd` / `ingest_demo` | 获取 `prdRef/demoRef`、hash |
| `read_analysis` | 先 `digest` 读骨架，再按 ref/view、focus/query、offset/limit 取明细 |
| `build_contract` | 获取 `frontendRef`、清单/审计摘要 |
| `render_contract_md` | 获取 `document1Ref`，不落盘 |
| `run_pipeline` | 落盘，返回路径及 `pipelineRef` |
| `get_review_queue` / `submit_review` | 人工审核队列/提交 |

默认 `MCP_CONTEXT_MODE=compact`（9 工具），引用存于 `MCP_ARTIFACT_DIRECTORY`，默认 `.req2spec/mcp-artifacts`；`full`（8 工具）传完整对象，不使用上述 refs。`read_analysis` 单页最多 12000 字符，沿 `nextOffset` 读完，`focus` 用精确 ID/文件名。产物含敏感材料，妥善保护。

省略 `generatedAt` 使用 `1970-01-01T00:00:00Z`；错误返回 `isError: true` 与 `error: {errorCode,message}`。来源/hash 错误重新 ingest，缺功能回原文补充，不编造证据。

人工审核：

```powershell
npx --offline req2spec review --context <outputs.reviewContextFile>
```

真人填写审核人、原因并确认，再重跑；审核不消除质量阻塞。

## 8. 验证与评测

| 命令 | 范围 |
|---|---|
| `npm run verify` | 构建、Schema、参考样例、测试 |
| `npm run release:check` | 发布包、安装、依赖审计、stdio |
| `npm run golden:check` | 三组真实来源、契约、证据和批准记录 |
| `npm run golden:report` | 精确接口/字段事实 precision、recall、无据新增、事实错误 |
| `npm run golden:evaluate` | 对照人审 `metrics.frontend.baseline.json`（`frontend-0.1`）阻止退化 |

真实案例准备见源码中的 `golden/README.md`；无冻结 `business-analysis.json` 时仅评估静态抽取。资料/批准基线缺失或来源改变时门禁失败，不自动迁移旧比较基线。当前真实材料未齐，工程通过不代表业务准确率；交互、异常和提案语义仍需人审。CI 的 `golden` job 在 `manifest.json` 还没有任何真实案例目录时跳过并在 Step Summary 标注 pending，补入目录后每次 push 严格执行 `golden:evaluate`。

## 9. 架构

```text
输入 -> prd-parser / demo-parser -> analysis-core -> contract-builder -> workflow-core -> mcp-server
```

- `prd-parser` / `demo-parser`：文本、Office、图片登记；Demo 静态读取。
- `analysis-core`：输入归一、复合 hash、证据与分析模型，是缓存与引用的一致来源。
- `contract-builder`：契约、`apiInventory`、`coverage`、`fieldAudit`、`quality` 与渲染。
- `workflow-core`：流水线、缓存、审核、发布；`mcp-server`：stdio/HTTP/CLI 与引用通道。
- 约束：工具只做静态分析、不调用模型；图片只登记并由 Agent 转写；单文档输出，`runs/` 不可变。

模块职责与规则见 [AGENT.md](./AGENT.md)。
