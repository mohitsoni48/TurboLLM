# CI only (store-package.yml): installs the Store package on a throwaway Windows machine and checks what decides whether it
# works there: the question before the first engine, the data folder, an engine download and a chat, a restart, an
# uninstall, and Microsoft's own certification kit. Every check is recorded, so one failure does not hide the others.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Base = 'http://127.0.0.1:6996'
$Data = Join-Path $env:USERPROFILE '.turbollm'
$Results = [ordered]@{}

function Check([string]$Name, [scriptblock]$Body) {
  try { $script:Results[$Name] = "PASS  $(& $Body)" } catch { $script:Results[$Name] = "FAIL  $($_.Exception.Message)" }
  Write-Host "[$Name] $($script:Results[$Name])"
}
function Wait-For([int]$Seconds, [string]$What, [scriptblock]$Body) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try { $value = & $Body; if ($value) { return $value } } catch { $script:LastError = $_.Exception.Message }
    Start-Sleep -Seconds 3
  }
  throw "timed out after $Seconds s waiting for $What. Last error: $script:LastError"
}
function Api([string]$Method, [string]$Path, $Body) {
  $request = @{ Method = $Method; Uri = "$Base$Path"; TimeoutSec = 180 }
  if ($null -ne $Body) { $request.Body = ($Body | ConvertTo-Json -Depth 5); $request.ContentType = 'application/json' }
  Invoke-RestMethod @request
}

Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class PackageIdentity {
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetPackageFullName(IntPtr process, ref int length, StringBuilder name);
  public static string Of(int pid) {
    IntPtr process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return "(cannot open)";
    try { int length = 512; var name = new StringBuilder(length); return GetPackageFullName(process, ref length, name) == 0 ? name.ToString() : "(none)"; }
    finally { CloseHandle(process); }
  }
}
'@
function Describe([string]$ProcessName) {
  Get-Process $ProcessName -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessName) path=$($_.Path) package=$([PackageIdentity]::Of($_.Id))" }
}

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
# Presses a button of the app's own question box, as a user would.
function Press([string]$Button) {
  $byName = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $Button)
  Wait-For 90 "the '$Button' button" {
    foreach ($process in Get-Process TurboLLM) {
      $ofApp = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, $process.Id)
      foreach ($window in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $ofApp)) {
        $found = $window.FindFirst('Descendants', $byName)
        if ($found) { $found.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return $true }
      }
    }
  } | Out-Null
}

$appx = (Resolve-Path "$PSScriptRoot\..\dist\TurboLLM-Store-x64.appx").Path
Write-Host "Package: $([math]::Round((Get-Item $appx).Length / 1MB)) MB"

Check 'install' { & "$PSScriptRoot\install-local.ps1" | Write-Host; $script:Package = Get-AppxPackage 'TurboLLM.StorePackageTest'; "$($Package.PackageFullName) in $($Package.InstallLocation)" }
if (-not $Package) { throw 'The package did not install; nothing else can be tested.' }

