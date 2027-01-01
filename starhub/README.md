# Yulor 星枢版（StarHub Edition）

本目录是 `y471823206/yulor` 的星枢版专属维护与运维入口。采用 **「单实例原地演进 + 上游只读巡检 + 选择性吸收」** 模式：

## 1. 分支与线上实例规范

| 分支 | 定位 | 线上实例 | 规则 |
| :--- | :--- | :--- | :--- |
| `starhub` | **唯一生产主干（星枢版）** | `https://ai.99starhub.com` (`127.0.0.1:4193`) | 所有自研定制功能在此分支开发、构建并原地升级上线 |
| `main` | **上游只读参照分支** | 不再单独部署 | 仅通过 `upstream/main` `--ff-only` 同步，用于巡检对比和按需 `cherry-pick` |

### 提交与防冲突纪律
- **Commit 规范**：使用 Conventional Commits，例如 `feat(starhub): ...`、`fix(starhub): ...`、`chore(starhub): ...`。
- **密钥红线**：严禁提交任何 `.env`、API Key、Token 或私钥；仓库内只保留 `.env.example`。
- **90% 外挂优先**：Skill / `/` 工作流以 `D:\久承星\G-AI\02-Skill\` 为唯一源头；重度能力优先封装为独立 MCP Server。
- **10% 独立模块**：需要改源码的定制功能尽量独立成文件（如 `packages/lmc-cli/src/modules/yulor/adminSpecialists.ts`、`packages/lmc-app/sources/starhub/`、`packages/lmc-server/sources/starhub/`），原生文件只留极薄挂载点，降低未来挑选吸收上游改动时的冲突。

## 2. 常用一键操作

### 上游迭代巡检（只拉取对比、不自动强行合并）
```powershell
pwsh -File .\starhub\sync-upstream.ps1
```
运行后会拉取 `upstream/main` 最新提交，输出：
1. 上游相对 `starhub` 的新增提交与版本标签；
2. 改动文件清单及与 `starhub` 定制文件的重叠预警；
3. 挑选吸收某条上游提交的 `git cherry-pick` 建议命令。

如需仅把本地 `main` 参照分支快进到最新上游（不动 `starhub`），可追加 `-UpdateMainMirror`。

### 一键安全发布与自动回滚（本机 -> VM 线上主实例）
```powershell
# 预演检查（只读，不改动线上）
pwsh -File .\starhub\deploy-starhub.ps1 -DryRun

# 完整发布前端皮肤 + 后端（约 3~5 分钟，自动备份 + 健康检查 + 失败自动回滚）
pwsh -File .\starhub\deploy-starhub.ps1 -Target center

# 仅改后端代码时的快速发布（约 15~30 秒，跳过前端重新打包）
pwsh -File .\starhub\deploy-starhub.ps1 -Target server-fast

# 仅更新 CLI（同步到 VM 与本机 Windows）
pwsh -File .\starhub\deploy-starhub.ps1 -Target cli

# 全量发布（前端 + 后端 + CLI）
pwsh -File .\starhub\deploy-starhub.ps1 -Target all

# 上线后如发现异常，一键手动回滚到上一版镜像
pwsh -File .\starhub\deploy-starhub.ps1 -Rollback
```

### 一键同步 Skill 与 `/` 工作流
```powershell
# 从 OB 知识库推送到线上主实例（ai.99starhub.com）
node D:\dev-projects\starhub\scripts\sync-yulor-skills.mjs --target replica
```
