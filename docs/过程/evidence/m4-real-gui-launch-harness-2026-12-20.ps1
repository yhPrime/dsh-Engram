#requires -Version 7.0
<#
  M4 real desktop launch-only harness (sanitized, no CUA, no profile writes outside Root).
  Pairs with docs/过程/M4-真实GUI验证阻塞与可复跑记录-2026-12-20.md.
  It starts the installed Desktop executable with an isolated DSH_HOME AND Electron
  --user-data-dir, waits for the real host readiness line, records process roles,
  then closes only descendants of the PID it started. It does not open any window,
  send input, inspect the DOM, link/install a plugin, or use the production profile.
  -KeepRunning is only for a separately authorized interactive run; it writes the
  evidence and leaves this exact PID tree alive. Never use it in unattended CI.
  The raw stdout contains a one-time local UI token; only the redacted log is shown.
#>
param(
  [string]$Root = '',
  [string]$Exe = 'C:\Users\yh\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe',
  [switch]$KeepRunning
)
$ErrorActionPreference = 'Stop'
$base = 'D:\DSH-data\tmp'
if ([string]::IsNullOrWhiteSpace($Root)) { $Root = Join-Path $base ('m4-gui-repro-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
$Root = [IO.Path]::GetFullPath($Root)
if (-not $Root.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Root must be a new subdirectory of D:\DSH-data\tmp; refusing to touch any other location.' }
if (Test-Path -LiteralPath $Root) { throw ('Refusing an existing Root (no overwrite/cleanup of old evidence): ' + $Root) }
if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { throw ('Installed Desktop executable not found: ' + $Exe) }
if (-not (Test-Path -LiteralPath $base -PathType Container)) { throw ('Missing D-drive temporary base: ' + $base) }
$homeDir = Join-Path $Root 'home'
$agentsDir = Join-Path $homeDir 'agents'
$engramDir = Join-Path $Root 'engram'
$workDir = Join-Path $Root 'workspace'
$electronDir = Join-Path $Root 'electron'
$outDir = Join-Path $Root 'out'
New-Item -ItemType Directory -Path $outDir,$agentsDir,$engramDir,$workDir,$electronDir -Force | Out-Null
$env:TEMP = $base; $env:TMP = $base; $env:TMPDIR = $base
$env:DSH_HOME = $homeDir
$env:DSH_AGENTS_HOME = $agentsDir
$env:ENGRAM_DATA_DIR = $engramDir
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$startedAt = [DateTime]::UtcNow
$stdoutPath = Join-Path $outDir 'gui-stdout.log'
$stderrPath = Join-Path $outDir 'gui-stderr.log'
$argLine = '--user-data-dir="' + $electronDir + '"'
$main = Start-Process -FilePath $Exe -ArgumentList $argLine -WorkingDirectory $workDir -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath -PassThru
$mainId = [int]$main.Id
$mainId | Set-Content -LiteralPath (Join-Path $outDir 'gui-main.pid') -Encoding ascii
$ready = $false
$port = $null
$waitedSeconds = $null
$tree = @()
for ($i = 0; $i -lt 90; $i++) {
  Start-Sleep -Milliseconds 500
  $exeName = [IO.Path]::GetFileName($Exe).Replace("'", "''")
  $all = @(Get-CimInstance Win32_Process -Filter ("name='" + $exeName + "'"))
  $byParent = @{}
  foreach ($p in $all) { $pp = [int]$p.ParentProcessId; if (-not $byParent.ContainsKey($pp)) { $byParent[$pp] = [Collections.Generic.List[object]]::new() }; $byParent[$pp].Add($p) }
  $tree = [Collections.Generic.List[object]]::new()
  $queue = [Collections.Generic.Queue[int]]::new(); $queue.Enqueue($mainId); $seen = [Collections.Generic.HashSet[int]]::new(); [void]$seen.Add($mainId)
  while ($queue.Count -gt 0) {
    $cur = $queue.Dequeue()
    if ($byParent.ContainsKey($cur)) { foreach ($ch in $byParent[$cur]) { $cid = [int]$ch.ProcessId; if ($seen.Add($cid)) { $tree.Add($ch); $queue.Enqueue($cid) } } }
  }
  $mainAlive = @($all | Where-Object { [int]$_.ProcessId -eq $mainId }).Count -eq 1
  if (-not $mainAlive) { break }
  if (Test-Path -LiteralPath $stdoutPath) {
    $raw = Get-Content -LiteralPath $stdoutPath -Raw -ErrorAction SilentlyContinue
    if ($raw -and $raw -match 'dsh web: http://127\.0\.0\.1:(\d+)/\?token=') { $port = [int]$Matches[1]; $ready = $true; $waitedSeconds = [Math]::Round(([DateTime]::UtcNow - $startedAt).TotalSeconds, 2); break }
  }
}
$pidPath = Join-Path $outDir 'gui-main.pid'
$roles = @()
foreach ($p in $tree) {
  $cmd = [string]$p.CommandLine
  $role = if ($cmd -match '--type=([^ ]+)') { $Matches[1] } elseif ($cmd -match 'dsh-desktop-host') { 'dsh-desktop-host' } elseif ($cmd -match 'dsh-subprocess-local') { 'subagent-runtime' } else { 'other-descendant' }
  $roles += [ordered]@{ pid = [int]$p.ProcessId; parentPid = [int]$p.ParentProcessId; role = $role }
}
$profileDir = Join-Path $homeDir 'profiles\desktop'
$profileFiles = @()
if (Test-Path -LiteralPath $profileDir) { $profileFiles = @(Get-ChildItem -LiteralPath $profileDir -Force -File | Sort-Object Name | ForEach-Object { [ordered]@{ name = $_.Name; bytes = [int]$_.Length } }) }
$rawOut = if (Test-Path -LiteralPath $stdoutPath) { Get-Content -LiteralPath $stdoutPath -Raw -ErrorAction SilentlyContinue } else { '' }
if ($null -eq $rawOut) { $rawOut = '' }
$redactedOut = [regex]::Replace([string]$rawOut, '(token=)[^\s]+', '$1<redacted>')
$rawErr = if (Test-Path -LiteralPath $stderrPath) { Get-Content -LiteralPath $stderrPath -Raw -ErrorAction SilentlyContinue } else { '' }
if ($null -eq $rawErr) { $rawErr = '' }
$redactedErr = [regex]::Replace([string]$rawErr, '(token=)[^\s]+', '$1<redacted>')
Set-Content -LiteralPath (Join-Path $outDir 'gui-stdout.redacted.log') -Value $redactedOut -Encoding utf8NoBOM
Set-Content -LiteralPath (Join-Path $outDir 'gui-stderr.redacted.log') -Value $redactedErr -Encoding utf8NoBOM
$cleanup = [ordered]@{ attempted = $false; stoppedPids = @(); ownRemaining = @(); otherMainPidStillPresent = $null; otherMainPid = $null }
$otherMainsBefore = @($all | Where-Object { [int]$_.ParentProcessId -ne $mainId -and $tree.ProcessId -notcontains [int]$_.ProcessId -and ([string]$_.CommandLine -notmatch '--type=') -and ([string]$_.CommandLine -match [regex]::Escape($Exe)) } | ForEach-Object { [int]$_.ProcessId })
if (-not $KeepRunning) {
  $cleanup.attempted = $true
  foreach ($p in @($tree | Sort-Object @{Expression={[int]$_.ProcessId};Descending=$true})) {
    try { Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction Stop; $cleanup.stoppedPids += [int]$p.ProcessId } catch {}
  }
  try { Stop-Process -Id $mainId -Force -ErrorAction Stop; $cleanup.stoppedPids += $mainId } catch {}
  Start-Sleep -Milliseconds 1200
  $still = @(Get-CimInstance Win32_Process -Filter ("name='" + $exeName + "'"))
  $ownIds = @($mainId) + @($roles | ForEach-Object { [int]$_.pid })
  $cleanup.ownRemaining = @($still | Where-Object { $ownIds -contains [int]$_.ProcessId } | ForEach-Object { [int]$_.ProcessId })
  $foreignMains = @($still | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { [int]$_.ProcessId })
  foreach ($candidate in $otherMainsBefore) { if ($candidate -ne $mainId) { if ($null -eq $cleanup.otherMainPid) { $cleanup.otherMainPid = $candidate }; if ($foreignMains -contains $candidate) { $cleanup.otherMainPidStillPresent = $true } else { $cleanup.otherMainPidStillPresent = $false } } }
}
$evidence = [ordered]@{
  schema = 'm4-real-gui-launch-evidence-v1'
  sampledAtUtc = [DateTime]::UtcNow.ToString('o')
  launch = [ordered]@{ startedAtUtc = $startedAt.ToString('o'); method='Start-Process installed Desktop exe'; exe=$Exe; dshHome=$homeDir; dshAgentsHome=$agentsDir; engramDataDir=$engramDir; electronUserData=$electronDir; cwd=$workDir; mainPid=$mainId; electronRunAsNodeUnset=$true }
  readiness = [ordered]@{ hostReadyLineObserved=$ready; localHostPort=$port; waitedSeconds=$waitedSeconds; rawLogHasLocalToken=($redactedOut -match 'token=<redacted>'); rawLogPersistedOnlyInTemp=$true; pluginLinked=$false }
  processTree = @($roles | Sort-Object pid)
  profileInitialized = ($profileFiles.Count -gt 0)
  profileFiles = $profileFiles
  redactedStdout = $redactedOut
  redactedStderr = $redactedErr
  cleanup = $cleanup
  cua = [ordered]@{ usedForInteraction=$false; approvalGranted=$false; blocker='APP_ACCESS_TIMED_OUT: no user response to application approval (root attempt); delegated getApp reported APP_APPROVAL_UNAVAILABLE.' }
}
$jsonPath = Join-Path $outDir 'gui-launch-evidence.json'
$evidence | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $jsonPath -Encoding utf8NoBOM
Write-Output ('ROOT=' + $Root)
Write-Output ('MAIN_PID=' + $mainId)
Write-Output ('HOST_READY=' + $ready + ' PORT=' + $port + ' WAIT_S=' + $waitedSeconds)
Write-Output ('TREE_CHILDREN=' + $tree.Count + ' ROLES=' + ((@($roles | ForEach-Object { $_.role }) | Sort-Object -Unique) -join ','))
Write-Output ('PROFILE_INITIALIZED=' + ($profileFiles.Count -gt 0) + ' FILES=' + (($profileFiles | ForEach-Object { $_.name }) -join ','))
if ($KeepRunning) { Write-Output ('KEPT_RUNNING_OWN_PID_TREE=' + $mainId) } else { Write-Output ('OWN_REMAINING=' + @($cleanup.ownRemaining).Count + ' OTHER_MAIN_BEFORE=' + ($otherMainsBefore -join ',') + ' STILL_PRESENT=' + $cleanup.otherMainPidStillPresent + ' OTHER_MAIN_AFTER=' + $cleanup.otherMainPid) }
Write-Output ('EVIDENCE=' + $jsonPath)
