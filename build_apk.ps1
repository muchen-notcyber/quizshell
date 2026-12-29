param(
    [switch]$Tablet,
    [string]$VersionName = "",
    [int]$VersionCode = 0,
    [string]$AppName = "",
    [string]$PackageName = "",
    [string]$BrandConfig = "",
    [string]$KeystorePath = "",
    [string]$KeystorePass = "",
    [string]$KeyAlias = "",
    [string]$KeyPass = "",
    [switch]$UseDebugKey,
    [switch]$RequireReleaseSign,
    [string]$JavaHome = "",
    [string]$AndroidSdk = "",
    [string]$BuildToolsVersion = "",
    [string]$PlatformApi = "",
    [switch]$SkipOfflineTts,
    [switch]$RequireOfflineTts
)
$ErrorActionPreference = "Stop"

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "   Building QuizShell APK... " -ForegroundColor Cyan
try {
    $mContent = [xml](Get-Content (Join-Path $PSScriptRoot "android\app\src\main\AndroidManifest.xml") -Raw)
    Write-Host "   Target App: $($mContent.manifest.package) · v$($mContent.manifest.versionName) (code $($mContent.manifest.versionCode))" -ForegroundColor Green
} catch {}
Write-Host "========================================" -ForegroundColor Cyan

# ==================== JDK / Android SDK 自动探测（支持环境变量与命令行覆写） ====================
function Test-ValidJdkHome([string]$Dir) {
    if (-not $Dir -or -not (Test-Path $Dir)) { return $false }
    return (Test-Path (Join-Path $Dir "bin\javac.exe")) -and (Test-Path (Join-Path $Dir "bin\keytool.exe"))
}

function Resolve-JdkHome([string]$ExplicitJavaHome) {
    if ($ExplicitJavaHome -ne "") {
        if (-not (Test-ValidJdkHome $ExplicitJavaHome)) {
            throw "指定的 -JavaHome 无效或缺少 bin\javac.exe / bin\keytool.exe: $ExplicitJavaHome"
        }
        return (Resolve-Path $ExplicitJavaHome).Path
    }
    if ($env:JAVA_HOME -and (Test-ValidJdkHome $env:JAVA_HOME)) {
        return (Resolve-Path $env:JAVA_HOME).Path
    }
    $javacCmd = Get-Command javac.exe -ErrorAction SilentlyContinue
    if ($javacCmd -and $javacCmd.Source) {
        $binDir = Split-Path -Parent $javacCmd.Source
        $candidate = Split-Path -Parent $binDir
        if (Test-ValidJdkHome $candidate) {
            return (Resolve-Path $candidate).Path
        }
    }
    $fallbackPatterns = @(
        "D:\AndroidEnv\jdk-17.0.2",
        "D:\AndroidEnv\jdk*",
        "C:\Program Files\Java\jdk*",
        "C:\Program Files\Eclipse Adoptium\jdk*",
        "C:\Program Files\Microsoft\jdk*",
        "C:\Program Files\Android\Android Studio\jbr"
    )
    foreach ($pattern in $fallbackPatterns) {
        $matched = Get-Item -Path $pattern -ErrorAction SilentlyContinue | Where-Object { $_.PSIsContainer } | Sort-Object Name -Descending
        foreach ($item in $matched) {
            if (Test-ValidJdkHome $item.FullName) {
                return $item.FullName
            }
        }
    }
    throw "未找到可用的 JDK（需要 bin\javac.exe 与 bin\keytool.exe）。请设置环境变量 JAVA_HOME 或通过 -JavaHome 参数指定 JDK 路径。"
}

function Resolve-AndroidSdk([string]$ExplicitSdk) {
    $candidates = @()
    if ($ExplicitSdk -ne "") {
        $candidates += $ExplicitSdk
    } else {
        if ($env:ANDROID_HOME) { $candidates += $env:ANDROID_HOME }
        if ($env:ANDROID_SDK_ROOT) { $candidates += $env:ANDROID_SDK_ROOT }
        $candidates += "D:\AndroidEnv\sdk"
        if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA "Android\Sdk") }
    }
    foreach ($cand in $candidates) {
        if (-not $cand -or -not (Test-Path $cand)) { continue }
        $btRoot = Join-Path $cand "build-tools"
        $pfRoot = Join-Path $cand "platforms"
        if ((Test-Path $btRoot) -and (Test-Path $pfRoot)) {
            return (Resolve-Path $cand).Path
        }
    }
    if ($ExplicitSdk -ne "") {
        throw "指定的 -AndroidSdk 无效或缺少 build-tools / platforms 子目录: $ExplicitSdk"
    }
    throw "未找到可用的 Android SDK（需要包含 build-tools 与 platforms 子目录）。请设置 ANDROID_HOME / ANDROID_SDK_ROOT 或通过 -AndroidSdk 参数指定。"
}

