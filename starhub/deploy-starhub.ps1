<#
.SYNOPSIS
  Yulor 星枢版（starhub 分支）一键安全发布与自动回滚脚本。
.DESCRIPTION
  从本机 Windows 的 starhub 源码仓库打包代码，通过 SSH 推送到 Yulor VM，
  自动完成：前置校验 -> MySQL + /srv/data 备份 -> 构建新镜像 / CLI ->
  切换容器 -> 健康检查 -> 失败自动回滚到上一版本。

.EXAMPLE
  # 1. 预演检查（不改动任何线上状态）
  pwsh -File .\starhub\deploy-starhub.ps1 -DryRun

  # 2. 完整发布前端皮肤 + 后端（约 3~5 分钟）
  pwsh -File .\starhub\deploy-starhub.ps1 -Target center

  # 3. 仅改了后端代码的快速发布（约 15~30 秒，跳过前端重新打包）
  pwsh -File .\starhub\deploy-starhub.ps1 -Target server-fast

  # 4. 仅更新 CLI（同步到 VM 与本机 Windows）
  pwsh -File .\starhub\deploy-starhub.ps1 -Target cli

  # 5. 全量发布（前端 + 后端 + CLI）
  pwsh -File .\starhub\deploy-starhub.ps1 -Target all

  # 6. 上线后若发现页面/功能异常，一键手动回滚到上一版镜像
  pwsh -File .\starhub\deploy-starhub.ps1 -Rollback
#>
[CmdletBinding()]
param(
    [ValidateSet('center', 'server-fast', 'cli', 'all')]
    [string]$Target = 'center',

    [string]$VmIp = '',
    [string]$VmUser = 'yuloradmin',
    [string]$SshKey = (Join-Path $HOME '.ssh\yulor_vm'),
    [string]$ComposeDir = '/opt/yulor-center',
    [string]$BackupRoot = '/opt/yulor-backups',
    [int]$HealthPort = 4193,
    [int]$HealthTimeoutSec = 90,
    [int]$KeepBackups = 5,

    [switch]$AllowDirty,
    [switch]$AllowAnyBranch,
    [switch]$SkipBackup,
    [switch]$SkipWinCli,
    [switch]$Rollback,
    [string]$RollbackTo = '',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot

function Write-Step([string]$Msg) {
    Write-Host "`n>>> $Msg" -ForegroundColor Cyan
}

function Write-Ok([string]$Msg) {
    Write-Host "    [OK] $Msg" -ForegroundColor Green
}

function Write-Warn([string]$Msg) {
    Write-Host "    [WARN] $Msg" -ForegroundColor Yellow
}

function Resolve-VmIp {
    param([string]$ExplicitIp)
    if ($ExplicitIp) { return $ExplicitIp }
    try {
        $detected = (Get-VMNetworkAdapter -VMName yulor -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty IPAddresses |
            Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } |
            Select-Object -First 1)
        if ($detected) { return $detected.Trim() }
    } catch {}
    return '192.168.72.174'
}

function Invoke-VmBash {
    param(
        [string]$HostTarget,
        [string]$KeyPath,
        [string]$Script
    )
    $lfScript = $Script -replace "`r`n", "`n"
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'ssh'
    $psi.Arguments = "-i `"$KeyPath`" -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=10 $HostTarget `"bash -s`""
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    $proc = [System.Diagnostics.Process]::Start($psi)
    $proc.StandardInput.Write($lfScript)
    $proc.StandardInput.Close()
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit()

    if ($stdout) { Write-Host $stdout.TrimEnd() }
    if ($proc.ExitCode -ne 0) {
        if ($stderr) { Write-Host $stderr.TrimEnd() -ForegroundColor Red }
        throw "远端 SSH 命令执行失败（exit=$($proc.ExitCode)）"
    }
    return $stdout
}

function Invoke-VmQuery {
    param(
        [string]$HostTarget,
        [string]$KeyPath,
        [string]$Cmd
    )
    $out = & ssh -i $KeyPath -o BatchMode=yes -o StrictHostKeyChecking=no -o ConnectTimeout=10 $HostTarget $Cmd 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "SSH 查询失败：$($out -join "`n")"
    }
    return ($out -join "`n").Trim()
}

