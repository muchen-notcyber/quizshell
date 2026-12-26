param(
    [switch]$OfflineGate,
    [switch]$Hardened,
    [switch]$Tablet,
    [switch]$TabletGate,
    [string]$VersionName = "",
    [int]$VersionCode = 0,
    [string]$AppName = "",
    [string]$PackageName = "",
    [string]$TenantId = "",
    [string]$TenantKeyFile = "",
    [string]$BrandConfig = "",
    [string]$KeystorePath = "",
    [string]$KeystorePass = "",
    [string]$KeyAlias = "",
    [string]$KeyPass = "",
    [switch]$UseDebugKey,
    [switch]$RequireReleaseSign
)
# -TabletGate 快捷开关：平板专属激活版（独立包名 com.quizshell.tablet + 专属激活码门禁 + VMP+AES双重加固）
if ($TabletGate) { $Tablet = $true; $OfflineGate = $true; $Hardened = $true }
# -OfflineGate 自动启用 -Hardened（激活版默认全套防护）
if ($OfflineGate) { $Hardened = $true }
$ErrorActionPreference = "Stop"

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "   Building QuizShell APK on D: Drive... " -ForegroundColor Cyan
try {
    $mContent = [xml](Get-Content (Join-Path $PSScriptRoot "android\app\src\main\AndroidManifest.xml") -Raw)
    Write-Host "   Target App: $($mContent.manifest.package) · v$($mContent.manifest.versionName) (code $($mContent.manifest.versionCode))" -ForegroundColor Green
} catch {}
Write-Host "========================================" -ForegroundColor Cyan

$env:JAVA_HOME = "D:\AndroidEnv\jdk-17.0.2"
$jdkBin = "D:\AndroidEnv\jdk-17.0.2\bin"
$env:PATH = "$jdkBin;$env:PATH"

$javac = Join-Path $jdkBin "javac.exe"
$keytool = Join-Path $jdkBin "keytool.exe"

$sdkDir = "D:\AndroidEnv\sdk"
$buildTools = Join-Path $sdkDir "build-tools\34.0.0"
$platformJar = Join-Path $sdkDir "platforms\android-34\android.jar"
$aapt = Join-Path $buildTools "aapt.exe"
$d8 = Join-Path $buildTools "d8.bat"
$zipalign = Join-Path $buildTools "zipalign.exe"
$apksigner = Join-Path $buildTools "apksigner.bat"

$projectDir = $PSScriptRoot
$srcDir = Join-Path $projectDir "android\app\src\main"
$buildTempRoot = Join-Path $projectDir "build_temp"
New-Item -ItemType Directory -Force -Path $buildTempRoot | Out-Null
$buildTemp = Join-Path $buildTempRoot "apk_build_$PID"

# T7 白牌化品牌配置加载（-BrandConfig 指定自定义 JSON 或默认加载根目录 brand.config.json）
$brandObj = $null
$resolvedBrandFile = if ($BrandConfig -ne "") { $BrandConfig } else { Join-Path $projectDir "brand.config.json" }
if (Test-Path $resolvedBrandFile) {
    try {
        $brandObj = Get-Content $resolvedBrandFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($BrandConfig -ne "") {
            if ($AppName -eq "") {
                $AppName = if ($Tablet -and $brandObj.tabletAppName) { [string]$brandObj.tabletAppName } elseif ($brandObj.appName) { [string]$brandObj.appName } else { "" }
            }
            if ($PackageName -eq "") {
                $PackageName = if ($Tablet -and $brandObj.tabletPackageName) { [string]$brandObj.tabletPackageName } elseif ($brandObj.packageName) { [string]$brandObj.packageName } else { "" }
            }
        }
        if ($TenantId -eq "" -and $brandObj.tenantId) {
            $TenantId = ([string]$brandObj.tenantId).Trim()
        }
    } catch {
        throw "解析品牌配置文件失败 ($resolvedBrandFile): $_"
    }
}