function Test-ValidBuildToolsDir([string]$Dir) {
    if (-not $Dir -or -not (Test-Path $Dir)) { return $false }
    foreach ($tool in @("aapt.exe", "d8.bat", "zipalign.exe", "apksigner.bat")) {
        if (-not (Test-Path (Join-Path $Dir $tool))) { return $false }
    }
    return $true
}

function Resolve-BuildToolsDir([string]$SdkRoot, [string]$PreferredVersion) {
    $btRoot = Join-Path $SdkRoot "build-tools"
    if ($PreferredVersion -ne "") {
        $target = Join-Path $btRoot $PreferredVersion
        if (-not (Test-ValidBuildToolsDir $target)) {
            throw "指定的 -BuildToolsVersion '$PreferredVersion' 无效或缺少必需工具（aapt/d8/zipalign/apksigner）: $target"
        }
        return $target
    }
    $default34 = Join-Path $btRoot "34.0.0"
    if (Test-ValidBuildToolsDir $default34) {
        return $default34
    }
    $versions = Get-ChildItem -Path $btRoot -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-ValidBuildToolsDir $_.FullName } |
        Sort-Object {
            $parsed = $null
            if ([version]::TryParse(($_.Name -replace '[^0-9.].*$', ''), [ref]$parsed)) { $parsed } else { [version]"0.0.0" }
        } -Descending
    if ($versions -and $versions.Count -gt 0) {
        return $versions[0].FullName
    }
    throw "Android SDK 的 build-tools 目录 ($btRoot) 下未找到包含 aapt.exe / d8.bat / zipalign.exe / apksigner.bat 的完整版本。"
}

function Resolve-PlatformJar([string]$SdkRoot, [string]$PreferredApi) {
    $pfRoot = Join-Path $SdkRoot "platforms"
    if ($PreferredApi -ne "") {
        $normApi = if ($PreferredApi -match '^android-') { $PreferredApi } else { "android-$PreferredApi" }
        $jar = Join-Path (Join-Path $pfRoot $normApi) "android.jar"
        if (-not (Test-Path $jar)) {
            throw "指定的 -PlatformApi '$PreferredApi' 对应的 android.jar 不存在: $jar"
        }
        return $jar
    }
    $default34 = Join-Path $pfRoot "android-34\android.jar"
    if (Test-Path $default34) {
        return $default34
    }
    $platforms = Get-ChildItem -Path $pfRoot -Directory -Filter "android-*" -ErrorAction SilentlyContinue |
        Where-Object { Test-Path (Join-Path $_.FullName "android.jar") } |
        Sort-Object {
            if ($_.Name -match '^android-(\d+)$') { [int]$matches[1] } else { 0 }
        } -Descending
    if ($platforms -and $platforms.Count -gt 0) {
        return (Join-Path $platforms[0].FullName "android.jar")
    }
    throw "Android SDK 的 platforms 目录 ($pfRoot) 下未找到包含 android.jar 的平台版本。"
}

$resolvedJavaHome = Resolve-JdkHome -ExplicitJavaHome $JavaHome
$env:JAVA_HOME = $resolvedJavaHome
$jdkBin = Join-Path $resolvedJavaHome "bin"
$env:PATH = "$jdkBin;$env:PATH"

$javac = Join-Path $jdkBin "javac.exe"
$keytool = Join-Path $jdkBin "keytool.exe"

$sdkDir = Resolve-AndroidSdk -ExplicitSdk $AndroidSdk
$buildTools = Resolve-BuildToolsDir -SdkRoot $sdkDir -PreferredVersion $BuildToolsVersion
$platformJar = Resolve-PlatformJar -SdkRoot $sdkDir -PreferredApi $PlatformApi
$aapt = Join-Path $buildTools "aapt.exe"
$d8 = Join-Path $buildTools "d8.bat"
$zipalign = Join-Path $buildTools "zipalign.exe"
$apksigner = Join-Path $buildTools "apksigner.bat"

