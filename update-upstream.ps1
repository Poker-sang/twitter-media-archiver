[CmdletBinding()]
param(
    # Without -Apply, only prepare a candidate; never change the active vendor.
    [switch]$Apply
)

$ErrorActionPreference = 'Stop'
$nodeCommand = (Get-Command node.exe -ErrorAction Stop).Source
$projectRoot = [IO.Path]::GetFullPath($PSScriptRoot)
$vendorPath = Join-Path $projectRoot 'vendor'
$workRoot = Join-Path $projectRoot 'work\upstream-updates'
$utf8 = [Text.UTF8Encoding]::new($false)

function Assert-NoCapture {
    # Include relative tsx invocation as well as absolute paths from run.ps1.
    # Be conservative if another collector has the same CLI entry point.
    $active = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop |
        Where-Object { $_.CommandLine -match 'cli\.(?:ts|js)["'']?\s+run(?:\s|$)' -or
                       $_.CommandLine -match 'npm-cli\.js.*\sstart\s+--\s+run(?:\s|$)' })
    if ($active.Count) {
        throw "检测到正在运行的采集进程（PID: $($active.ProcessId -join ', ')）。不会关闭进程或替换文件；请在采集结束后再使用 -Apply。"
    }
}

function Get-File([string]$Url, [string]$Destination) {
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            Invoke-WebRequest -Uri $Url -OutFile $Destination -TimeoutSec 60 -UseBasicParsing
            return
        }
        catch {
            if ($attempt -eq 3) { throw }
            Write-Host "下载暂时失败，正在重试 ($attempt/3)…" -ForegroundColor Yellow
            Start-Sleep -Seconds (2 * $attempt)
        }
    }
}

function Assert-JavaScript([string]$File) {
    & $nodeCommand --check $File
    if ($LASTEXITCODE -ne 0) { throw "JavaScript 语法校验失败：$File" }
}

if ($Apply) { Assert-NoCapture }
$stage = Join-Path $workRoot ([DateTime]::Now.ToString('yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$null = New-Item -ItemType Directory -Path (Join-Path $stage 'deps') -Force
$scriptPath = Join-Path $stage 'twitter-web-exporter.user.js'

Write-Host '◆ 获取 Twitter Web Exporter 发布产物' -ForegroundColor Cyan
Get-File 'https://update.greasyfork.org/scripts/492218/Twitter%20Web%20Exporter.user.js' $scriptPath
$source = [IO.File]::ReadAllText($scriptPath)
$match = [regex]::Match($source, '(?m)^//\s*@version\s+([0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9.-]+)?)\s*$')
if (!$source.Contains('// ==UserScript==') -or !$match.Success) { throw '下载内容不是预期的用户脚本，保留当前版本。' }
$version = $match.Groups[1].Value
$current = [IO.File]::ReadAllText((Join-Path $vendorPath 'twitter-web-exporter.user.js'))
$currentVersion = [regex]::Match($current, '(?m)^//\s*@version\s+(\S+)').Groups[1].Value
Write-Host "当前 $currentVersion → 下载 $version" -ForegroundColor Cyan
Assert-JavaScript $scriptPath

$requires = [regex]::Matches($source, '(?m)^//\s*@require\s+(\S+)')
if (!$requires.Count) { throw '上游依赖声明已变化，停止自动更新，请检查兼容性。' }
$manifest = @()
for ($i = 0; $i -lt $requires.Count; $i++) {
    $url = $requires[$i].Groups[1].Value
    $uri = [uri]$url
    if ($uri.Scheme -ne 'https' -or $uri.Host -ne 'cdn.jsdelivr.net') {
        throw "上游新增了非预期依赖来源：$($uri.Host)，请先检查兼容性。"
    }
    Write-Progress -Activity '下载并校验依赖' -Status "$($i + 1)/$($requires.Count)" -PercentComplete (($i + 1) * 100 / $requires.Count)
    $relativeFile = "deps/$i.js"
    $dependencyPath = Join-Path $stage $relativeFile
    Get-File $url $dependencyPath
    Assert-JavaScript $dependencyPath
    $manifest += [ordered]@{ url = $url; file = $relativeFile; sha256 = (Get-FileHash -LiteralPath $dependencyPath -Algorithm SHA256).Hash.ToLowerInvariant() }
}
Write-Progress -Activity '下载并校验依赖' -Completed
[IO.File]::WriteAllText((Join-Path $stage 'dependencies.json'), (ConvertTo-Json -InputObject @($manifest) -Depth 4), $utf8)
Get-File "https://raw.githubusercontent.com/prinsss/twitter-web-exporter/v$version/LICENSE" (Join-Path $stage 'LICENSE.twitter-web-exporter')
$metadata = [ordered]@{
    version = $version
    fetchedAt = [DateTime]::UtcNow.ToString('o')
    source = 'https://update.greasyfork.org/scripts/492218/Twitter%20Web%20Exporter.user.js'
    sha256 = (Get-FileHash -LiteralPath $scriptPath -Algorithm SHA256).Hash.ToLowerInvariant()
}
[IO.File]::WriteAllText((Join-Path $stage 'upstream.json'), (ConvertTo-Json $metadata), $utf8)

if (!$Apply) {
    Write-Host '✓ 候选产物已下载并通过语法校验，当前版本未修改。' -ForegroundColor Green
    Write-Host "候选目录：$stage"
    Write-Host '采集结束后运行 .\update-upstream.ps1 -Apply，重新获取并安装发布产物。'
    exit 0
}

# Re-check after the downloads, before modifying active files. Never terminate a process.
Assert-NoCapture
$backupRoot = Join-Path $projectRoot 'vendor-backups'
$null = New-Item -ItemType Directory -Path $backupRoot -Force
$backup = Join-Path $backupRoot ([IO.Path]::GetFileName($stage))
# All rename targets are explicit descendants of this project; no recursive deletion.
foreach ($target in @($stage, $vendorPath, $backup)) {
    if (![IO.Path]::GetFullPath($target).StartsWith($projectRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw '更新路径不在项目目录内，停止操作。'
    }
}
Move-Item -LiteralPath $vendorPath -Destination $backup
try {
    Move-Item -LiteralPath $stage -Destination $vendorPath
    Write-Host '◆ 验证与当前采集器的兼容性（模拟页面，不访问你的账号）' -ForegroundColor Cyan
    Push-Location -LiteralPath $projectRoot
    try {
        & $nodeCommand (Join-Path $projectRoot 'node_modules\tsx\dist\cli.mjs') --test 'test/*.test.ts'
        if ($LASTEXITCODE -ne 0) { throw '兼容性测试失败' }
    }
    finally { Pop-Location }
}
catch {
    if (Test-Path -LiteralPath $vendorPath) { Move-Item -LiteralPath $vendorPath -Destination $stage }
    Move-Item -LiteralPath $backup -Destination $vendorPath
    throw "更新未完成，已恢复旧版。原因：$_"
}
Write-Host "✓ 已更新到 $version；旧版保留在 $backup" -ForegroundColor Green
