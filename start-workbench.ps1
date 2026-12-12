# 一键启动本地 Grok Bot 风格多 Agent 工作台
$ErrorActionPreference = "Stop"
$workbenchDir = Join-Path $PSScriptRoot "workbench"
Set-Location $workbenchDir

if (-not (Test-Path (Join-Path $workbenchDir "dist\index.html"))) {
    Write-Host "首次构建前端页面..." -ForegroundColor Cyan
    npm run build
}

Write-Host "🚀 正在启动 Multi-Agent Workbench -> http://127.0.0.1:3847" -ForegroundColor Green
Start-Process "http://127.0.0.1:3847"
node server/index.mjs