Write-Host "   JDK:         $resolvedJavaHome" -ForegroundColor DarkGray
Write-Host "   Android SDK: $sdkDir" -ForegroundColor DarkGray
Write-Host "   Build-Tools: $(Split-Path -Leaf $buildTools)" -ForegroundColor DarkGray
Write-Host "   Platform:    $(Split-Path -Leaf (Split-Path -Parent $platformJar))" -ForegroundColor DarkGray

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
# 旧版 WebView 忽略整个 @layer 块，仅在不支持层叠层时加载平铺样式。
$legacyCss = New-Object System.Text.StringBuilder
foreach ($folder in @('src/style', 'src/ui_refine_style')) {
    foreach ($part in (Get-ChildItem (Join-Path $projectDir $folder) -Filter '*.css' -File | Sort-Object Name)) {
        $cssPart = [IO.File]::ReadAllText($part.FullName)
        $cssPart = $cssPart -replace '(?m)^@layer [\w, ]+;', ''
        $cssPart = $cssPart -replace '(?m)^@layer [\w-]+\s*\{', '@media all {'
        $cssPart = $cssPart -replace '(?<![\w-])inset\s*:\s*0(?=\s*[;!}])', 'top:0;right:0;bottom:0;left:0'
        [void]$legacyCss.Append($cssPart)
    }
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText((Join-Path $assetsWww 'legacy-webview.css'), $legacyCss.ToString(), $utf8NoBom)
$entry = Join-Path $assetsWww 'index.html'
$legacyLoader = @'
<script>
if (!('CSSLayerBlockRule' in window)) {
  document.write('<link rel="stylesheet" href="legacy-webview.css">');
}
</script>
'@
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
    $htmlText = $htmlText.Replace("<title>刷题壳</title>", "<title>$brandTitle</title>")
    $htmlText = $htmlText.Replace("<title>刷题壳</title>", "<title>$brandTitle</title>")
    $htmlText = $htmlText.Replace('<h1 class="splash-app-title">刷题壳</h1>', "<h1 class=`"splash-app-title`">$brandTitle</h1>")
    $htmlText = $htmlText.Replace('<h2 class="notice-app-title">刷题壳</h2>', "<h2 class=`"notice-app-title`">$brandTitle</h2>")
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
# file:// 下不能用 fetch 读取品牌文件，按最终配置预注入，转义脚本结束标记。
$brandJson = ([IO.File]::ReadAllText($stagedBrandPath) | ConvertFrom-Json | ConvertTo-Json -Depth 10 -Compress).Replace('<', '\u003c')
$brandScript = "<script>window.__BRAND_CONFIG__=$brandJson;</script>"
$entryText = [IO.File]::ReadAllText($entry)
[IO.File]::WriteAllText($entry, $entryText.Replace('<head>', "<head>$legacyLoader$brandScript"), $utf8NoBom)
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
$wwwWhitelist = $rootFiles + @("ai", "legacy-webview.css")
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

$actKeyGenJava = Join-Path $srcDir "java\com\quizshell\app\AssetKeyGen.java"
try {
    if (Test-Path $actKeyGenJava) { Remove-Item $actKeyGenJava -Force }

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
$prepareTtsScript = Join-Path $projectDir "tools\prepare_android_tts.py"
$builtinTtsModel = Join-Path $projectDir "models\gaokao_female\model.onnx"
$ttsAssetDir = Join-Path $srcDir "assets\models\gaokao_female"
$runOfflineTts = $false
if ($SkipOfflineTts) {
    if ($RequireOfflineTts) {
        throw "不能同时指定 -SkipOfflineTts 与 -RequireOfflineTts"
    }
    Write-Host "    [INFO] 已指定 -SkipOfflineTts，跳过内置离线 TTS 资源打包（运行时使用系统 TTS）" -ForegroundColor DarkGray
} elseif ((Test-Path $prepareTtsScript) -and (Test-Path $builtinTtsModel)) {
    $runOfflineTts = $true
} else {
    if ($RequireOfflineTts) {
        throw "缺少内置离线 TTS 脚本或模型（tools\prepare_android_tts.py / models\gaokao_female\model.onnx）"
    }
    Write-Host "    [WARN] 未检测到内置离线 TTS 脚本或模型，已自动跳过离线 TTS 打包与校验（运行时自动使用系统 TTS）" -ForegroundColor Yellow
    if ((Test-Path $ttsAssetDir) -and (-not (Test-Path (Join-Path $ttsAssetDir "manifest.json")))) {
        Remove-Item $ttsAssetDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
if ($runOfflineTts) {
    & python $prepareTtsScript
    if ($LASTEXITCODE -ne 0) { throw "Offline TTS resources are incomplete - APK aborted" }
}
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
if (-not (Test-Path $sherpaClassesJar) -or -not (Test-Path $kotlinStdlibJar)) {
    throw "缺少 Android 编译依赖 JAR（需要 android\libs\sherpa-onnx\classes.jar 与 kotlin-stdlib.jar），请从完整发行包或 Sherpa-ONNX AAR 解包后重试。"
}
$javacCp = "$platformJar;$sherpaClassesJar;$kotlinStdlibJar"
& $javac -encoding UTF-8 -cp $javacCp -d $objDir $javaFiles
if ($LASTEXITCODE -ne 0) { throw "Java compilation failed (javac exit $LASTEXITCODE) - APK aborted, keeping old package untouched" }

# 5. DEX 转换
# d8.bat 经过 cmd.exe，长路径下逐个传入 .class 会超过命令行长度上限。
$appClassesJar = Join-Path $buildTemp "app-classes.jar"
& (Join-Path $jdkBin "jar.exe") --create --file $appClassesJar -C $objDir .
if ($LASTEXITCODE -ne 0) { throw "Failed to archive compiled Android classes" }
$binDir = "$buildTemp\bin"
    Write-Host "[4/6] Converting to dex with d8..." -ForegroundColor Yellow
    & $d8 --min-api 24 --lib $platformJar --output $binDir $appClassesJar $sherpaClassesJar $kotlinStdlibJar
    if ($LASTEXITCODE -ne 0) { throw "D8 dex conversion failed (exit $LASTEXITCODE) - APK aborted, keeping old package untouched" }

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

# Sign APK（平板版 / 手机版 独立包名与独立产物，统一输出到 release/）
$releaseDir = Join-Path $projectDir "release"
if (-not (Test-Path $releaseDir)) { New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null }
if ($Tablet) {
    $finalApkEn = Join-Path $releaseDir "app-release-tablet.apk"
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

# 输出中文名 APK（优先由独立 Python 脚本处理，杜绝 PowerShell 命令行传参乱码；缺失时直接按 Unicode 名复制）
if ($runOfflineTts) {
    & python $prepareTtsScript --verify-apk $finalApkEn
    if ($LASTEXITCODE -ne 0) { throw "Packaged offline TTS resources failed verification - APK aborted" }
}
$publishMode = if ($Tablet) {
    "tablet"
} else {
    "normal"
}
$publishScript = Join-Path $projectDir "tools\publish_apk.py"
if (Test-Path $publishScript) {
    & python $publishScript $publishMode
    if ($LASTEXITCODE -ne 0) { throw "publish_apk.py failed (exit $LASTEXITCODE) - APK aborted" }
} else {
    $fallbackNames = @{
        "tablet"         = @("刷题壳平板版.apk")
        "normal"         = @("刷题壳.apk")
    }
    foreach ($cnName in $fallbackNames[$publishMode]) {
        Copy-Item -LiteralPath $finalApkEn -Destination (Join-Path $releaseDir $cnName) -Force
        Write-Host "    [Fallback] Published: release/$cnName" -ForegroundColor DarkGray
    }
}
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
if ($Tablet) {
    Write-Host "SUCCESS! Tablet edition APK is ready in release/:" -ForegroundColor Green
    Write-Host "  $releaseDir\刷题壳平板版.apk" -ForegroundColor Green
    Write-Host "  $releaseDir\app-release-tablet.apk" -ForegroundColor Green
    Write-Host "（包名 com.quizshell.tablet · 独立安装 · 华为笔记防误触 · 平板横屏全览优化）" -ForegroundColor Green
} else {
    Write-Host "SUCCESS! APK is ready in release/:" -ForegroundColor Green
    Write-Host "  $releaseDir\刷题壳.apk" -ForegroundColor Green
    Write-Host "  $releaseDir\app-release.apk" -ForegroundColor Green
}
Write-Host "========================================" -ForegroundColor Green
