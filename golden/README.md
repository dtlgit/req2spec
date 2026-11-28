# 真实金标准验收

通用命令见[根 README](../README.md#8-验证与评测)，调优规范见 [AGENT.md](../AGENT.md#质量与准确性)。`manifest.json` 的 3 组真实案例仍待材料及人审，候选划分可按实际资料调整；合成样例不计入验收。

```text
case-01-{project}/
  prd.md
  demo/                    # 可选，契约记录实际源码集合 hash
  business-analysis.json   # 可选，绑定当前 hash 的冻结 Agent 补充
  contract.expected.json
  review.md
```

1. 人工核对预期前端契约、`evidence/usage`、来源 hash；Demo hash 使用 `readDemoFiles` 的实际集合/忽略规则。证据行号用 `Lx/Lx-y`，章节标记须核对原文后转换。
2. 真人批准后在 manifest 填 `directory/approvedBy/approvedAt`。`golden:check` 只验证记录、契约及来源可核对，不证明语义或审批身份真实。CI 的 `golden` job 在 manifest 尚无任何真实案例目录时跳过并在 Step Summary 标注 pending，补入目录后每次 push 严格执行 `golden:evaluate`；本地命令始终严格失败。
3. `golden:report` 得到候选指标；人审后创建 `metrics.frontend.baseline.json`，保留报告的 `evaluationVersion/datasetHash/cases/aggregate`，增加真实 `approvedBy`、带时区的 `approvedAt`。
4. `golden:evaluate` 检查逐例和汇总退化；来源变更需重审，旧比较基线不迁移。无冻结补充只测静态抽取，交互/异常/提案语义另行人审，不伪造批准或达标结论。