Push-Location $repoRoot
try {
    # ------------------------------------------------------------
    # 0. 基础环境与 SSH 预检
    # ------------------------------------------------------------
    Write-Step "预检本机仓库与 VM 连通性"

    if (-not (Test-Path $SshKey)) {
        throw "未找到 SSH 私钥：$SshKey"
    }
    $resolvedIp = Resolve-VmIp -ExplicitIp $VmIp
    $sshTarget = "$VmUser@$resolvedIp"
    Write-Ok "目标 VM：$sshTarget"

    $ping = Invoke-VmQuery -HostTarget $sshTarget -KeyPath $SshKey -Cmd 'echo SSH_READY'
    if ($ping -notmatch 'SSH_READY') {
        throw "无法连接 VM：$sshTarget"
    }

    $currentImage = Invoke-VmQuery -HostTarget $sshTarget -KeyPath $SshKey -Cmd "sudo docker inspect yulor-yulor-1 --format '{{.Config.Image}}'"
    Write-Ok "线上当前运行镜像：$currentImage"

    # ------------------------------------------------------------
    # 手动回滚模式（-Rollback / -RollbackTo）
    # ------------------------------------------------------------
    if ($Rollback -or $RollbackTo) {
        Write-Step "执行手动回滚"
        $targetRollbackImage = $RollbackTo
        if (-not $targetRollbackImage) {
            $targetRollbackImage = Invoke-VmQuery -HostTarget $sshTarget -KeyPath $SshKey -Cmd "sudo sh -c 'ls -1dt $BackupRoot/*/prev-image.txt 2>/dev/null | head -n 1 | xargs -r cat'"
        }
        if (-not $targetRollbackImage) {
            throw "未找到上一版镜像记录，请使用 -RollbackTo <image:tag> 显式指定。"
        }
        Write-Ok "目标回滚镜像：$targetRollbackImage"
        if ($DryRun) {
            Write-Warn "[DryRun] 将把 $ComposeDir/.env 的 YULOR_IMAGE 切回 $targetRollbackImage 并重启 yulor 容器。"
            return
        }

        $rollbackScript = @"
set -euo pipefail
ENV_FILE="$ComposeDir/.env"
IMG="$targetRollbackImage"
sudo docker image inspect "`$IMG" >/dev/null
sudo cp "`$ENV_FILE" "`$ENV_FILE.bak.`$(date +%Y%m%d-%H%M%S)"
if sudo grep -q '^YULOR_IMAGE=' "`$ENV_FILE"; then
  sudo sed -i "s|^YULOR_IMAGE=.*|YULOR_IMAGE=`$IMG|" "`$ENV_FILE"
else
  echo "YULOR_IMAGE=`$IMG" | sudo tee -a "`$ENV_FILE" >/dev/null
fi
sudo env -u COMPOSE_PROFILES YULOR_DOMAIN=localhost docker compose -f "$ComposeDir/docker-compose.yml" up -d yulor
for i in `$(seq 1 $HealthTimeoutSec); do
  if curl -fsS "http://127.0.0.1:$HealthPort/health" >/dev/null 2>&1; then
    echo "ROLLBACK_HEALTH_OK: `$(curl -sS http://127.0.0.1:$HealthPort/health)"
    exit 0
  fi
  sleep 1
done
echo "ROLLBACK_HEALTH_FAILED" >&2
exit 1
"@
        Invoke-VmBash -HostTarget $sshTarget -KeyPath $SshKey -Script $rollbackScript | Out-Null
        Write-Ok "回滚完成，线上已恢复至：$targetRollbackImage"
        return
    }

    # ------------------------------------------------------------
    # 1. Git 分支与工作区校验
    # ------------------------------------------------------------
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    if (-not $AllowAnyBranch -and $branch -ne 'starhub') {
        throw "当前分支为 '$branch'，不是 'starhub'。如需强行发布请传 -AllowAnyBranch。"
    }
    $dirty = git status --porcelain
    if ($dirty -and -not $AllowDirty) {
        throw "工作区有未提交改动，请先 git commit 后再上线（或传 -AllowDirty 临时跳过）。"
    }
    $shortSha = (git rev-parse --short=8 HEAD).Trim()
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $newTag = "yulor-starhub:$stamp-$shortSha"
    $deployCenter = ($Target -in @('center', 'server-fast', 'all'))
    $deployCli = ($Target -in @('cli', 'all'))

    Write-Ok "分支：$branch | 提交：$shortSha | 发布目标：$Target"
    if ($deployCenter) {
        Write-Ok "新镜像标签：$newTag"
    }

    if ($DryRun) {
        Write-Step "[DryRun] 预演摘要（未执行任何修改）"
        Write-Host "  1. 备份：$(if ($SkipBackup -or -not $deployCenter) { '跳过' } else { "$BackupRoot/$stamp-$shortSha (MySQL + /srv/data + prev-image.txt)" })"
        Write-Host "  2. Center 发布：$(if ($deployCenter) { "$Target -> $newTag -> $ComposeDir (健康检查超时 ${HealthTimeoutSec}s，失败自动回滚到 $currentImage)" } else { '跳过' })"
        Write-Host "  3. CLI 发布：$(if ($deployCli) { '构建 lmc-cli 并同步到 VM /home/yulor/.yulor/cli/current' + $(if (-not $SkipWinCli) { ' 与本机 Windows' } else { '' }) } else { '跳过' })"
        return
    }

    # ------------------------------------------------------------
    # 2. 打包本机源码快照并上传到 VM
    # ------------------------------------------------------------
    Write-Step "打包本机源码快照并传输到 VM"
    $tmpTar = Join-Path ([System.IO.Path]::GetTempPath()) "yulor-starhub-$stamp-$shortSha.tar.gz"
    $remoteTar = "/tmp/yulor-starhub-$stamp-$shortSha.tar.gz"
    $remoteBuildDir = "/opt/yulor-starhub-build"

    try {
        if (-not $dirty) {
            & git archive --format=tar.gz -o $tmpTar HEAD
            if ($LASTEXITCODE -ne 0) { throw "git archive 打包失败" }
        } else {
            Write-Warn "使用 -AllowDirty 模式，打包当前工作区文件（已排除 node_modules / .git / dist）"
            & tar --exclude='.git' --exclude='node_modules' --exclude='packages/*/node_modules' --exclude='packages/*/dist' --exclude='packages/lmc-app/.cache' -czf $tmpTar .
            if ($LASTEXITCODE -ne 0) { throw "tar 打包失败" }
        }

        $sizeMb = [Math]::Round((Get-Item $tmpTar).Length / 1MB, 2)
        Write-Ok "源码包大小：${sizeMb} MB，正在上传..."

        & scp -i $SshKey -o BatchMode=yes -o StrictHostKeyChecking=no $tmpTar "${sshTarget}:${remoteTar}"
        if ($LASTEXITCODE -ne 0) { throw "scp 上传源码包失败" }

        if ($remoteBuildDir -notmatch '^/opt/yulor-[a-zA-Z0-9_-]+$') {
            throw "非法的远端构建目录：$remoteBuildDir"
        }
        $unpackScript = @"
set -euo pipefail
sudo rm -rf "$remoteBuildDir"
sudo mkdir -p "$remoteBuildDir"
sudo chown -R ${VmUser}:${VmUser} "$remoteBuildDir"
tar -xzf "$remoteTar" -C "$remoteBuildDir"
rm -f "$remoteTar"
echo "UNPACK_OK"
"@
        Invoke-VmBash -HostTarget $sshTarget -KeyPath $SshKey -Script $unpackScript | Out-Null
        Write-Ok "源码已解压至 VM：$remoteBuildDir"
    } finally {
        if (Test-Path $tmpTar) { Remove-Item $tmpTar -Force -ErrorAction SilentlyContinue }
    }

    # ------------------------------------------------------------
    # 3. 发布 Center（Web + Server）
    # ------------------------------------------------------------
    if ($deployCenter) {
        if (-not $SkipBackup) {
            Write-Step "自动备份线上数据（MySQL + /srv/data）"
            $backupDir = "$BackupRoot/$stamp-$shortSha"
            $backupScript = @"
set -euo pipefail
sudo mkdir -p "$backupDir"
echo "$currentImage" | sudo tee "$backupDir/prev-image.txt" >/dev/null
MYSQL_DB=`$(sudo grep -E '^MYSQL_DATABASE=' "$ComposeDir/.env" | head -n1 | cut -d= -f2- || echo lmc)
MYSQL_ROOT_PW=`$(sudo grep -E '^MYSQL_ROOT_PASSWORD=' "$ComposeDir/.env" | head -n1 | cut -d= -f2-)
sudo docker exec -e MYSQL_PWD="`$MYSQL_ROOT_PW" yulor-mysql-1 mysqldump -u root --single-transaction --routines --triggers "`${MYSQL_DB:-lmc}" | sudo tee "$backupDir/lmc.sql" >/dev/null
set +e
sudo docker exec yulor-yulor-1 tar --warning=no-file-changed -czf - -C /srv/data . | sudo tee "$backupDir/yulor-data.tar.gz" >/dev/null
TAR_RC=`${PIPESTATUS[0]}
set -e
if [ "`$TAR_RC" -gt 1 ]; then
  echo "tar backup failed with exit `$TAR_RC" >&2
  exit "`$TAR_RC"
fi
sudo ls -lh "$backupDir"
# 清理旧备份，仅保留最近 $KeepBackups 份
OLD_DIRS=`$(sudo ls -1dt "$BackupRoot"/*/ 2>/dev/null | tail -n +$($KeepBackups + 1) || true)
if [ -n "`$OLD_DIRS" ]; then
  echo "`$OLD_DIRS" | xargs -r sudo rm -rf
fi
echo "BACKUP_OK: $backupDir"
"@
            Invoke-VmBash -HostTarget $sshTarget -KeyPath $SshKey -Script $backupScript | Out-Null
            Write-Ok "备份完成：$backupDir"
        } else {
            Write-Warn "已按 -SkipBackup 跳过线上数据备份。"
        }

        Write-Step "构建新镜像（模式：$Target）-> $newTag"
        if ($Target -eq 'server-fast') {
            $buildScript = @"
set -euo pipefail
cd "$remoteBuildDir"
cat > Dockerfile.starhub-fast <<'EOF'
FROM $currentImage
USER root
COPY packages/lmc-wire /repo/packages/lmc-wire
COPY packages/lmc-server /repo/packages/lmc-server
RUN pnpm --filter lmc-wire --fail-if-no-match build \
    && gosu node sh -c 'test -r /repo/packages/lmc-server/package.json && test -r /srv/web/index.html'
WORKDIR /repo/packages/lmc-server
EOF
sudo docker build -f Dockerfile.starhub-fast -t "$newTag" -t "yulor-starhub:latest" .
echo "BUILD_OK: $newTag"
"@
        } else {
            $buildScript = @"
set -euo pipefail
cd "$remoteBuildDir"
ARCH=`$(uname -m)
case "`$ARCH" in
  x86_64) BUILD_PLAT="linux/amd64" ;;
  aarch64|arm64) BUILD_PLAT="linux/arm64" ;;
  *) BUILD_PLAT="linux/amd64" ;;
esac
sed -E 's|^FROM --platform=[^ ]+ |FROM |; s|^(FROM node:.*)$|\1\nENV COREPACK_NPM_REGISTRY=https://registry.npmmirror.com\nENV npm_config_registry=https://registry.npmmirror.com\nENV ELECTRON_SKIP_BINARY_DOWNLOAD=1\nENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1|' Dockerfile > Dockerfile.starhub-build
sudo docker build --network=host -f Dockerfile.starhub-build -t "$newTag" -t "yulor-starhub:latest" .
echo "BUILD_OK: $newTag"
"@
        }
        Invoke-VmBash -HostTarget $sshTarget -KeyPath $SshKey -Script $buildScript | Out-Null
        Write-Ok "镜像构建完成：$newTag"

        Write-Step "滚动切换容器并执行健康检查（失败将自动回滚）"
        $rolloutScript = @"
