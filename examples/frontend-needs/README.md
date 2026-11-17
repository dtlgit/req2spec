# 产品接口需求验证样例

通用用法见[根 README](../../README.md)。本目录保存历史合成产物，不是业务验收；文档2及后端样例已不属于当前流程，保留但不更新。

```powershell
npm run build
node scripts/verify-frontend-needs-mcp.mjs
```

脚本用新 stdio MCP 验证产品增删改及两条查询、单文档和热缓存；只写临时目录，不覆盖本目录。