function Start-App { Start-Process "shell:AppsFolder\$($Package.PackageFamilyName)!TurboLLM" }
function Stop-App {
  Get-Process TurboLLM -ErrorAction SilentlyContinue | Stop-Process -Force
  Wait-For 60 'the daemon to stop' { -not (Get-Process node, llama-server -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*WindowsApps*' -or $_.Path -like "$Data*" }) } | Out-Null
}

Check 'no data folder before the first start' { if (Test-Path $Data) { throw "$Data already exists" }; 'clean' }
Check 'asks before the first engine, and nothing starts until it is answered' {
  Start-App
  Start-Sleep -Seconds 15
  if (Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*WindowsApps*' }) { throw 'the daemon started without an answer' }
  Press 'Not now'
  "version $((Wait-For 240 '/healthz' { Api GET '/healthz' }).version)"
}
Check 'Not now downloads no engine and offers one in the app' {
  Start-Sleep -Seconds 20
  $offer = (Api GET '/api/v1/status').engineProvision
  if ((Api GET '/api/v1/engines').engines.Count -or (Test-Path "$Data\engines\llama.cpp*")) { throw 'an engine arrived' }
  if ($offer.phase -ne 'error' -or $offer.runKind -ne 'seed') { throw ($offer | ConvertTo-Json -Compress) }
  $offer.error
}
Check 'updates are left to the Store' {
  $update = Api GET '/api/v1/app/update'
  if (($update | ConvertTo-Json -Depth 5) -notmatch 'Microsoft Store') { throw ($update | ConvertTo-Json -Depth 5 -Compress) }
  if (Test-Path (Join-Path $Package.InstallLocation 'app\resources\app-update.yml')) { throw 'the package carries an update manifest' }
  'no update check, no update manifest'
}
Check 'runs as a Store package' {
  $lines = @(Describe 'TurboLLM') + @(Describe 'node')
  if (-not ($lines -match 'node path=.*WindowsApps.*package=TurboLLM')) { throw ($lines -join ' | ') }
  $lines[-1]
}
Check 'web page loads' { $page = Invoke-WebRequest "$Base/" -Headers @{ Accept = 'text/html' } -UseBasicParsing; "HTTP $($page.StatusCode), $($page.Content.Length) bytes" }
Check 'data is in the usual folder' { Wait-For 60 'config.json' { Test-Path "$Data\config.json" } | Out-Null; (Get-ChildItem $Data).Name -join ', ' }
Check 'what Windows keeps in the package''s private folder' {
  $private = Get-ChildItem "$env:LOCALAPPDATA\Packages\$($Package.PackageFamilyName)" -Recurse -Force -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'turbollm' -and $_.FullName -notmatch 'AppData\\Local\\Packages\\[^\\]+$' }
  if ($private) { 'found: ' + ($private.FullName -join ', ') } else { 'none' }
}
Check 'the next start asks again, and Download brings an engine' {
  Stop-App; Start-App; Press 'Download'
  Wait-For 240 '/healthz' { Api GET '/healthz' } | Out-Null
  $engine = Wait-For 420 'an installed engine' { (Api GET '/api/v1/engines').engines | Where-Object { $_.binPath -match 'llama' } | Select-Object -First 1 }
  "$($engine.name) at $($engine.binPath)"
}
Check 'a model downloads' {
  Api POST '/api/v1/downloads' @{ repo = 'unsloth/Qwen3-0.6B-GGUF'; rfilename = 'Qwen3-0.6B-Q4_K_M.gguf' } | Out-Null
  $script:Model = Wait-For 600 'the model in the library' {
    $found = (Api GET '/api/v1/models').models | Where-Object { ($_ | ConvertTo-Json -Depth 3) -match 'Qwen3-0\.6B' } | Select-Object -First 1
    if (-not $found) { Api POST '/api/v1/models/rescan' @{} | Out-Null }
    $found
  }
  $Model.key
}
function Test-Chat {
  Api POST '/api/v1/engine/start' @{ modelKey = $Model.key } | Out-Null
  Wait-For 300 'the model to load' { $e = (Api GET '/api/v1/status').engine; $script:LastError = ($e | ConvertTo-Json -Depth 4 -Compress); $e.state -eq 'running' } | Out-Null
  $answer = Api POST '/v1/chat/completions' @{ model = $Model.key; max_tokens = 24; messages = @(@{ role = 'user'; content = 'Say hello. /no_think' }) }
  if (-not $answer.usage.completion_tokens) { throw ($answer | ConvertTo-Json -Depth 6 -Compress) }
  "$($answer.usage.completion_tokens) tokens"
}
Check 'the downloaded engine answers a chat' { Test-Chat }
Check 'the engine process' { $line = @(Describe 'llama-server'); if (-not $line) { throw 'no llama-server process' }; $line -join ' | ' }
Check 'starts again without asking, and still chats' { Stop-App; Start-App; Wait-For 180 '/healthz' { Api GET '/healthz' } | Out-Null; Wait-For 60 'the model' { (Api GET '/api/v1/models').models | Where-Object { $_.key -eq $Model.key } } | Out-Null; Test-Chat }
Check 'a terminal opens inside the package' {
  # node-pty, which the Code terminal uses, run by the package's own Node with the package's identity.
  $out = Join-Path $env:USERPROFILE 'pty-test.txt'; $script = Join-Path $env:USERPROFILE 'pty-test.cjs'
  $daemon = Join-Path $Package.InstallLocation 'app\resources\daemon'
  @"
const { appendFileSync } = require('node:fs')
const out = String.raw``$out``
try {
  const pty = require(String.raw``$daemon\node_modules\node-pty``)
  const term = pty.spawn('cmd.exe', ['/c', 'echo pty-works'], { cols: 80, rows: 24, cwd: process.env.USERPROFILE })
  term.onData((d) => appendFileSync(out, d))
  term.onExit(({ exitCode }) => { appendFileSync(out, '\nexit ' + exitCode); setTimeout(() => process.exit(0), 500) })
} catch (e) { appendFileSync(out, 'error ' + e.stack) }
"@ | Set-Content $script
  Invoke-CommandInDesktopPackage -PackageFamilyName $Package.PackageFamilyName -AppId TurboLLM -Command (Join-Path $Package.InstallLocation 'app\resources\node.exe') -Args "`"$script`""
  $text = Wait-For 60 'terminal output' { if ((Test-Path $out) -and ((Get-Content $out -Raw) -match 'exit \d|error')) { Get-Content $out -Raw } }
  if ($text -notmatch 'pty-works') { throw $text }
  'cmd.exe ran in it'
}
Check 'uninstall keeps the user''s data' { Stop-App; & "$PSScriptRoot\install-local.ps1" -Remove | Write-Host; if (Get-AppxPackage $Package.Name) { throw 'still installed' }; if (-not (Test-Path "$Data\config.json")) { throw 'the data folder is gone' }; (Get-ChildItem $Data).Name -join ', ' }

Check 'Windows App Certification Kit' {
  $kit = 'C:\Program Files (x86)\Windows Kits\10\App Certification Kit\appcert.exe'
  $report = "$env:RUNNER_TEMP\wack.xml"
  if (-not (Test-Path $kit)) { throw 'not on this machine' }
  & $kit reset | Out-Null
  & $kit test -appxpackagepath $appx -reportoutputpath $report | Write-Host
  [xml]$xml = Get-Content $report
  foreach ($test in $xml.SelectNodes('//TEST')) {
    $result = $test.RESULT.InnerText
    Write-Host "WACK [$result] optional=$($test.OPTIONAL) $($test.NAME)"
    if ($result -ne 'PASS') { $test.SelectNodes('.//MESSAGE') | Select-Object -First 12 | ForEach-Object { Write-Host "    $($_.TEXT)" } }
  }
  $overall = $xml.REPORT.OVERALL_RESULT
  # 'Blocked executables' is optional and always fails here: it objects to starting other programs, which Windows in
  # S mode forbids and which this app does by design (its daemon, engines and terminals).
  $failed = @($xml.SelectNodes('//TEST') | Where-Object { $_.RESULT.InnerText -eq 'FAIL' -and $_.NAME -ne 'Blocked executables' })
  if ($overall -ne 'PASS' -or $failed) { throw "overall $overall, failed: $($failed.NAME -join ', ')" }
  "overall $overall"
}

$table = $Results.GetEnumerator() | ForEach-Object { "| $($_.Key) | $($_.Value -replace '\|', '/') |" }
(@('| Check | Result |', '|---|---|') + $table) -join "`n" | Out-File $env:GITHUB_STEP_SUMMARY -Encoding utf8
Write-Host "`n===== RESULTS ====="
$Results.GetEnumerator() | ForEach-Object { Write-Host "$($_.Key): $($_.Value)" }
if ($Results.Values -match '^FAIL') { exit 1 }
