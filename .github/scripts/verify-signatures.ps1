# Fails the release unless the installer and every program file in the package
# carry a valid, timestamped Authenticode signature (docs/signing.md).
param(
  [Parameter(Mandatory)][string]$Installer,
  [Parameter(Mandatory)][string]$App
)
$ErrorActionPreference = 'Stop'

# Get-Item throws if one of ours is missing.
$files = @(
  Get-Item -LiteralPath $Installer
  Get-Item -LiteralPath (Join-Path $App 'bitbot.exe')
  Get-Item -LiteralPath (Join-Path $App 'resources/bitbot-worker/bitbot-worker.exe')
  Get-ChildItem -LiteralPath $App -Recurse -File |
    Where-Object Extension -In '.exe', '.dll', '.node', '.ps1'
)

$bad = @(foreach ($file in $files) {
  $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
  if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate) {
    "$($file.FullName): $($signature.Status), timestamped: $([bool]$signature.TimeStamperCertificate)"
  }
})
if ($bad) { throw "Unsigned or untimestamped files:`n$($bad -join "`n")" }
Write-Output "Signed and timestamped: $($files.Count) files."
