[CmdletBinding()]
param([Parameter(Mandatory=$true)][ValidatePattern('^[a-zA-Z0-9_-]{1,48}$')][string]$Name)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'DeepSeekChat\PrivateHistory'
$admin = Join-Path $dir 'signing-key.dpapi'
if (!(Test-Path -LiteralPath $admin)) { throw 'Initialize the production signing key on this Windows account first.' }
$outDir = Join-Path $dir 'access'
[void][IO.Directory]::CreateDirectory($outDir)
$keyPath = Join-Path $outDir "$Name-key.txt"
$idPath = Join-Path $outDir "$Name-id.txt"
if ((Test-Path -LiteralPath $keyPath) -or (Test-Path -LiteralPath $idPath)) { throw 'This key name already exists. Choose a new name.' }
$protected = ConvertTo-SecureString (Get-Content -Raw -LiteralPath $admin).Trim()
$secret = ([PSCredential]::new('local', $protected)).GetNetworkCredential().Password
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
$idBytes = New-Object byte[] 16
try { $random.GetBytes($idBytes) } finally { $random.Dispose() }
$id = [BitConverter]::ToString($idBytes).Replace('-','').ToLowerInvariant()
$hmac = [Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($secret))
try { $mac = [BitConverter]::ToString($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("deepseek-history/v1/$id"))).Replace('-','').ToLowerInvariant() } finally { $hmac.Dispose() }
function Write-NewText([string]$File, [string]$Text) {
  $stream = [IO.File]::Open($File, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $bytes = [Text.Encoding]::UTF8.GetBytes($Text); $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
}
Write-NewText $keyPath "h1.$id.$mac"
Write-NewText $idPath $id
Write-Output "Personal key and recipient ID saved in $outDir (name: $Name)."
