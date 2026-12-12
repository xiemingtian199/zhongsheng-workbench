# 玄离（看门狗）— 众生之门 3847 服务空闲平滑重启守护脚本
$ErrorActionPreference = 'SilentlyContinue'
$workbenchDir = 'E:\多agent\workbench'
$logPath = Join-Path $workbenchDir '.data\last-restart.log'
$statePath = Join-Path $workbenchDir '.data\xuanli-watchdog.json'
$startedAtIso = (Get-Date).ToUniversalTime().ToString('o')
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Log($msg) {
  $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  Add-Content -Path $logPath -Value "[$ts] [玄离·看门狗] $msg" -Encoding UTF8
}

function Write-WatchdogState([bool]$active, [string]$phase, [string]$message, [int]$runningCount = 0) {
  try {
    $payload = [ordered]@{
      active       = $active
      phase        = $phase
      pid          = $PID
      startedAt    = $startedAtIso
      updatedAt    = (Get-Date).ToUniversalTime().ToString('o')
      runningCount = $runningCount
      message      = $message
    }
    $json = $payload | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($statePath, $json, $utf8NoBom)
  } catch {
    # ignore state write failure
  }
}

Write-Log 'safe-restart-3847 armed: waiting for all bots to become idle...'
Write-WatchdogState $true 'waiting_idle' '玄离值守中：等待所有智能体空闲后平滑重启' 0

$idleStreak = 0
$maxPolls = 900

try {
  for ($i = 1; $i -le $maxPolls; $i++) {
    Start-Sleep -Seconds 2
    try {
      $status = Invoke-RestMethod -Uri 'http://127.0.0.1:3847/api/runs/status' -TimeoutSec 4
      $runningCount = 0
      if ($status -and $status.runningBots) {
        $runningCount = @($status.runningBots.PSObject.Properties).Count
      }
      $queuedCount = 0
      if ($status -and $status.botQueue -and $null -ne $status.botQueue.totalQueued) {
        $queuedCount = [int]$status.botQueue.totalQueued
      }
      $handoffQueued = 0
      if ($status -and $status.autoHandoff -and $null -ne $status.autoHandoff.queueLength) {
        $handoffQueued = [int]$status.autoHandoff.queueLength
      }
      $busyTotal = $runningCount + $queuedCount + $handoffQueued
      Write-WatchdogState $true 'waiting_idle' "玄离值守中：当前活跃 $runningCount 个，排队 $($queuedCount + $handoffQueued) 个" $busyTotal
      if ($busyTotal -eq 0) {
        $idleStreak += 1
        if ($idleStreak -ge 2) {
          break
        }
      } else {
        $idleStreak = 0
      }
    } catch {
      Write-WatchdogState $true 'waiting_idle' '玄离值守中：等待服务响应' 0
      Write-Log "poll #$i failed: $($_.Exception.Message)"
    }
  }

  if ($idleStreak -lt 2) {
    Write-Log 'timeout waiting for idle bots; aborting restart safely.'
    exit 0
  }

  Write-WatchdogState $true 'restarting' '玄离正在平滑替换 3847 服务...' 0
  $conn = Get-NetTCPConnection -LocalPort 3847 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($conn -and $conn.OwningProcess) {
    Write-Log "all bots idle; stopping old 3847 server PID=$($conn.OwningProcess)"
    Stop-Process -Id $conn.OwningProcess -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
  }

  $nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $nodeExe) { $nodeExe = 'C:\Program Files\nodejs\node.exe' }

  $proc = Start-Process -FilePath $nodeExe -ArgumentList 'server/index.mjs' -WorkingDirectory $workbenchDir -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 1500

  try {
    $h = Invoke-WebRequest -Uri 'http://127.0.0.1:3847/api/health' -UseBasicParsing -TimeoutSec 5
    $rs = Invoke-RestMethod -Uri 'http://127.0.0.1:3847/api/runs/status' -TimeoutSec 5
    $repApi = Invoke-RestMethod -Uri 'http://127.0.0.1:3847/api/reports' -TimeoutSec 5
    $repCount = if ($repApi -and $null -ne $repApi.total) { $repApi.total } else { 'unknown' }
    $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3847/reports/588-architecture-checkup-20261211.html' -UseBasicParsing -TimeoutSec 5
    $md = if ($rs -and $rs.autoHandoff) { $rs.autoHandoff.maxDepth } else { 'unknown' }
    $tb = if ($rs -and $rs.autoHandoff) { $rs.autoHandoff.terminalPassBonusHops } else { 'unknown' }
    $pr = if ($rs -and $null -ne $rs.persistedRunsCount) { $rs.persistedRunsCount } else { 'unknown' }
    Write-Log "restarted 3847 successfully: PID=$($proc.Id), health=$($h.StatusCode), reportsTotal=$repCount, maxDepth=$md, terminalBonus=$tb, persistedRuns=$pr, report=$($r.StatusCode), len=$($r.RawContentLength)"
  } catch {
    Write-Log "post-restart check warning: $($_.Exception.Message)"
  }
} finally {
  Write-WatchdogState $false 'idle' '玄离已功成身退' 0
}
