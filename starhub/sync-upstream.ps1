<#
.SYNOPSIS
  上游 MoeAisaka/yulor 迭代巡检脚本（只读对比、不自动强行合并到 starhub）。
.DESCRIPTION
  拉取 upstream/main 与 tags，对比 starhub 与上游的新增提交，标出与 starhub 定制文件重叠的风险项，
  供人工或 AI 有选择地 cherry-pick / 移植吸收。
  传入 -UpdateMainMirror 可顺便将本地只读参照分支 main 快进到 upstream/main（不触碰 starhub）。
#>
param(
    [switch]$UpdateMainMirror,
    [switch]$NoPush,
    [int]$MaxCommits = 30
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot

try {
    Write-Host ">>> 1/3 拉取 upstream 与 origin..." -ForegroundColor Cyan
    git fetch upstream --tags
    git fetch origin

    $aheadCount = [int](git rev-list --count starhub..upstream/main).Trim()
    $customCount = [int](git rev-list --count upstream/main..starhub).Trim()
    Write-Host ">>> 2/3 版本对比：upstream/main 领先 starhub $aheadCount 条提交；starhub 独有定制 $customCount 条提交。" -ForegroundColor Cyan

    if ($aheadCount -eq 0) {
        Write-Host "当前 starhub 已包含 upstream/main 全部提交，无需吸收。" -ForegroundColor Green
    } else {
        Write-Host "`n--- 上游新增提交（最多显示 $MaxCommits 条）---" -ForegroundColor Yellow
        git log --oneline -n $MaxCommits starhub..upstream/main

        $customFiles = @(git diff --name-only (git merge-base starhub upstream/main)..starhub)
        $upstreamFiles = @(git diff --name-only (git merge-base starhub upstream/main)..upstream/main)
        $overlap = @($customFiles | Where-Object { $upstreamFiles -contains $_ })

        Write-Host "`n--- 与 starhub 定制文件重叠预警（$($overlap.Count) 个）---" -ForegroundColor Yellow
        if ($overlap.Count -eq 0) {
            Write-Host "无重叠文件，挑选吸收基本零冲突。" -ForegroundColor Green
        } else {
            $overlap | ForEach-Object { Write-Host "  [重叠] $_" -ForegroundColor Red }
        }

        Write-Host "`n>>> 选择性吸收示例：" -ForegroundColor Cyan
        Write-Host "  git cherry-pick <commit-hash>    # 仅吸收单条上游修复/功能"
        Write-Host "  git show <commit-hash> --stat    # 查看某条提交改动范围"
    }

    if ($UpdateMainMirror) {
        $dirty = git status --porcelain
        if ($dirty) {
            throw "工作区有未提交改动，无法切换分支更新 main 参照分支。"
        }
        $prevBranch = (git rev-parse --abbrev-ref HEAD).Trim()
        Write-Host "`n>>> 3/3 快进更新只读参照分支 main..." -ForegroundColor Cyan
        git checkout main
        git merge --ff-only upstream/main
        if (-not $NoPush) {
            git push origin main
        }
        git checkout $prevBranch
        Write-Host "已切回 $prevBranch 分支。" -ForegroundColor Green
    } else {
        Write-Host "`n>>> 3/3 巡检完成（未修改任何本地分支）。" -ForegroundColor Green
    }
} finally {
    Pop-Location
}