set -euo pipefail
ENV_FILE="$ComposeDir/.env"
PREV_IMG="$currentImage"
NEW_IMG="$newTag"

sudo cp "`$ENV_FILE" "`$ENV_FILE.bak.$stamp"

set_image() {
  local img="`$1"
  if sudo grep -q '^YULOR_IMAGE=' "`$ENV_FILE"; then
    sudo sed -i "s|^YULOR_IMAGE=.*|YULOR_IMAGE=`$img|" "`$ENV_FILE"
  else
    echo "YULOR_IMAGE=`$img" | sudo tee -a "`$ENV_FILE" >/dev/null
  fi
}

set_image "`$NEW_IMG"
sudo env -u COMPOSE_PROFILES YULOR_DOMAIN=localhost docker compose -f "$ComposeDir/docker-compose.yml" up -d yulor

HEALTH_OK=0
for i in `$(seq 1 $HealthTimeoutSec); do
  if curl -fsS "http://127.0.0.1:$HealthPort/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [ "`$HEALTH_OK" -eq 1 ]; then
  echo "ROLLOUT_HEALTH_OK: `$(curl -sS http://127.0.0.1:$HealthPort/health)"
  exit 0
fi

echo "=== 健康检查超时，打印最近 60 行容器日志 ===" >&2
sudo docker logs --tail 60 yulor-yulor-1 >&2 || true
echo "=== 正在自动回滚到上一版镜像：`$PREV_IMG ===" >&2
set_image "`$PREV_IMG"
sudo env -u COMPOSE_PROFILES YULOR_DOMAIN=localhost docker compose -f "$ComposeDir/docker-compose.yml" up -d yulor

