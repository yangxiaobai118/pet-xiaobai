# 对一个进程树做 CPU / 内存采样（不负责拉起进程，避免与启动逻辑耦合）。
#
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File docs/audit/sample-tree.ps1 -RootPid 1234 -Seconds 45
#
# 口径：
#   空闲 CPU = 采样窗口内进程树 TotalProcessorTime 增量 / 墙钟时间 / 核数，即「占单核百分比」。
#   常驻内存 = 窗口内进程树 WorkingSet64 之和的峰值。
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][int]$RootPid,
  [int]$Seconds = 45
)

$ErrorActionPreference = 'Stop'

function Get-TreeIds {
  param([int]$Root)
  $all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)
  $set = New-Object 'System.Collections.Generic.HashSet[int]'
  [void]$set.Add($Root)
  $grew = $true
  while ($grew) {
    $grew = $false
    foreach ($row in $all) {
      if ($set.Contains([int]$row.ParentProcessId) -and -not $set.Contains([int]$row.ProcessId)) {
        [void]$set.Add([int]$row.ProcessId)
        $grew = $true
      }
    }
  }
  return $set
}

function Get-LiveProcesses {
  param([int]$Root)
  $list = @()
  foreach ($id in (Get-TreeIds -Root $Root)) {
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($proc) { $list += $proc }
  }
  return $list
}

$cores = [Environment]::ProcessorCount
$live0 = Get-LiveProcesses -Root $RootPid
if ($live0.Count -eq 0) { Write-Output "ERROR root pid $RootPid not found"; exit 1 }

$cpu0 = 0.0
foreach ($p in $live0) { try { $cpu0 += $p.TotalProcessorTime.TotalSeconds } catch { } }

$t0 = Get-Date
$peakBytes = 0.0
$peakCount = 0
for ($i = 0; $i -lt $Seconds; $i++) {
  Start-Sleep -Seconds 1
  $live = Get-LiveProcesses -Root $RootPid
  $ws = 0.0
  foreach ($p in $live) { try { $ws += $p.WorkingSet64 } catch { } }
  if ($ws -gt $peakBytes) { $peakBytes = $ws; $peakCount = $live.Count }
}
$t1 = Get-Date

$cpu1 = 0.0
$final = Get-LiveProcesses -Root $RootPid
foreach ($p in $final) { try { $cpu1 += $p.TotalProcessorTime.TotalSeconds } catch { } }
$wall = ($t1 - $t0).TotalSeconds
$cpuPct = if ($wall -gt 0) { (($cpu1 - $cpu0) / $wall / $cores) * 100 } else { 0 }

Write-Output ("window_sec={0} cores={1} procs={2}" -f [math]::Round($wall, 1), $cores, $peakCount)
Write-Output ("idle_cpu_pct={0}" -f [math]::Round($cpuPct, 2))
Write-Output ("peak_rss_mb={0}" -f [math]::Round($peakBytes / 1MB, 1))
