param(
  [string]$SourceImage = "E:\多agent\workbench\public\logo-shanxin.jpg",
  [string]$OutDir = "E:\多agent\workbench\desktop\assets"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

if (-not (Test-Path $OutDir)) {
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

function New-RoundedBitmap {
  param(
    [System.Drawing.Image]$Src,
    [int]$Size,
    [double]$RadiusRatio = 0.20
  )
  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $r = [int][Math]::Round($Size * $RadiusRatio)
  $d = $r * 2
  $path.AddArc(0, 0, $d, $d, 180, 90)
  $path.AddArc($Size - $d, 0, $d, $d, 270, 90)
  $path.AddArc($Size - $d, $Size - $d, $d, $d, 0, 90)
  $path.AddArc(0, $Size - $d, $d, $d, 90, 90)
  $path.CloseFigure()

  $g.SetClip($path)
  $g.DrawImage($Src, 0, 0, $Size, $Size)
  $g.Dispose()
  $path.Dispose()
  return $bmp
}

function Get-PngBytes {
  param([System.Drawing.Bitmap]$Bmp)
  $ms = New-Object System.IO.MemoryStream
  $Bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $ms.ToArray()
  $ms.Dispose()
  return ,$bytes
}

$src = [System.Drawing.Image]::FromFile($SourceImage)

# 1. icon.png (256x256)
$bmp256 = New-RoundedBitmap -Src $src -Size 256 -RadiusRatio 0.20
$bmp256.Save((Join-Path $OutDir "icon.png"), [System.Drawing.Imaging.ImageFormat]::Png)

# 2. tray.png (32x32)
$bmpTray = New-RoundedBitmap -Src $src -Size 32 -RadiusRatio 0.22
$bmpTray.Save((Join-Path $OutDir "tray.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$bmpTray.Dispose()

# 3. icon.ico (multi-size PNG-in-ICO: 16, 32, 48, 64, 128, 256)
$sizes = @(16, 32, 48, 64, 128, 256)
$frames = @()
foreach ($s in $sizes) {
  $b = if ($s -eq 256) { $bmp256 } else { New-RoundedBitmap -Src $src -Size $s -RadiusRatio 0.20 }
  $bytes = Get-PngBytes -Bmp $b
  $frames += [pscustomobject]@{ Size = $s; Bytes = $bytes }
  if ($s -ne 256) { $b.Dispose() }
}
$bmp256.Dispose()
$src.Dispose()

$icoPath = Join-Path $OutDir "icon.ico"
$fs = [System.IO.File]::Open($icoPath, [System.IO.FileMode]::Create)
$bw = New-Object System.IO.BinaryWriter($fs)

# ICONDIR header
$bw.Write([uint16]0) # reserved
$bw.Write([uint16]1) # type: icon
$bw.Write([uint16]$frames.Count)

$offset = 6 + ($frames.Count * 16)
foreach ($f in $frames) {
  $dim = if ($f.Size -ge 256) { [byte]0 } else { [byte]$f.Size }
  $bw.Write($dim) # width
  $bw.Write($dim) # height
  $bw.Write([byte]0) # color count
  $bw.Write([byte]0) # reserved
  $bw.Write([uint16]1) # planes
  $bw.Write([uint16]32) # bit count
  $bw.Write([uint32]$f.Bytes.Length)
  $bw.Write([uint32]$offset)
  $offset += $f.Bytes.Length
}
foreach ($f in $frames) {
  $bw.Write([byte[]]$f.Bytes)
}

$bw.Flush()
$bw.Dispose()
$fs.Dispose()

Write-Output "Generated icons in $OutDir"
Get-ChildItem $OutDir | Select-Object Name, Length
