# 集成样例

通用用法见[根 README](../../README.md)。源码目录运行合成样例：

```powershell
npm run examples:stage5
```

- `synthetic.config.json`：生成单文档草稿及分析文件，只验证工程流程，不计入真实验收。
- `titok-lottery-h5.config.json`：路径模板，放到真实项目根目录后调整需求与可选 Demo；未附真实材料。
- `mcp-client.npx.json`：要求客户端工作目录已安装工具；离线需预备依赖，保持 `MCP_OFFLINE=1`。
