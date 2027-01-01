# Installs a locally built Store package for a test, or removes it again. Run it in PowerShell as administrator.
#
#   npm run package:store                     (in wrapper/, builds dist/TurboLLM-Store-x64.appx)
#   ./store/install-local.ps1                 installs it
#   ./store/install-local.ps1 -Remove         uninstalls it and forgets the test certificate
#
# The Store signs a package itself. Until then Windows only accepts one signed by a certificate this computer trusts, so
# this makes one, for this computer only.
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Subject = 'CN=TurboLLM Store Package Test'
$Name = 'TurboLLM.StorePackageTest'
$Stores = 'Cert:\CurrentUser\My', 'Cert:\LocalMachine\TrustedPeople'

function Remove-TestInstall {
  Get-AppxPackage $Name | Remove-AppxPackage
  $Stores | ForEach-Object { Get-ChildItem $_ | Where-Object Subject -eq $Subject | Remove-Item }
}

function Find-Signtool {
  $places = 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe', "$env:LOCALAPPDATA\electron-builder\Cache\winCodeSign\*\windows-10\x64\signtool.exe"
  $found = Get-ChildItem $places -ErrorAction SilentlyContinue | Sort-Object FullName | Select-Object -Last 1
  if (-not $found) { throw 'signtool.exe was not found. Install the Windows SDK, or build the package on this computer first.' }
  $found.FullName
}

Remove-TestInstall
if ($Remove) { 'Removed. Your chats, models and settings in .turbollm were not touched.'; return }

$package = Join-Path $PSScriptRoot '..\dist\TurboLLM-Store-x64.appx'
$certificate = New-SelfSignedCertificate -Type Custom -Subject $Subject -KeyUsage DigitalSignature -CertStoreLocation $Stores[0] `
  -NotAfter (Get-Date).AddDays(14) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
$public = Join-Path ([IO.Path]::GetTempPath()) 'turbollm-store-test.cer'
Export-Certificate -Cert $certificate -FilePath $public | Out-Null
Import-Certificate -FilePath $public -CertStoreLocation $Stores[1] | Out-Null
Remove-Item $public
& (Find-Signtool) sign /fd SHA256 /sha1 $certificate.Thumbprint $package | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Signing the package failed.' }
Add-AppxPackage -Path $package
"Installed $((Get-AppxPackage $Name).PackageFullName). Open TurboLLM from the Start menu."
