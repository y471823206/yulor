<#
.SYNOPSIS
  一键上传个人网站静态页面到线上 Yulor 数据目录（/srv/data/starhub-site/），无需重新打包镜像。
.EXAMPLE
  pwsh -File .\starhub\sync-personal-site.ps1
  pwsh -File .\starhub\sync-personal-site.ps1 -SourcePath "D:\久承星\F-商业\小红书-小绿书\输出文件\久承星个人网站\久承星个人网站_V5\index.html"
#>
param(
    [string]$SourcePath = 'D:\久承星\F-商业\小红书-小绿书\输出文件\久承星个人网站\久承星个人网站_V5\index.html',
    [string]$VmIp = '',
    [string]$VmUser = 'yuloradmin',
    [string]$SshKey = (Join-Path $HOME '.ssh\yulor_vm')
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path $SourcePath)) {
    throw "未找到个人网站文件或目录：$SourcePath"
}
if (-not $VmIp) {
    try {
        $VmIp = (Get-VMNetworkAdapter -VMName yulor -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty IPAddresses |
            Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } |
            Select-Object -First 1)
    } catch {}
    if (-not $VmIp) { $VmIp = '192.168.72.174' }
}

$sshTarget = "$VmUser@$VmIp"
$remoteTmp = '/tmp/starhub-site-upload'

Write-Host ">>> 上传个人网站到 $sshTarget..." -ForegroundColor Cyan
if ((Get-Item $SourcePath).PSIsContainer) {
    $tmpTar = Join-Path ([System.IO.Path]::GetTempPath()) "starhub-site-$(Get-Date -Format 'yyyyMMddHHmmss').tar.gz"
    try {
        & tar -czf $tmpTar -C $SourcePath .
        & scp -i $SshKey -o BatchMode=yes -o StrictHostKeyChecking=no $tmpTar "${sshTarget}:${remoteTmp}.tar.gz"
        & ssh -i $SshKey -o BatchMode=yes -o StrictHostKeyChecking=no $sshTarget "sudo docker exec yulor-yulor-1 sh -c 'mkdir -p /srv/data/starhub-site && rm -rf /srv/data/starhub-site/*' && sudo docker cp ${remoteTmp}.tar.gz yulor-yulor-1:/tmp/site.tar.gz && sudo docker exec yulor-yulor-1 sh -c 'tar -xzf /tmp/site.tar.gz -C /srv/data/starhub-site && rm -f /tmp/site.tar.gz' && rm -f ${remoteTmp}.tar.gz"
    } finally {
        if (Test-Path $tmpTar) { Remove-Item $tmpTar -Force -ErrorAction SilentlyContinue }
    }
} else {
    & scp -i $SshKey -o BatchMode=yes -o StrictHostKeyChecking=no $SourcePath "${sshTarget}:${remoteTmp}.html"
    & ssh -i $SshKey -o BatchMode=yes -o StrictHostKeyChecking=no $sshTarget "sudo docker exec yulor-yulor-1 mkdir -p /srv/data/starhub-site && sudo docker cp ${remoteTmp}.html yulor-yulor-1:/srv/data/starhub-site/index.html && rm -f ${remoteTmp}.html"
}

Write-Host "[OK] 个人网站已更新至 /srv/data/starhub-site/（无需重启容器，刷新页面即生效）。" -ForegroundColor Green