for i in `$(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$HealthPort/health" >/dev/null 2>&1; then
    echo "AUTO_ROLLBACK_OK: 已安全回滚到 `$PREV_IMG" >&2
    exit 1
  fi
  sleep 1
done

echo "AUTO_ROLLBACK_FAILED: 请立即人工检查 $ComposeDir" >&2
exit 2
"@
        Invoke-VmBash -HostTarget $sshTarget -KeyPath $SshKey -Script $rolloutScript | Out-Null
        Write-Ok "线上容器切换成功且健康检查通过！"

        Write-Step "触发发版后自动实测巡检（探针 -> 异常自动上报止水）"
        $patrolScript = @'
set -euo pipefail
if [ -x /opt/yulor-patrol/ula-patrol-probe.mjs ]; then
  set +e
  sudo -iu yulor node /opt/yulor-patrol/ula-patrol-probe.mjs > /tmp/ula-postdeploy-probe.json
  PROBE_RC=$?
  set -e
  cat /tmp/ula-postdeploy-probe.json
  if [ "$PROBE_RC" -ne 0 ] && [ -x /opt/yulor-patrol/escalate-to-zhishui.mjs ]; then
    sudo -iu yulor node /opt/yulor-patrol/escalate-to-zhishui.mjs --report-file /tmp/ula-postdeploy-probe.json || true
  fi
  rm -f /tmp/ula-postdeploy-probe.json
