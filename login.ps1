[CmdletBinding()]
param(
    [string]$Config = (Join-Path $PSScriptRoot '..\twitter-media-archiver-runtime\config.yaml')
)

$ErrorActionPreference = 'Stop'
$configPath = (Resolve-Path -LiteralPath $Config -ErrorAction Stop).Path
$nodeCommand = (Get-Command node.exe -ErrorAction Stop).Source
$tsxPath = Join-Path $PSScriptRoot 'node_modules\tsx\dist\cli.mjs'
if (!(Test-Path -LiteralPath $tsxPath)) { throw 'Dependencies missing. Run npm install in the project directory.' }

Push-Location -LiteralPath $PSScriptRoot
try {
    & $nodeCommand $tsxPath (Join-Path $PSScriptRoot 'src\cli.ts') login --config $configPath
    $resultCode = $LASTEXITCODE
}
finally {
    Pop-Location
}
exit $resultCode
