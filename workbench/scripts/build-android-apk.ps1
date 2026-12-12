$ErrorActionPreference = 'Stop'

$workbenchDir = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent $workbenchDir
$androidDir = Join-Path $workbenchDir 'android'
$downloadsDir = Join-Path $repoRoot 'downloads'
$outApk = Join-Path $downloadsDir 'zhongsheng-workbench.apk'

$jbrCandidates = @(
  $env:JAVA_HOME,
  'C:\Program Files\Android\Android Studio\jbr',
  'C:\Program Files\Eclipse Adoptium\jdk-21*',
  'C:\Program Files\Java\jdk-21*'
) | Where-Object { $_ }

$javaHome = $null
foreach ($c in $jbrCandidates) {
  $resolved = Get-Item $c -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($resolved -and (Test-Path (Join-Path $resolved.FullName 'bin\java.exe'))) {
    $javaHome = $resolved.FullName
    break
  }
}
if (-not $javaHome) {
  throw '未找到 JDK 21（请安装 Android Studio 或设置 JAVA_HOME）。'
}

$sdkCandidates = @(
  $env:ANDROID_HOME,
  $env:ANDROID_SDK_ROOT,
  (Join-Path $env:LOCALAPPDATA 'Android\Sdk')
) | Where-Object { $_ }

$androidSdk = $null
foreach ($c in $sdkCandidates) {
  if (Test-Path $c) {
    $androidSdk = $c
    break
  }
}
if (-not $androidSdk) {
  throw '未找到 Android SDK（请确认 %LOCALAPPDATA%\Android\Sdk 存在或设置 ANDROID_HOME）。'
}

$env:JAVA_HOME = $javaHome
$env:ANDROID_HOME = $androidSdk
$env:ANDROID_SDK_ROOT = $androidSdk
$env:Path = "$javaHome\bin;$androidSdk\platform-tools;$env:Path"

$escapedSdk = $androidSdk.Replace('\', '\\')
Set-Content -Path (Join-Path $androidDir 'local.properties') -Value "sdk.dir=$escapedSdk" -Encoding ASCII

Write-Host "[APK] JAVA_HOME   = $javaHome"
Write-Host "[APK] ANDROID_SDK = $androidSdk"

Push-Location $workbenchDir
try {
  npx cap sync android
  if ($LASTEXITCODE -ne 0) { throw "npx cap sync android 失败 (exit $LASTEXITCODE)" }

  Push-Location $androidDir
  try {
    $initGradle = Join-Path $androidDir 'aliyun-mirrors.init.gradle'
    $gradleArgs = @('--init-script', $initGradle, 'assembleDebug')
    $proxyUrl = $env:HTTPS_PROXY
    if (-not $proxyUrl) { $proxyUrl = $env:HTTP_PROXY }
    if (-not $proxyUrl) {
      $reg = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
      if ($reg -and $reg.ProxyEnable -eq 1 -and $reg.ProxyServer) {
        $proxyUrl = if ($reg.ProxyServer -match '^https?://') { $reg.ProxyServer } else { "http://$($reg.ProxyServer)" }
      }
    }
    if ($proxyUrl -and ($proxyUrl -match '^(?:https?://)?([^:/]+):(\d+)')) {
      $pHost = $Matches[1]
      $pPort = $Matches[2]
      Write-Host "[APK] Gradle Proxy = ${pHost}:${pPort}"
      $gradleArgs += @(
        "-Dhttp.proxyHost=$pHost",
        "-Dhttp.proxyPort=$pPort",
        "-Dhttps.proxyHost=$pHost",
        "-Dhttps.proxyPort=$pPort"
      )
    }

    & .\gradlew.bat @gradleArgs
    if ($LASTEXITCODE -ne 0) { throw "gradlew assembleDebug 失败 (exit $LASTEXITCODE)" }
  } finally {
    Pop-Location
  }
} finally {
  Pop-Location
}

$builtApk = Join-Path $androidDir 'app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $builtApk)) {
  throw "未找到构建产物：$builtApk"
}

if (-not (Test-Path $downloadsDir)) {
  New-Item -ItemType Directory -Path $downloadsDir -Force | Out-Null
}
Copy-Item $builtApk $outApk -Force
$sizeMb = [Math]::Round((Get-Item $outApk).Length / 1MB, 2)
Write-Host "[APK] 构建成功：$outApk ($sizeMb MB)"