else
  echo "PATROL_SKIPPED: /opt/yulor-patrol/ula-patrol-probe.mjs not installed"
fi
'@
        try {
            Invoke-VmBash -HostTarget $sshTarget -KeyPath $SshKey -Script $patrolScript | Out-Null
            Write-Ok "发版后自动实测巡检已执行完毕"
        } catch {
            Write-Warn "发版后巡检脚本返回非零（详情见上方日志，已尝试上报止水）"
        }
    }

    # ------------------------------------------------------------
    # 4. 发布 CLI（可选：-Target cli / all）
    # ------------------------------------------------------------
    if ($deployCli) {
        Write-Step "构建并同步 lmc-cli 到 VM（/home/yulor/.yulor/cli/current）"
        $cliScript = @"
set -euo pipefail
export PATH="/opt/node-v22.24.0-linux-x64/bin:`$PATH"
CLI_BUILD="/opt/yulor-starhub-cli-build"
mkdir -p "`$CLI_BUILD/packages"
cp "$remoteBuildDir/package.json" "$remoteBuildDir/pnpm-lock.yaml" "$remoteBuildDir/pnpm-workspace.yaml" "$remoteBuildDir/.npmrc" "`$CLI_BUILD/"
rm -rf "`$CLI_BUILD/packages/lmc-wire" "`$CLI_BUILD/packages/lmc-cli"
cp -a "$remoteBuildDir/packages/lmc-wire" "`$CLI_BUILD/packages/lmc-wire"
cp -a "$remoteBuildDir/packages/lmc-cli" "`$CLI_BUILD/packages/lmc-cli"
cd "`$CLI_BUILD"
PNPM="npx --yes pnpm@10.11.0"
`$PNPM install --frozen-lockfile --ignore-scripts --filter link-my-cli... --filter lmc-wire...
`$PNPM --filter lmc-wire --fail-if-no-match build
`$PNPM --filter link-my-cli build

CLI_TARGET="/home/yulor/.yulor/cli/current"
if sudo test -d "`$CLI_TARGET/dist"; then
  sudo rm -rf "`$CLI_TARGET/dist.bak"
  sudo cp -a "`$CLI_TARGET/dist" "`$CLI_TARGET/dist.bak"
fi
sudo rm -rf "`$CLI_TARGET/dist"
sudo cp -a "`$CLI_BUILD/packages/lmc-cli/dist" "`$CLI_TARGET/dist"
sudo chown -R yulor:yulor "`$CLI_TARGET/dist"
tar -czf /tmp/yulor-cli-dist.tar.gz -C "`$CLI_BUILD/packages/lmc-cli" dist
echo "VM_CLI_SYNC_OK"
"@
        Invoke-VmBash -HostTarget $sshTarget -KeyPath $SshKey -Script $cliScript | Out-Null
        Write-Ok "VM 端 CLI 已更新（旧版备份在 /home/yulor/.yulor/cli/current/dist.bak）"

        $winCliTarget = Join-Path $HOME '.yulor\cli\current'
        if (-not $SkipWinCli -and (Test-Path $winCliTarget)) {
            Write-Step "同步本机 Windows CLI（$winCliTarget）"
            $winDistTar = Join-Path ([System.IO.Path]::GetTempPath()) "yulor-cli-dist-$stamp.tar.gz"
            try {
                & scp -i $SshKey -o BatchMode=yes -o StrictHostKeyChecking=no "${sshTarget}:/tmp/yulor-cli-dist.tar.gz" $winDistTar
                if ($LASTEXITCODE -ne 0) { throw "下载 VM 构建的 CLI dist 失败" }
                $winDist = Join-Path $winCliTarget 'dist'
                $winBak = Join-Path $winCliTarget 'dist.bak'
                if (Test-Path $winBak) { Remove-Item $winBak -Recurse -Force }
                if (Test-Path $winDist) { Copy-Item $winDist $winBak -Recurse -Force }
                Remove-Item $winDist -Recurse -Force -ErrorAction SilentlyContinue
                & tar -xzf $winDistTar -C $winCliTarget
                if ($LASTEXITCODE -ne 0) { throw "解压 Windows CLI dist 失败" }
                Write-Ok "本机 Windows CLI 已更新（旧版备份在 $winBak）"
            } finally {
                if (Test-Path $winDistTar) { Remove-Item $winDistTar -Force -ErrorAction SilentlyContinue }
                Invoke-VmQuery -HostTarget $sshTarget -KeyPath $SshKey -Cmd "rm -f /tmp/yulor-cli-dist.tar.gz" | Out-Null
            }
        }
    }

    Write-Step "发布完成"
    if ($deployCenter) {
        Write-Host "  线上镜像：$newTag" -ForegroundColor Green
        Write-Host "  如需回滚：pwsh -File .\starhub\deploy-starhub.ps1 -Rollback" -ForegroundColor Yellow
    }
} finally {
    Pop-Location
}
