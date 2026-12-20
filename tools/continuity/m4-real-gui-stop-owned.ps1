#Requires -Version 7
<#
Stop ONLY a verified owned isolated M4 GUI process tree.
Never matches system processes by command line; only descendants of -MainPid.
Use -DryRun first. Does not delete Root data or touch credentials.
Example: pwsh -File tools/continuity/m4-real-gui-stop-owned.ps1 -Root D:\DSH-data\tmp\m4-gui-operated-20261220 -MainPid 17556 -DryRun
#>
param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$MainPid,[switch]$DryRun)
$ErrorActionPreference='Stop'
$full=[System.IO.Path]::GetFullPath($Root).TrimEnd('\')
if($full -notmatch '^[A-Za-z]:\\DSH-data\\tmp\\m4-gui-[^\\]+$'){throw 'Refusing root outside D:/DSH-data/tmp/m4-gui-*'}
$all=Get-CimInstance Win32_Process
$main=@($all | Where-Object { $_.ProcessId -eq $MainPid })
if($main.Count -ne 1){throw ('Verified owned main PID not running: '+$MainPid)}
$expected='--user-data-dir="'+$full+'\electron"'
if(-not ([string]$main[0].CommandLine).Contains($expected)){throw 'Main PID does not belong to this isolated --user-data-dir; refusing'}
if($main[0].Name -ne 'DeepSeek Harness.exe'){throw 'Unexpected main executable; refusing'}
$nodes=@([pscustomobject]@{Pid=$MainPid;Depth=0})
for($i=0;$i -lt $nodes.Count;$i++){ $p=$nodes[$i].Pid; foreach($c in @($all | Where-Object { $_.ParentProcessId -eq $p })){ $cid=[int]$c.ProcessId; $known=@($nodes | ForEach-Object { $_.Pid }); if($known -notcontains $cid){ $nodes+=@([pscustomobject]@{Pid=$cid;Depth=([int]$nodes[$i].Depth+1)}) } } }
$ordered=@($nodes | Sort-Object Depth -Descending)
foreach($n in $ordered){ $proc=Get-Process -Id $n.Pid -ErrorAction SilentlyContinue; if($proc){ Write-Output ('TREE pid='+$n.Pid+' depth='+$n.Depth+' name='+$proc.ProcessName) } }
if($DryRun){ Write-Output 'DRY_RUN: no process stopped'; exit 0 }
foreach($n in $ordered){ Stop-Process -Id $n.Pid -Force -ErrorAction SilentlyContinue; Write-Output ('stopped '+$n.Pid) }
Start-Sleep -Seconds 3
$alive=@(); foreach($n in $ordered){ if(Get-Process -Id $n.Pid -ErrorAction SilentlyContinue){ $alive+=@($n.Pid) } }
Write-Output ('OWN_REMAINING='+($alive -join ','))
if($alive.Count -gt 0){ exit 1 }