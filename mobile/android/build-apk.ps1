<#
  Build the MCC Command Center Android APK without Gradle.

  Usage:
    powershell -ExecutionPolicy Bypass -File .\build-apk.ps1
    powershell -ExecutionPolicy Bypass -File .\build-apk.ps1 -Url "http://YOUR_SERVER/" -Token "xxxx"

  Prerequisites: JDK 17 + Android SDK in .\toolchain (see deploy/README.md or
  the dsh-android README for the one-time setup commands).
#>
param(
  [string]$Url = '',
  [string]$Token = ''
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($env:MCC_ANDROID_TC) { $tc = $env:MCC_ANDROID_TC }
elseif (Test-Path (Join-Path $root 'toolchain\android-sdk')) { $tc = Join-Path $root 'toolchain' }
else { $tc = Join-Path $root 'toolchain' }
$sdk  = Join-Path $tc 'android-sdk'
$java = Join-Path $root 'src'
$res  = Join-Path $root 'res'
$mf   = Join-Path $root 'AndroidManifest.xml'
$out  = Join-Path $root 'out'

if (-not (Test-Path $sdk)) { throw 'Android SDK not found; complete the toolchain setup first' }
$jdk = (Get-ChildItem $tc -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'jdk-17*' } | Select-Object -First 1)
if (-not $jdk) { throw 'JDK 17 not found in toolchain' }
$jdkHome = $jdk.FullName

$env:JAVA_HOME = $jdkHome
$env:ANDROID_HOME = $sdk

$bt = Join-Path $sdk 'build-tools\35.0.0'
$androidJar = Join-Path $sdk 'platforms\android-35\android.jar'
foreach ($f in @($androidJar, (Join-Path $bt 'aapt2.exe'), (Join-Path $bt 'd8.bat'), (Join-Path $bt 'zipalign.exe'), (Join-Path $bt 'apksigner.bat'))) {
  if (-not (Test-Path $f)) { throw ('missing: ' + $f) }
}

$stage = Join-Path $root 'build'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage 'gen'), (Join-Path $stage 'classes'), (Join-Path $stage 'dex'), $out | Out-Null

function Run-Native([string]$exe, [string[]]$cargs) {
  $eap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & $exe @cargs 2>&1 | ForEach-Object { Write-Host ('    ' + $_.ToString()) }
  $code = $LASTEXITCODE
  $ErrorActionPreference = $eap
  if ($code -ne 0) { throw ($exe + ' failed, exit=' + $code) }
}

$srcMain = Join-Path $java 'com\mcc\commandcenter\MainActivity.java'
$txt = [System.IO.File]::ReadAllText($srcMain, [System.Text.Encoding]::UTF8)
$changed = $false
if ($Url -ne '') {
  $txt = [regex]::Replace($txt, 'DEFAULT_URL = "[^"]*"', 'DEFAULT_URL = "' + $Url + '"')
  $changed = $true
}
if ($Token -ne '') {
  $txt = [regex]::Replace($txt, 'DEFAULT_TOKEN = "[^"]*"', 'DEFAULT_TOKEN = "' + $Token + '"')
  $changed = $true
}
if ($changed) {
  [System.IO.File]::WriteAllText($srcMain, $txt, (New-Object System.Text.UTF8Encoding($false)))
}

Write-Host '[1/6] aapt2 compile'
Run-Native (Join-Path $bt 'aapt2.exe') @('compile', '--dir', $res, '-o', (Join-Path $stage 'res.zip'))

Write-Host '[2/6] aapt2 link'
Run-Native (Join-Path $bt 'aapt2.exe') @(
  'link', '-o', (Join-Path $stage 'base.apk'),
  '-I', $androidJar,
  '--manifest', $mf,
  '-R', (Join-Path $stage 'res.zip'),
  '--java', (Join-Path $stage 'gen'),
  '--min-sdk-version', '24',
  '--target-sdk-version', '35',
  '--auto-add-overlay'
)

Write-Host '[3/6] javac'
$srcs = @()
$srcs += (Get-ChildItem (Join-Path $stage 'gen') -Recurse -Filter *.java | ForEach-Object { $_.FullName })
$srcs += (Get-ChildItem $java -Recurse -Filter *.java | ForEach-Object { $_.FullName })
Run-Native (Join-Path $jdkHome 'bin\javac.exe') (@('-source', '8', '-target', '8', '-encoding', 'UTF-8',
  '-bootclasspath', $androidJar, '-classpath', $androidJar,
  '-d', (Join-Path $stage 'classes')) + $srcs)

Write-Host '[4/6] d8 -> classes.dex'
Run-Native (Join-Path $jdkHome 'bin\jar.exe') @('cf', (Join-Path $stage 'classes.jar'), '-C', (Join-Path $stage 'classes'), '.')
Run-Native (Join-Path $bt 'd8.bat') @('--lib', $androidJar, '--min-api', '24',
  '--output', (Join-Path $stage 'dex'), (Join-Path $stage 'classes.jar'))

Add-Type -AssemblyName System.IO.Compression.FileSystem
$apk = Join-Path $stage 'unsigned.apk'
Copy-Item (Join-Path $stage 'base.apk') $apk -Force
$zip = [System.IO.Compression.ZipFile]::Open($apk, 'Update')
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $stage 'dex\classes.dex'), 'classes.dex') | Out-Null
$zip.Dispose()

Write-Host '[5/6] zipalign'
$aligned = Join-Path $stage 'aligned.apk'
Run-Native (Join-Path $bt 'zipalign.exe') @('-f', '4', $apk, $aligned)

Write-Host '[6/6] sign'
$ks = Join-Path $root 'mcc-release.keystore'
if (-not (Test-Path $ks)) {
  Write-Host '    generating signing key (first run)'
  Run-Native (Join-Path $jdkHome 'bin\keytool.exe') @(
    '-genkeypair', '-keystore', $ks, '-alias', 'mcc',
    '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-storepass', 'mccmobile', '-keypass', 'mccmobile',
    '-dname', 'CN=MCC Command Center, OU=Personal, O=Personal, C=CN'
  )
}
$final = Join-Path $out 'MCC-Command-Center.apk'
Run-Native (Join-Path $bt 'apksigner.bat') @('sign',
  '--ks', $ks, '--ks-pass', 'pass:mccmobile', '--key-pass', 'pass:mccmobile',
  '--v1-signing-enabled', 'true', '--v2-signing-enabled', 'true',
  '--out', $final, $aligned)
Run-Native (Join-Path $bt 'apksigner.bat') @('verify', '--print-certs', $final)

Write-Host ''
Write-Host ('APK: ' + $final + '  (' + [Math]::Round((Get-Item $final).Length/1KB,1) + ' KB)')
