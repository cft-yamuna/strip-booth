# Creates a local certificate authority and an HTTPS server certificate for the
# booth PC. Everything is generated offline with built-in Windows tools.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\scripts\create-https-cert.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\create-https-cert.ps1 -IPAddress 192.168.1.50

[CmdletBinding()]
param(
  [string]$IPAddress = "",
  [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"

if (-not $OutDir) {
  $OutDir = Join-Path (Split-Path -Parent $PSScriptRoot) "certs"
}

function Get-LanAddress {
  $config = Get-NetIPConfiguration |
    Where-Object {
      $_.IPv4DefaultGateway -ne $null -and
      $_.IPv4Address.IPAddress -notlike "169.254.*"
    } |
    Select-Object -First 1

  if (-not $config) {
    throw "Could not find a LAN IPv4 address. Run again with -IPAddress 192.168.x.x."
  }
  return $config.IPv4Address.IPAddress
}

if (-not $IPAddress) { $IPAddress = Get-LanAddress }

$parsed = $null
if (-not [System.Net.IPAddress]::TryParse($IPAddress, [ref]$parsed) -or
    $parsed.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
  throw "'$IPAddress' is not a valid IPv4 address."
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$publicDir = Join-Path $projectRoot "public"
New-Item -ItemType Directory -Force -Path $OutDir, $publicDir | Out-Null

$pfxPath = Join-Path $OutDir "strip-booth.pfx"
$caPfxPath = Join-Path $OutDir "strip-booth-ca.pfx"
$passPath = Join-Path $OutDir "passphrase.txt"
$caPublicPath = Join-Path $publicDir "strip-booth-ca.cer"
$storePath = "Cert:\CurrentUser\My"

if (Test-Path $passPath) {
  $passphrase = (Get-Content $passPath -Raw).Trim()
} else {
  $passphrase = [Guid]::NewGuid().ToString("N")
  Set-Content -Path $passPath -Value $passphrase -NoNewline
}
$securePass = ConvertTo-SecureString -String $passphrase -AsPlainText -Force

$temporaryCerts = @()
try {
  # Reuse the existing CA so already-trusted iPads keep working when only the
  # server IP changes.
  $caCert = $null
  if (Test-Path $caPfxPath) {
    try {
      $caCert = Import-PfxCertificate -FilePath $caPfxPath -CertStoreLocation $storePath -Password $securePass
      $temporaryCerts += $caCert
      Write-Host "Reusing the existing local certificate authority."
    } catch {
      Write-Warning "Existing CA could not be read; creating a new one. iPads must trust it again."
      $caCert = $null
    }
  }

  if (-not $caCert) {
    $caCert = New-SelfSignedCertificate `
      -Subject "CN=Strip Booth Local CA" `
      -FriendlyName "Strip Booth Local CA" `
      -KeyExportPolicy Exportable `
      -KeyUsage CertSign, CRLSign `
      -KeyUsageProperty Sign `
      -KeyLength 2048 `
      -HashAlgorithm SHA256 `
      -CertStoreLocation $storePath `
      -NotAfter (Get-Date).AddYears(10) `
      -TextExtension @("2.5.29.19={critical}{text}ca=1")
    $temporaryCerts += $caCert
    Export-PfxCertificate -Cert $caCert -FilePath $caPfxPath -Password $securePass | Out-Null
    Write-Host "Created a new local certificate authority."
  }

  $san = "2.5.29.17={text}IPAddress=$IPAddress&IPAddress=127.0.0.1&DNS=localhost"
  if ($env:COMPUTERNAME) {
    $san += "&DNS=$($env:COMPUTERNAME)&DNS=$($env:COMPUTERNAME).local"
  }

  $serverCert = New-SelfSignedCertificate `
    -Subject "CN=$IPAddress" `
    -FriendlyName "Strip Booth HTTPS" `
    -Signer $caCert `
    -KeyExportPolicy Exportable `
    -KeyUsage DigitalSignature, KeyEncipherment `
    -KeyLength 2048 `
    -HashAlgorithm SHA256 `
    -CertStoreLocation $storePath `
    -NotAfter (Get-Date).AddYears(3) `
    -TextExtension @($san, "2.5.29.37={text}1.3.6.1.5.5.7.3.1")
  $temporaryCerts += $serverCert

  Export-PfxCertificate -Cert $serverCert -FilePath $pfxPath -Password $securePass | Out-Null
  Export-Certificate -Cert $caCert -FilePath $caPublicPath -Type CERT | Out-Null
} finally {
  foreach ($cert in $temporaryCerts) {
    Remove-Item -Path $cert.PSPath -Force -ErrorAction SilentlyContinue
  }
}

Write-Host ""
Write-Host "HTTPS certificate ready." -ForegroundColor Green
Write-Host "  Booth URL on the iPad : https://$($IPAddress):5173"
Write-Host "  CA file for the iPad  : public\strip-booth-ca.cer"
Write-Host ""
Write-Host "One-time iPad setup (no internet needed):"
Write-Host "  1. Start the plain server: npm run dev"
Write-Host "  2. On the iPad open    : http://$($IPAddress):5173/strip-booth-ca.cer"
Write-Host "  3. Install the profile, then enable it in"
Write-Host "     Settings > General > About > Certificate Trust Settings."
Write-Host "  4. Stop the server, then run: npm run dev:https"
Write-Host ""
Write-Host "If the PC's LAN IP changes, run this script again (the CA is reused)."
