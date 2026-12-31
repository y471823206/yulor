<#
.SYNOPSIS
  一键同步上游 MoeAisaka/yulor -> origin/main (复刻版) -> origin/starhub (星枢版)。
.DESCRIPTION
  严格保持 main 纯净（--ff-only），并将上游更新合入 starhub 分支。
  若存在未提交改动会提前中止，确保工作区安全。
#>
param(
    [switch]$NoPush
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot

try {
    $dirty = git status --porcelain
    if ($dirty) {
        throw "工作区有未提交改动，请先 commit 或 stash 后再同步：`n$dirty"
    }

    $currentBranch = (git rev-parse --abbrev-ref HEAD).Trim()
    Write-Host ">>> 1/4 拉取 upstream 与 origin..." -ForegroundColor Cyan
    git fetch upstream --tags
    git fetch origin

    Write-Host ">>> 2/4 快进同步 main 分支（与上游完全一致）..." -ForegroundColor Cyan
    git checkout main
    git merge --ff-only upstream/main
    if (-not $NoPush) {
        git push origin main
    }

    Write-Host ">>> 3/4 将最新 main 合并到 starhub 分支..." -ForegroundColor Cyan
    git checkout starhub
    git merge --no-edit main
    if (-not $NoPush) {
        git push origin starhub
    }

    Write-Host ">>> 4/4 同步完成！当前分支：$(git rev-parse --abbrev-ref HEAD)" -ForegroundColor Green
    git log --oneline -n 5
} finally {
    Pop-Location
}
