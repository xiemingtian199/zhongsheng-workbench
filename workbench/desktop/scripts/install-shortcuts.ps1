param(
  [string]$ExePath = "E:\多agent\workbench\desktop\release\众生之门-win32-x64\众生之门.exe",
  [string]$IconPath = "E:\多agent\workbench\desktop\assets\icon.ico"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $ExePath)) {
  throw "Executable not found: $ExePath"
}

$workDir = Split-Path -Parent $ExePath
$wsh = New-Object -ComObject WScript.Shell

$targets = @(
  (Join-Path ([Environment]::GetFolderPath("Desktop")) "众生之门.lnk"),
  (Join-Path ([Environment]::GetFolderPath("Programs")) "众生之门.lnk")
)

foreach ($lnkPath in $targets) {
  $sc = $wsh.CreateShortcut($lnkPath)
  $sc.TargetPath = $ExePath
  $sc.WorkingDirectory = $workDir
  $sc.Description = "众生之门 · 多 Agent 协作工作台"
  if (Test-Path $IconPath) {
    $sc.IconLocation = "$IconPath,0"
  } else {
    $sc.IconLocation = "$ExePath,0"
  }
  $sc.Save()
  Write-Output "CREATED_SHORTCUT: $lnkPath"
}
