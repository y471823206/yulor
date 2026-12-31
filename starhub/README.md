# Yulor 星枢版（StarHub Edition）

本目录是 `y471823206/yulor` 的星枢版专属维护与运维入口，严格遵循 **「单仓库双分支 + 外挂优先 + 极薄挂载层」** 规范，确保随时可一键吸收上游 `MoeAisaka/yulor` 的全部迭代。

## 1. 分支与 GitHub 规范

| 分支 | 定位 | 线上实例 | 规则 |
| :--- | :--- | :--- | :--- |
| `main` | **Yulor 复刻版**（纯净镜像） | `https://ai.99starhub.com` (`127.0.0.1:4193`) | **严禁直接提交定制代码**，仅做 `upstream/main` 的 `--ff-only` 同步 |
| `starhub` | **Yulor 星枢版**（自研定制） | `https://studio.99starhub.com` (`127.0.0.1:4293`) | 所有定制功能在此分支开发，通过 `starhub/sync-upstream.ps1` 一键合入 `main` |

### 提交与防冲突纪律
- **Commit 规范**：使用 Conventional Commits，例如 `feat(starhub): ...`、`fix(starhub): ...`、`chore(starhub): ...`。
- **密钥红线**：严禁提交任何 `.env`、API Key、Token 或私钥；仓库内只保留 `.env.example`。
- **90% 外挂优先**：Skill / `/` 工作流以 `D:\久承星\G-AI\02-Skill\` 为唯一源头；重度能力优先封装为独立 MCP Server。
- **10% 独立目录**：必须改源码的定制功能集中放在：
  - 前端：`packages/lmc-app/sources/starhub/`
  - 后端：`packages/lmc-server/sources/starhub/`
  - 原生文件仅允许保留 1～3 行挂载钩子，最大程度减少合并上游时的冲突。

## 2. 常用一键操作

### 一键同步上游官方迭代到复刻版 + 星枢版
```powershell
pwsh -File .\starhub\sync-upstream.ps1
```

### 一键同步 Skill 与 `/` 工作流（支持复刻版 / 星枢版 / 双端）
```powershell
# 从 OB 知识库同时推送到复刻版与星枢版
node D:\dev-projects\starhub\scripts\sync-yulor-skills.mjs --target both

# 把复刻版网页里新试好的 Skill/工作流一键增量同步到星枢版
node D:\dev-projects\starhub\scripts\sync-yulor-skills.mjs --sync-from-replica
```
