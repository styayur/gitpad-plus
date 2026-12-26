# SPDX-License-Identifier: AGPL-3.0-only
param([Parameter(Mandatory)][int] $HostProcessId, [Parameter(Mandatory)][string] $Profile)
$ErrorActionPreference='Stop'
$owned = @(Get-CimInstance Win32_Process -Filter "ProcessId=$HostProcessId OR Name='msedgewebview2.exe'" |
    Where-Object { $_.ProcessId -eq $HostProcessId -or ($_.CommandLine -and $_.CommandLine.IndexOf($Profile,[StringComparison]::OrdinalIgnoreCase) -ge 0) })
if ($HostProcessId -notin $owned.ProcessId) { throw "Native host exited during sampling" }
$gpu = $null
try {
    $gpu = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction Stop |
        Where-Object { $_.Name -match '^pid_([0-9]+)_' -and [int]$Matches[1] -in $owned.ProcessId } |
        ForEach-Object { [pscustomobject]@{ engine=$_.Name; percent=$_.UtilizationPercentage } })
} catch { $gpu = $null }
[pscustomobject]@{
    utc=[DateTimeOffset]::UtcNow
    gpuEngines=$gpu
    processes=@($owned | ForEach-Object {
        [pscustomobject]@{
            role=if($_.ProcessId -eq $HostProcessId){'host'}else{'WebView2'}
            pid=$_.ProcessId
            cpuMs=([long]$_.KernelModeTime+[long]$_.UserModeTime)/10000
            workingSet=[long]$_.WorkingSetSize
            privateBytes=[long]$_.PrivatePageCount
            ioRead=[long]$_.ReadTransferCount
            ioWrite=[long]$_.WriteTransferCount
        }
    })
} | ConvertTo-Json -Depth 5 -Compress
