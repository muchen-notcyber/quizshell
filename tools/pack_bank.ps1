param(
    [Parameter(Mandatory = $true)][string]$SourceDir,
    [string]$Output = ""
)
$ErrorActionPreference = "Stop"

# QuizShell Bank Packer (v2 Protected Format)
# Compatible only with current & higher versions of QuizShell

$bankJson = Join-Path $SourceDir "bank.json"
if (-not (Test-Path $bankJson)) {
    throw "Directory does not contain bank.json: $SourceDir"
}

$raw = Get-Content $bankJson -Raw -Encoding UTF8
# Versioned packages must pass review before opening any output file.
if ($raw -match '"stableBankId"\s*:') {
    & python -X utf8 (Join-Path $PSScriptRoot "bank_review.py") $bankJson
    if ($LASTEXITCODE -ne 0) { throw "Bank review failed. Output unchanged." }
}
$hasChapterSections = $raw -match '"sections"\s*:\s*\[\s*\{'
$hasQuestionSection = $raw -match '"(sectionTitle|sectionName|section|小节)"\s*:'
if (-not $hasChapterSections -and -not $hasQuestionSection) {
    Write-Host ""
    Write-Host "[Notice] No section data found in bank.json. Only chapter navigation will be available." -ForegroundColor Yellow
}

if ($Output -eq "") { $Output = (Split-Path $SourceDir -Leaf) + ".bank" }
$outPath = if ([System.IO.Path]::IsPathRooted($Output)) { $Output } else { Join-Path (Get-Location) $Output }
if (Test-Path $outPath) { Remove-Item -Force $outPath }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$tempZip = [System.IO.Path]::GetTempFileName()
if (Test-Path $tempZip) { Remove-Item -Force $tempZip }

$fs = [System.IO.File]::Open($tempZip, [System.IO.FileMode]::CreateNew)
$zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    $files = Get-ChildItem -Path $SourceDir -Recurse -File
    foreach ($f in $files) {
        $rel = [System.IO.Path]::GetFullPath($f.FullName).Substring(
            [System.IO.Path]::GetFullPath($SourceDir).TrimEnd('\').Length + 1
        ).Replace('\', '/')
        $entry = $zip.CreateEntry($rel, [System.IO.Compression.CompressionLevel]::Optimal)
        $es = $entry.Open()
        $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
        $es.Write($bytes, 0, $bytes.Length)
        $es.Close()
        Write-Host "  + $rel" -ForegroundColor DarkGray
    }
} finally {
    $zip.Dispose()
    $fs.Close()
}

# Wrap as QZBK v3 (AES-128-CBC 工业级强加密格式)
$key = [System.Text.Encoding]::ASCII.GetBytes("Qzbk_secure_2026")
$header = [byte[]]@(0x51, 0x5A, 0x42, 0x4B, 0x03, 0x01, 0x00, 0x5A)
$zipBytes = [System.IO.File]::ReadAllBytes($tempZip)

$aes = [System.Security.Cryptography.Aes]::Create()
$aes.KeySize = 128
$aes.BlockSize = 128
$aes.Mode = [System.Security.Cryptography.CipherMode]::CBC
$aes.Padding = [System.Security.Cryptography.PaddingMode]::PKCS7
$aes.Key = $key
$aes.GenerateIV()
$iv = $aes.IV

$encryptor = $aes.CreateEncryptor()
$ms = New-Object System.IO.MemoryStream
$cs = New-Object System.Security.Cryptography.CryptoStream($ms, $encryptor, [System.Security.Cryptography.CryptoStreamMode]::Write)
$cs.Write($zipBytes, 0, $zipBytes.Length)
$cs.FlushFinalBlock()
$cipherBytes = $ms.ToArray()
$cs.Close()
$ms.Close()
$aes.Dispose()

$outBytes = New-Object byte[] ($header.Length + $iv.Length + $cipherBytes.Length)
[System.Array]::Copy($header, 0, $outBytes, 0, $header.Length)
[System.Array]::Copy($iv, 0, $outBytes, $header.Length, $iv.Length)
[System.Array]::Copy($cipherBytes, 0, $outBytes, $header.Length + $iv.Length, $cipherBytes.Length)

[System.IO.File]::WriteAllBytes($outPath, $outBytes)
Remove-Item -Force $tempZip

$size = "{0:N1} MB" -f ((Get-Item $outPath).Length / 1MB)
Write-Host ""
Write-Host "[SUCCESS] Protected bank generated (QZBK v3 AES-128-CBC): $outPath ($size)" -ForegroundColor Green