# 排他构建锁：防止同时双击手机版/平板版等多个 .bat 时并发踩踏 assets/www、AssetKeyGen.java 与 build_temp
$buildLockPath = Join-Path $buildTempRoot "apk_build.lock"
$buildLockStream = $null
$lockWaitNotified = $false
while ($null -eq $buildLockStream) {
    try {
        $buildLockStream = [System.IO.File]::Open(
            $buildLockPath,
            [System.IO.FileMode]::OpenOrCreate,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None
        )
    } catch {
        $ex = $_.Exception
        $isIoLock = ($ex -is [System.IO.IOException]) -or ($null -ne $ex.InnerException -and $ex.InnerException -is [System.IO.IOException])
        if (-not $isIoLock) { throw }
        if (-not $lockWaitNotified) {
            Write-Host "    [等待队列] 检测到另一个 APK 打包进程正在运行，自动排队等待其完成后继续..." -ForegroundColor Yellow
            $lockWaitNotified = $true
        }
        Start-Sleep -Milliseconds 1000
    }
}
try {

# 0. 校验全部源码分片与根目录产物的一致性，失败时中止。
Write-Host "[0/6] Checking all modular bundles..." -ForegroundColor Yellow
& node (Join-Path $projectDir "tools\bundle_all.js") --check
if ($LASTEXITCODE -ne 0) { throw "Bundle parity check failed - run npm run build:all" }

# 1. Sync web assets（壳模式：无内置题库，题目全部来自用户导入）
Write-Host "[1/6] Syncing web assets..." -ForegroundColor Yellow
$assetsWww = Join-Path $srcDir "assets\www"
if (-not (Test-Path $assetsWww)) {
    New-Item -ItemType Directory -Force -Path $assetsWww | Out-Null
}
$webAssetsJson = & python (Join-Path $projectDir "tools\web_assets.py")
if ($LASTEXITCODE -ne 0) { throw "Web asset validation failed" }
$webAssets = $webAssetsJson | ConvertFrom-Json
$rootFiles = @($webAssets.native | Where-Object { $_ -notlike "ai/*" })
foreach ($f in $rootFiles) {
    $src = Join-Path $projectDir $f
    if (-not (Test-Path $src)) {
        if ($f -eq "brand.config.json") { continue }
        throw "missing web asset: $f"
    }
    Copy-Item $src $assetsWww -Force
}
if ($BrandConfig -ne "" -and (Test-Path $BrandConfig)) {
    Copy-Item $BrandConfig (Join-Path $assetsWww "brand.config.json") -Force
}

# Branding must not silently override the application version. Explicit command
# line overrides apply consistently to the native manifest, runtime and cache.
$projectVersion = Get-Content (Join-Path $projectDir "version.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$effectiveVersionName = if ($VersionName -ne "") { $VersionName } else { [string]$projectVersion.versionName }
if ($effectiveVersionName -notmatch '^\d+\.\d+\.\d+$') { throw "VersionName must use x.y.z" }
$stagedBrandPath = Join-Path $assetsWww "brand.config.json"
$stagedBrand = Get-Content $stagedBrandPath -Raw -Encoding UTF8 | ConvertFrom-Json
$stagedBrand | Add-Member -NotePropertyName versionName -NotePropertyValue $effectiveVersionName -Force
[System.IO.File]::WriteAllText($stagedBrandPath, ($stagedBrand | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))
if ($Tablet -or $AppName -ne "") {
    # 平板版或自定义应用名：注入环境标识和品牌标题到构建副本 index.html 与 brand.config.json（不动源文件）
    $htmlPath = Join-Path $assetsWww "index.html"
    $htmlText = [System.IO.File]::ReadAllText($htmlPath, [System.Text.Encoding]::UTF8)
    $brandTitle = if ($AppName -ne "") { $AppName } else { "刷题壳平板版" }
    $htmlText = $htmlText.Replace("<title>QuizShell 刷题壳</title>", "<title>$brandTitle</title>")
    $htmlText = $htmlText.Replace("<title>刷题壳</title>", "<title>$brandTitle</title>")
    $htmlText = $htmlText.Replace('<h1 class="splash-app-title">QuizShell 刷题壳</h1>', "<h1 class=`"splash-app-title`">$brandTitle</h1>")
    $htmlText = $htmlText.Replace('<h2 class="notice-app-title">QuizShell 刷题壳</h2>', "<h2 class=`"notice-app-title`">$brandTitle</h2>")
    if ($Tablet) {
        $htmlText = $htmlText.Replace('<body data-theme="light">', '<body data-theme="light" class="is-tablet-edition" data-platform="tablet">')
        if ($htmlText -notmatch 'is-tablet-edition') {
            $htmlText = $htmlText.Replace('<body ', '<body class="is-tablet-edition" data-platform="tablet" ')
        }
    }
    [System.IO.File]::WriteAllText($htmlPath, $htmlText, (New-Object System.Text.UTF8Encoding($false)))

    $assetsBrandPath = Join-Path $assetsWww "brand.config.json"
    if (Test-Path $assetsBrandPath) {
        try {
            $bCfg = [System.IO.File]::ReadAllText($assetsBrandPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
            $bCfg.appName = $brandTitle
            $bCfg.appFullTitle = $brandTitle
            if ($Tablet) { $bCfg.tabletAppName = $brandTitle }
            $bJson = $bCfg | ConvertTo-Json -Depth 6
            [System.IO.File]::WriteAllText($assetsBrandPath, $bJson, (New-Object System.Text.UTF8Encoding($false)))
        } catch {
            Write-Warning "同步 assets/www/brand.config.json 标题失败: $_"
        }
    }
    Write-Host "    HTML & brand.config.json injected: $brandTitle (tablet=$Tablet)" -ForegroundColor DarkGray
}
if ($VersionName -ne "") {
    $appJsPath = Join-Path $assetsWww "app.js"
    $appJsText = [System.IO.File]::ReadAllText($appJsPath, [System.Text.Encoding]::UTF8)
    $appJsText = $appJsText -replace "const APP_VERSION = '[^']*';", "const APP_VERSION = '$VersionName';"
    [System.IO.File]::WriteAllText($appJsPath, $appJsText, (New-Object System.Text.UTF8Encoding($false)))
    $swPath = Join-Path $assetsWww "sw.js"
    if (Test-Path $swPath) {
        $swText = [System.IO.File]::ReadAllText($swPath, [System.Text.Encoding]::UTF8)
        $swText = $swText -replace "const CACHE_NAME = 'quizshell-v[^']*';", "const CACHE_NAME = 'quizshell-v$VersionName';"
        [System.IO.File]::WriteAllText($swPath, $swText, (New-Object System.Text.UTF8Encoding($false)))
    }
}
# AI 助教模块（lianti 同步引入的 ai/ 子目录，index.html 以 ai/ 相对路径引用）
$aiDir = Join-Path $projectDir "ai"
if (-not (Test-Path $aiDir)) { throw "missing web asset dir: ai/" }
$assetsAiDir = Join-Path $assetsWww "ai"
if (Test-Path $assetsAiDir) { Remove-Item $assetsAiDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $assetsAiDir | Out-Null
foreach ($f in $webAssets.native) {
    if ($f -like "ai/*") { Copy-Item -LiteralPath (Join-Path $projectDir $f) -Destination $assetsAiDir -Force }
}
$wwwWhitelist = $rootFiles + @("ai")
Get-ChildItem $assetsWww -Force | Where-Object { $wwwWhitelist -notcontains $_.Name } | ForEach-Object {
    Write-Host "    Pruning stale www asset: $($_.Name)" -ForegroundColor DarkGray
    Remove-Item $_.FullName -Recurse -Force
}
# 清理旧包里可能残留的内置题库与加密引擎
foreach ($stale in @("questions.js", "questions_protected.js")) {
    $p = Join-Path $assetsWww $stale
    if (Test-Path $p) { Remove-Item -Force $p }
}
$coreEngine = Join-Path $srcDir "assets\core_engine.dat"
if (Test-Path $coreEngine) { Remove-Item -Force $coreEngine }

# 离线激活版 / 多租户隔离版：注入 TENANT_ID 与 Ed25519 公钥 OFFLINE_PUBKEY_HEX（绝不注入私钥或对称密钥）
$resolvedTenantKeyHex = ""
$resolvedOfflinePubHex = ""
$resolvedUpdatePubHex = ""
$actPath = Join-Path $assetsWww "activation.js"
if ($TenantId -ne "") {
    $tenantKeyPath = if ($TenantKeyFile -ne "") { $TenantKeyFile } else { Join-Path $projectDir "tools\tenants\$TenantId.key.json" }
    if (-not (Test-Path $tenantKeyPath)) {
        throw "指定了 -TenantId '$TenantId'，但缺少对应租户密钥文件: $tenantKeyPath（严禁静默回落公共密钥或漏注 TENANT_ID）"
    }
    $tKeyHex = (Get-Content $tenantKeyPath -Raw | ConvertFrom-Json).key
    if ($tKeyHex -notmatch '^[0-9a-fA-F]{64}$') { throw "租户密钥文件格式不对（应为 64 位 hex）: $tenantKeyPath" }
    $resolvedTenantKeyHex = $tKeyHex

    $actText = [System.IO.File]::ReadAllText($actPath, [System.Text.Encoding]::UTF8)
    $safeTid = $TenantId.Replace("\", "\\").Replace("'", "\'")
    $actText = $actText.Replace("var TENANT_ID = '';", "var TENANT_ID = '$safeTid';")
    if ($actText -notmatch "var TENANT_ID = '") { throw "TENANT_ID 注入失败（activation.js 占位符不匹配）" }
    [System.IO.File]::WriteAllText($actPath, $actText, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "    TenantId injected: $TenantId (OfflineGate=$OfflineGate)" -ForegroundColor DarkGray
}
if ($OfflineGate) {
    $edArgs = @((Join-Path $projectDir "tools\activation_offline.js"), "pubkey")
    if ($TenantId -ne "") { $edArgs += @("--tenant", $TenantId) }
    $pubOut = (& node @edArgs | Select-Object -Last 1)
    $resolvedOfflinePubHex = ([string]$pubOut).Trim().ToLower()
    if ($resolvedOfflinePubHex -notmatch '^[0-9a-f]{64}$') {
        throw "Ed25519 离线公钥获取失败（期望 64 位 hex，实际: '$resolvedOfflinePubHex'）"
    }
    $actText = [System.IO.File]::ReadAllText($actPath, [System.Text.Encoding]::UTF8)
    $actText = $actText.Replace("var OFFLINE_PUBKEY_HEX = '';", "var OFFLINE_PUBKEY_HEX = '$resolvedOfflinePubHex';")
    if ($actText -notmatch "var OFFLINE_PUBKEY_HEX = '[0-9a-f]{64}'") {
        throw "Ed25519 公钥注入失败（activation.js 占位符不匹配）"
    }
    [System.IO.File]::WriteAllText($actPath, $actText, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "    OfflineGate edition: Ed25519 public key injected ($($resolvedOfflinePubHex.Substring(0,12))...)" -ForegroundColor DarkGray
}

# 读取（或自动初始化）.qsup 热更新签名公钥，注入原生层防篡改校验
if ($Hardened) {
    $updPubOut = & python -c "import sys; sys.path.insert(0, r'$projectDir\tools'); import build_update_pack as b; print(b.load_or_create_update_signing_key()['publicKeyHex'])"
    $resolvedUpdatePubHex = ([string]$updPubOut).Trim().ToLower()
    if ($resolvedUpdatePubHex -notmatch '^[0-9a-f]{64}$') {
        throw "热更新 Ed25519 公钥获取失败: '$resolvedUpdatePubHex'"
    }
}

# 提前解析签名 Keystore 并计算证书 SHA-256 指纹（用于加固包防重打包自检）
$resolvedKsPath = ""
$resolvedKsPass = ""
$resolvedKsAlias = ""
$resolvedKeyPass = ""
$signingMode = "debug"

if (-not $UseDebugKey) {
    if ($KeystorePath -ne "" -and $KeystorePass -ne "" -and $KeyAlias -ne "") {
        $resolvedKsPath = $KeystorePath
        $resolvedKsPass = $KeystorePass
        $resolvedKsAlias = $KeyAlias
        $resolvedKeyPass = if ($KeyPass -ne "") { $KeyPass } else { $KeystorePass }
        $signingMode = "release"
    } elseif ($env:QUIZSHELL_KEYSTORE_PATH -and $env:QUIZSHELL_KEYSTORE_PASS -and $env:QUIZSHELL_KEYSTORE_ALIAS) {
        $resolvedKsPath = $env:QUIZSHELL_KEYSTORE_PATH
        $resolvedKsPass = $env:QUIZSHELL_KEYSTORE_PASS
        $resolvedKsAlias = $env:QUIZSHELL_KEYSTORE_ALIAS
        $resolvedKeyPass = if ($env:QUIZSHELL_KEYSTORE_KEY_PASS) { $env:QUIZSHELL_KEYSTORE_KEY_PASS } else { $env:QUIZSHELL_KEYSTORE_PASS }
        $signingMode = "release"
    } else {
        $propsFile = Join-Path $projectDir "release.keystore.properties"
        if (Test-Path $propsFile) {
            $props = @{}
            foreach ($line in (Get-Content $propsFile -Encoding UTF8)) {
                $t = $line.Trim()
                if (-not $t -or $t.StartsWith('#')) { continue }
                $eq = $t.IndexOf('=')
                if ($eq -gt 0) {
                    $props[$t.Substring(0, $eq).Trim()] = $t.Substring($eq + 1).Trim()
                }
            }
            if ($props['storeFile'] -and $props['storePassword'] -and $props['keyAlias']) {
                $resolvedKsPath = $props['storeFile']
                $resolvedKsPass = $props['storePassword']
                $resolvedKsAlias = $props['keyAlias']
                $resolvedKeyPass = if ($props['keyPassword']) { $props['keyPassword'] } else { $props['storePassword'] }
                $signingMode = "release"
            }
        }
    }
}

if ($signingMode -eq "release" -and (-not (Test-Path $resolvedKsPath))) {
    throw "指定的 Release Keystore 文件不存在: $resolvedKsPath"
}

if ($signingMode -ne "release") {
    if ($RequireReleaseSign) {
        throw "已指定 -RequireReleaseSign，但未检测到正式 Release Keystore 配置！请先运行 tools\gen_release_keystore.ps1 或传入 -KeystorePath/-KeystorePass/-KeyAlias。"
    }
    Write-Host "    [WARNING] 未配置正式 Release Keystore，当前降级使用 debug.keystore 签名（仅限开发内测）！" -ForegroundColor Yellow
    $resolvedKsPath = Join-Path $projectDir "debug.keystore"
    $resolvedKsPass = "android"
    $resolvedKsAlias = "androiddebugkey"
    $resolvedKeyPass = "android"
    if (-not (Test-Path $resolvedKsPath)) {
        Write-Host "    Generating debug.keystore..." -ForegroundColor DarkGray
        & $keytool -genkeypair -v -keystore $resolvedKsPath -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US"
        if ($LASTEXITCODE -ne 0) { throw "keytool failed (exit $LASTEXITCODE) - APK aborted" }
    }
} else {
    Write-Host "    Using Release Keystore: $resolvedKsPath (alias=$resolvedKsAlias)" -ForegroundColor Green
}

$resolvedCertSha256 = ""
if ($Hardened) {
    $certTmpDir = $buildTempRoot
    New-Item -ItemType Directory -Force -Path $certTmpDir | Out-Null
    $certDer = Join-Path $certTmpDir "signing_cert_$PID.der"
    if (Test-Path $certDer) { Remove-Item $certDer -Force }
    & $keytool -exportcert -keystore $resolvedKsPath -storepass $resolvedKsPass -alias $resolvedKsAlias -file $certDer | Out-Null
    if ($LASTEXITCODE -ne 0 -or (-not (Test-Path $certDer))) {
        throw "导出签名证书指纹失败 ($resolvedKsPath)"
    }
    $resolvedCertSha256 = (Get-FileHash -Path $certDer -Algorithm SHA256).Hash.ToLower()
    Remove-Item $certDer -Force -ErrorAction SilentlyContinue
    Write-Host "    Cert SHA-256 Pinning: $($resolvedCertSha256.Substring(0,16))..." -ForegroundColor DarkGray
}

# ============ 🛡️ VMP 虚拟化与加固层 ============
# ① VMP Virtualization & Code Shield: 控制流平坦化、多态 RC4 字符串加密、自解密虚拟加载器
$vmpShield = Join-Path $projectDir "tools\vmp_shield.js"
if (Test-Path $vmpShield) {
    Write-Host "    🛡️ Running VMP Virtualization & Code Shield on assets\www..." -ForegroundColor Magenta
    if ($Hardened) {
        & node $vmpShield --target $assetsWww --native-aes
    } else {
        & node $vmpShield --target $assetsWww
    }
    if ($LASTEXITCODE -ne 0) { throw "VMP Shield failed - APK aborted" }
}

# ② 加固层（-Hardened，被 -OfflineGate 自动启用）：www/ 全部资产 AES 加密为 .enc + 生成 AssetKeyGen.java 注入密钥
#    运行时由 MainActivity.serveEncryptedAsset() 解密；形成 VMP 虚拟化 + AES 双重壳防护。
$actKeyGenJava = Join-Path $srcDir "java\com\quizshell\app\AssetKeyGen.java"
try {
if ($Hardened) {
    # 资产加密 + 密钥类生成
    $kb = New-Object byte[] 16
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($kb)
    $assetKeyHex = ($kb | ForEach-Object { $_.ToString('x2') }) -join ''
    $halfA2 = New-Object byte[] 16
    $rng.GetBytes($halfA2)
    $halfB2 = New-Object byte[] 16
    for ($i = 0; $i -lt 16; $i++) { $halfB2[$i] = $kb[$i] -bxor $halfA2[$i] }
    $aJs = ($halfA2 | ForEach-Object { '(byte)' + $_ }) -join ','
    $bJs = ($halfB2 | ForEach-Object { '(byte)' + $_ }) -join ','
    $tHalfAJs = ""
    $tHalfBJs = ""
    if ($resolvedTenantKeyHex -match '^[0-9a-fA-F]{64}$' -and $TenantId -ne "") {
        $tkBytes = New-Object byte[] 32
        for ($i = 0; $i -lt 32; $i++) { $tkBytes[$i] = [Convert]::ToByte($resolvedTenantKeyHex.Substring($i * 2, 2), 16) }
        $ta = New-Object byte[] 32
        $rng.GetBytes($ta)
        $tb = New-Object byte[] 32
        for ($i = 0; $i -lt 32; $i++) { $tb[$i] = $tkBytes[$i] -bxor $ta[$i] }
        $tHalfAJs = ($ta | ForEach-Object { '(byte)' + $_ }) -join ','
        $tHalfBJs = ($tb | ForEach-Object { '(byte)' + $_ }) -join ','
    }
    $safeJavaTid = $TenantId.Replace("\", "\\").Replace('"', '\"')
    $keyGenJava = @"
package com.quizshell.app;

// 构建时自动生成（build_apk.ps1 -Hardened），勿手改；每次构建随机密钥。
public final class AssetKeyGen {
    public static byte[] halfA() { return new byte[] { $aJs }; }
    public static byte[] halfB() { return new byte[] { $bJs }; }
    public static String tenantId() { return "$safeJavaTid"; }
    public static byte[] tenantHalfA() { return new byte[] { $tHalfAJs }; }
    public static byte[] tenantHalfB() { return new byte[] { $tHalfBJs }; }
    public static String offlinePubKeyHex() { return "$resolvedOfflinePubHex"; }
    public static String updatePubKeyHex() { return "$resolvedUpdatePubHex"; }
    public static String certSha256() { return "$resolvedCertSha256"; }
    private AssetKeyGen() {}
}
"@
    [System.IO.File]::WriteAllText($actKeyGenJava, $keyGenJava, (New-Object System.Text.UTF8Encoding($false)))
    & node (Join-Path $projectDir "tools\encrypt_www.js") $assetsWww $assetKeyHex
    if ($LASTEXITCODE -ne 0) { throw "资产加密失败 - APK aborted" }
    Write-Host "    hardened: www assets encrypted (VMP + AES 双壳)" -ForegroundColor DarkGray
} else {
    # 非加固构建：清掉上次残留的密钥类，避免把旧密钥编进明文包
    if (Test-Path $actKeyGenJava) { Remove-Item $actKeyGenJava -Force }
}

# 2. Prepare temp directory
if (Test-Path $buildTemp) {
    Remove-Item -Recurse -Force $buildTemp
}
New-Item -ItemType Directory -Force -Path "$buildTemp\gen" | Out-Null
New-Item -ItemType Directory -Force -Path "$buildTemp\obj" | Out-Null
New-Item -ItemType Directory -Force -Path "$buildTemp\bin" | Out-Null

$manifestXml = Join-Path $srcDir "AndroidManifest.xml"
$resDir = Join-Path $srcDir "res"
$assetsDir = Join-Path $srcDir "assets"

$targetPkg = if ($mContent -and $mContent.manifest -and $mContent.manifest.package) { [string]$mContent.manifest.package } else { "com.quizshell.app" }
# 2.4 平板特别版、自定义品牌或版本覆写：统一在 $buildTemp\brand 沙箱内修改清单与资源，绝不污染源 AndroidManifest.xml
if ($Tablet -or $AppName -ne "" -or $PackageName -ne "" -or $VersionName -ne "" -or $VersionCode -gt 0) {
    $brandDir = Join-Path $buildTemp "brand"
    New-Item -ItemType Directory -Force -Path $brandDir | Out-Null
    $mText = [System.IO.File]::ReadAllText($manifestXml, [System.Text.Encoding]::UTF8)
    if ($VersionName -ne "") {
        $mText = $mText -replace 'android:versionName="[^"]*"', "android:versionName=`"$VersionName`""
    }
    if ($VersionCode -gt 0) {
        $mText = $mText -replace 'android:versionCode="\d+"', "android:versionCode=`"$VersionCode`""
    }
    $targetPkg = if ($PackageName -ne "") { $PackageName } elseif ($Tablet) { "com.quizshell.tablet" } else { "com.quizshell.app" }
    if ($targetPkg -ne "com.quizshell.app") {
        $mText = $mText -replace 'package="com\.quizshell\.app"', "package=`"$targetPkg`""
        $mText = $mText -replace 'android:authorities="com\.quizshell\.app\.fileprovider"', "android:authorities=`"$targetPkg.fileprovider`""
        $mText = $mText.Replace('android:name=".MainActivity"', 'android:name="com.quizshell.app.MainActivity"')
    }
    if ($Tablet) {
        $mText = $mText -replace 'android:screenOrientation="portrait"', 'android:screenOrientation="fullSensor"'
    }
    $brandManifest = Join-Path $brandDir "AndroidManifest.xml"
    [System.IO.File]::WriteAllText($brandManifest, $mText, (New-Object System.Text.UTF8Encoding($false)))
    $brandRes = Join-Path $brandDir "res"
    Copy-Item $resDir $brandRes -Recurse -Force
    $stringsPath = Join-Path $brandRes "values\strings.xml"
    $sText = [System.IO.File]::ReadAllText($stringsPath, [System.Text.Encoding]::UTF8)
    $targetAppName = if ($AppName -ne "") { $AppName } elseif ($Tablet) { "刷题壳平板版" } else { "" }
    if ($targetAppName -ne "") {
        $sText = $sText -replace '<string name="app_name">[^<]*</string>', "<string name=`"app_name`">$targetAppName</string>"
        [System.IO.File]::WriteAllText($stringsPath, $sText, (New-Object System.Text.UTF8Encoding($false)))
    }
    $manifestXml = $brandManifest
    $resDir = $brandRes
    Write-Host "    Brand/Manifest override: $targetPkg · $(if ($targetAppName) { $targetAppName } else { '刷题壳' })" -ForegroundColor DarkGray
}

# 3. aapt package resources
# JNI requires the model, tokens and the complete phonemizer data outside www/.
# Keep this after web pruning/encryption, and fail the build if any resource is missing.
& python (Join-Path $projectDir "tools\prepare_android_tts.py")
if ($LASTEXITCODE -ne 0) { throw "Offline TTS resources are incomplete - APK aborted" }
Write-Host "[2/6] Packaging resources with aapt..." -ForegroundColor Yellow
$initialApk = "$buildTemp\bin\app-unaligned.apk"
$genDir = "$buildTemp\gen"
$genPkgDir = Join-Path $genDir ($targetPkg -replace '\.', '\')
New-Item -ItemType Directory -Force -Path $genPkgDir | Out-Null
& $aapt package -f -m -J $genDir -M $manifestXml -S $resDir -A $assetsDir -I $platformJar -F $initialApk
if ($LASTEXITCODE -ne 0) { throw "aapt package failed (exit $LASTEXITCODE) - APK aborted" }

# 4. Compile Java
Write-Host "[3/6] Compiling Java sources with JDK 17..." -ForegroundColor Yellow
$javaDir = Join-Path $srcDir "java"
$needCustomPkgWhitelist = ($PackageName -ne "" -and $PackageName -notin @("com.quizshell.app", "com.quizshell.tablet"))
if ($needCustomPkgWhitelist -or $Tablet) {
    $stageJavaDir = Join-Path $buildTemp "java"
    if (Test-Path $stageJavaDir) { Remove-Item -Recurse -Force $stageJavaDir }
    Copy-Item $javaDir $stageJavaDir -Recurse -Force
    $mainActStage = Join-Path $stageJavaDir "com\quizshell\app\MainActivity.java"
    if (Test-Path $mainActStage) {
        $maText = [System.IO.File]::ReadAllText($mainActStage, [System.Text.Encoding]::UTF8)
        if ($needCustomPkgWhitelist) {
            $safePkg = $PackageName.Replace('"', '\"')
            $marker = '/* __EXTRA_ALLOWED_PACKAGE__ */'
            if ($maText.IndexOf($marker) -lt 0) {
                throw "MainActivity.java 缺少白名单注入锚点 $marker"
            }
            $maText = $maText.Replace($marker, ", `"$safePkg`"")
            Write-Host "    Added custom white-label package to MainActivity whitelist: $PackageName" -ForegroundColor DarkGray
        }
        if ($Tablet) {
            $maText = $maText.Replace('FORCE_TABLET_EDITION = false;', 'FORCE_TABLET_EDITION = true;')
        }
        [System.IO.File]::WriteAllText($mainActStage, $maText, (New-Object System.Text.UTF8Encoding($false)))
    }
    $javaDir = $stageJavaDir
}
$javaFiles = @()
Get-ChildItem -Path $javaDir -Filter "*.java" -Recurse | ForEach-Object { $javaFiles += $_.FullName }
Get-ChildItem -Path $genDir -Filter "*.java" -Recurse | ForEach-Object { $javaFiles += $_.FullName }
$objDir = "$buildTemp\obj"
if (Test-Path $objDir) { Remove-Item -Recurse -Force $objDir }
# Sherpa-ONNX 离线多音色 TTS：AAR 解包产物（classes.jar + 各 ABI 的 libsherpa-onnx-jni.so）
$sherpaLibDir = Join-Path $projectDir "android\libs\sherpa-onnx"
$sherpaClassesJar = Join-Path $sherpaLibDir "classes.jar"
$kotlinStdlibJar = Join-Path $sherpaLibDir "kotlin-stdlib.jar"
$javacCp = "$platformJar;$sherpaClassesJar;$kotlinStdlibJar"
& $javac -encoding UTF-8 -cp $javacCp -d $objDir $javaFiles
if ($LASTEXITCODE -ne 0) { throw "Java compilation failed (javac exit $LASTEXITCODE) - APK aborted, keeping old package untouched" }

# 5. R8 混淆压缩（-Hardened）或 D8 dex conversion
$classFiles = @()
Get-ChildItem -Path $objDir -Filter "*.class" -Recurse | ForEach-Object { $classFiles += $_.FullName }
$binDir = "$buildTemp\bin"
$d8Jar = Join-Path $buildTools "lib\d8.jar"
$proguardFile = Join-Path $projectDir "android\app\proguard-rules.pro"
$javaExe = Join-Path $jdkBin "java.exe"
if ($Hardened -and (Test-Path $d8Jar) -and (Test-Path $proguardFile)) {
    Write-Host "[4/6] Obfuscating & converting to dex with R8..." -ForegroundColor Yellow
    & $javaExe -cp $d8Jar com.android.tools.r8.R8 --release --min-api 24 --lib $platformJar --pg-conf $proguardFile --output $binDir $classFiles $sherpaClassesJar $kotlinStdlibJar
    if ($LASTEXITCODE -ne 0) { throw "R8 obfuscation/dex failed (exit $LASTEXITCODE) - APK aborted, keeping old package untouched" }
} else {
    Write-Host "[4/6] Converting to dex with d8..." -ForegroundColor Yellow
    & $d8 --lib $platformJar --output $binDir $classFiles $sherpaClassesJar $kotlinStdlibJar
    if ($LASTEXITCODE -ne 0) { throw "D8 dex conversion failed (exit $LASTEXITCODE) - APK aborted, keeping old package untouched" }
}

# Add classes.dex into apk
Write-Host "[5/6] Adding dex into APK..." -ForegroundColor Yellow
$dexFile = Join-Path $binDir "classes.dex"
if (-not (Test-Path $dexFile)) { throw "classes.dex was not produced - APK aborted, keeping old package untouched" }
Push-Location $binDir
try {
    & $aapt add "app-unaligned.apk" "classes.dex"
    if ($LASTEXITCODE -ne 0) { throw "aapt add classes.dex failed (exit $LASTEXITCODE) - APK aborted" }
} finally {
    Pop-Location
}

# Add Sherpa-ONNX native libs into APK (arm64-v8a + armeabi-v7a)
Write-Host "    Adding Sherpa-ONNX native libs..." -ForegroundColor DarkGray
$libStaging = Join-Path $buildTemp "native_libs"
foreach ($abi in @("arm64-v8a", "armeabi-v7a")) {
    $srcSo = Join-Path $sherpaLibDir "jni\$abi\libsherpa-onnx-jni.so"
    if (Test-Path $srcSo) {
        $dstDir = Join-Path $libStaging "lib\$abi"
        New-Item -ItemType Directory -Force -Path $dstDir | Out-Null
        Copy-Item $srcSo $dstDir -Force
    }
}
if (Test-Path $libStaging) {
    # 用 python zipfile 写入：aapt add 会用反斜杠路径(.so 在安卓上无法识别)且不压缩
    $pyScript = Join-Path $buildTemp "add_libs.py"
    @'
import sys, zipfile, os
apk, staging = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(apk, 'a', zipfile.ZIP_DEFLATED, allowZip64=True) as z:
    libroot = os.path.join(staging, 'lib')
    for root, dirs, files in os.walk(libroot):
        for f in files:
            p = os.path.join(root, f)
            arc = os.path.relpath(p, staging).replace(os.sep, '/')
            z.write(p, arc)
print('native libs added')
'@ | Out-File -FilePath $pyScript -Encoding ascii
    & python $pyScript (Join-Path $binDir "app-unaligned.apk") $libStaging
    if ($LASTEXITCODE -ne 0) { throw "Failed to add native libs - APK aborted, keeping old package untouched" }
}

# 6. Zipalign & Sign
Write-Host "[6/6] Zipalign and signing..." -ForegroundColor Yellow
$alignedApk = "$buildTemp\bin\app-aligned.apk"
& $zipalign -f -p 4 $initialApk $alignedApk
if ($LASTEXITCODE -ne 0) { throw "zipalign failed (exit $LASTEXITCODE) - APK aborted" }

# Sign APK（平板激活版 / 平板特别版 / 手机激活版 / 手机普通版 独立包名与独立产物，统一输出到 release/）
$releaseDir = Join-Path $projectDir "release"
if (-not (Test-Path $releaseDir)) { New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null }
if ($Tablet -and $OfflineGate) {
    $finalApkEn = Join-Path $releaseDir "app-release-tablet-activation.apk"
} elseif ($Tablet) {
    $finalApkEn = Join-Path $releaseDir "app-release-tablet.apk"
} elseif ($OfflineGate) {
    $finalApkEn = Join-Path $releaseDir "app-release-activation.apk"
} else {
    $finalApkEn = Join-Path $releaseDir "app-release.apk"
}
$env:QS_KS_PASS = $resolvedKsPass
$env:QS_KEY_PASS = $resolvedKeyPass
try {
    & $apksigner sign --ks $resolvedKsPath --ks-pass env:QS_KS_PASS --ks-key-alias $resolvedKsAlias --key-pass env:QS_KEY_PASS --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out $finalApkEn $alignedApk
    if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed (exit $LASTEXITCODE) - APK aborted" }
    Write-Host "    Verifying APK v1/v2/v3 signature integrity..." -ForegroundColor DarkGray
    & $apksigner verify --verbose $finalApkEn
    if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed (exit $LASTEXITCODE) - APK aborted" }
} finally {
    Remove-Item Env:QS_KS_PASS -ErrorAction SilentlyContinue
    Remove-Item Env:QS_KEY_PASS -ErrorAction SilentlyContinue
}

# 输出中文名 APK（由独立 Python 脚本处理，杜绝 PowerShell 命令行传参乱码）
& python (Join-Path $projectDir "tools\prepare_android_tts.py") --verify-apk $finalApkEn
if ($LASTEXITCODE -ne 0) { throw "Packaged offline TTS resources failed verification - APK aborted" }
if ($Tablet -and $OfflineGate) {
    & python (Join-Path $projectDir "tools\publish_apk.py") tablet_offline
} elseif ($Tablet) {
    & python (Join-Path $projectDir "tools\publish_apk.py") tablet
} elseif ($OfflineGate) {
    & python (Join-Path $projectDir "tools\publish_apk.py") offline
} else {
    & python (Join-Path $projectDir "tools\publish_apk.py") normal
}
if ($LASTEXITCODE -ne 0) { throw "publish_apk.py failed (exit $LASTEXITCODE) - APK aborted" }
} finally {
    # 密钥类与临时构建目录无论成败均必须清理，防止泄露密钥或残留坏目录
    Remove-Item $actKeyGenJava -Force -ErrorAction SilentlyContinue
    if (Test-Path $buildTemp) { Remove-Item -Recurse -Force $buildTemp -ErrorAction SilentlyContinue }
}
} finally {
    if ($null -ne $buildLockStream) {
        try { $buildLockStream.Dispose() } catch {}
        $buildLockStream = $null
    }
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Green
if ($Tablet -and $OfflineGate) {
    Write-Host "SUCCESS! Tablet Offline-Gate edition APK is ready in release/:" -ForegroundColor Green
    Write-Host "  $releaseDir\刷题壳平板版-激活版.apk" -ForegroundColor Green
    Write-Host "  $releaseDir\app-release-tablet-activation.apk" -ForegroundColor Green
    Write-Host "（包名 com.quizshell.tablet · 专属离线一机一码激活门禁 · VMP+AES双重加固 · 华为笔记防误触 · 平板横屏全览优化）" -ForegroundColor Green
} elseif ($Tablet) {
    Write-Host "SUCCESS! Tablet edition APK is ready in release/:" -ForegroundColor Green
    Write-Host "  $releaseDir\刷题壳平板版.apk" -ForegroundColor Green
    Write-Host "  $releaseDir\app-release-tablet.apk" -ForegroundColor Green
    Write-Host "（包名 com.quizshell.tablet · 独立安装 · 华为笔记防误触 · 平板横屏全览优化）" -ForegroundColor Green
} elseif ($OfflineGate) {
    Write-Host "SUCCESS! Offline-gate edition APK is ready in release/:" -ForegroundColor Green
    Write-Host "  $releaseDir\刷题壳-激活版.apk" -ForegroundColor Green
    Write-Host "  $releaseDir\app-release-activation.apk" -ForegroundColor Green
    Write-Host "（主包 刷题壳.apk 未受影响；发码用 tools\激活码生成器.bat）" -ForegroundColor Green
} else {
    Write-Host "SUCCESS! APK is ready in release/:" -ForegroundColor Green
    Write-Host "  $releaseDir\刷题壳.apk" -ForegroundColor Green
    Write-Host "  $releaseDir\app-release.apk" -ForegroundColor Green
}
Write-Host "========================================" -ForegroundColor Green
