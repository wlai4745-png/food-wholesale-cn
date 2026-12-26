# Prepare secrets ONLY for a fresh installation. Never overwrite an existing file.
$ErrorActionPreference = 'Stop'
$path = Join-Path $PSScriptRoot '.env'
if (Test-Path -LiteralPath $path) { throw '已存在本项目的 .env，停止以避免覆盖。' }
$admin = Read-Host '设置新站 Administrator 密码（至少 24 位，限英文、数字和 -_!@.，请先妥善保存）' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($admin)
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    if ($value -cnotmatch '^[a-zA-Z0-9_!@.\-]{24,128}$') { throw '密码格式不符合要求，未写入文件。' }
    $bytes = New-Object byte[] 32
    $rng.GetBytes($bytes)
    $db = [BitConverter]::ToString($bytes).Replace('-', '')
    $file = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $data = [Text.Encoding]::ASCII.GetBytes("DB_PASSWORD=$db`nADMIN_PASSWORD=$value`n")
        $file.Write($data, 0, $data.Length)
    } finally {
        $file.Dispose()
    }
    Write-Host '新站配置已写入本地 .env。请勿分享此文件。'
} finally {
    $rng.Dispose()
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    $admin.Dispose()
    Remove-Variable -Name value,db,data,bytes -ErrorAction SilentlyContinue
}
