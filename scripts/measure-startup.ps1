# SPDX-License-Identifier: AGPL-3.0-only
# Measures native Windows time-to-ready using the opt-in GITPAD_STARTUP_TRACE
# marks. It launches the real executable; it does not synthesize or shorten
# startup by hiding work. The control process is stopped only after the mark.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$VaultPath,
    [Parameter(Mandatory)][string]$WebViewProfile,
    [ValidateSet('editor','app')][string]$Target='editor',
    [ValidateRange(1,30)][int]$Runs=5,
    [ValidateRange(0,120)][int]$IdleSeconds=2,
    [switch]$FreshData,
    [string]$TemplateVault,
    [switch]$Warmup
)
$ErrorActionPreference='Stop'
$exe=(Resolve-Path -LiteralPath $Executable).Path
$output=[IO.Path]::GetFullPath($OutputDirectory)
$vault=[IO.Path]::GetFullPath($VaultPath)
$profile=[IO.Path]::GetFullPath($WebViewProfile)
$targetPhase=if($Target -eq 'editor'){'editor.ready'}else{'app.ready'}
if($output.StartsWith($vault+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Keep the output outside the test vault.'}
if($profile.StartsWith($vault+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Keep the WebView profile outside the test vault.'}
if(Get-Process GitPadPlus.App -ErrorAction SilentlyContinue){throw 'Close the existing GitPad+ process before measuring.'}
if(Test-Path -LiteralPath $output){throw 'Choose a fresh measurement directory.'}
New-Item -ItemType Directory -Path $output | Out-Null
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class GitPadWindowClose {
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
}
'@
function Remove-WithRetry([string]$path) {
    if(!(Test-Path -LiteralPath $path)){return}
    # WebView2 helper processes can outlive the host window briefly; waiting is
    # part of resetting state, not of the measured launch.
    for($attempt=0;$attempt -lt 40;$attempt++){
        try{Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction Stop;return}
        catch{Start-Sleep -Milliseconds 250}
    }
    Remove-Item -LiteralPath $path -Recurse -Force
}
function Stop-ProfileBrowsers {
    Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($profile,[StringComparison]::OrdinalIgnoreCase) -ge 0 } |
        ForEach-Object { try{Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop}catch{} }
}
function Reset-Vault {
    Remove-WithRetry $vault
    if($TemplateVault){
        $template=(Resolve-Path -LiteralPath $TemplateVault).Path
        Copy-Item -LiteralPath $template -Destination $vault -Recurse -Force
    }else{New-Item -ItemType Directory -Path $vault | Out-Null}
}
function Reset-Profile {
    Stop-ProfileBrowsers
    Remove-WithRetry $profile
}
function Invoke-Sample([int]$run,[string]$trace) {
    $anchor=[DateTimeOffset]::UtcNow
    $previousVault=$env:GITPAD_ACCEPTANCE_VAULT;$previousTrace=$env:GITPAD_STARTUP_TRACE;$previousProfile=$env:WEBVIEW2_USER_DATA_FOLDER
    try {
        $env:GITPAD_ACCEPTANCE_VAULT=$vault
        $env:GITPAD_STARTUP_TRACE=$trace
        $env:WEBVIEW2_USER_DATA_FOLDER=$profile
        $process=Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) -PassThru
    } finally {
        $env:GITPAD_ACCEPTANCE_VAULT=$previousVault;$env:GITPAD_STARTUP_TRACE=$previousTrace;$env:WEBVIEW2_USER_DATA_FOLDER=$previousProfile
    }
    $watch=[Diagnostics.Stopwatch]::StartNew()
    $mark=$null;$detected=$null
    while($watch.Elapsed.TotalSeconds -lt 180){
        if($process.HasExited){break}
        if(Test-Path -LiteralPath $trace){
            # Permit the native trace writer to append while we poll.
            # An incomplete last line is retried at the next poll.
            try{
                $stream=[IO.File]::Open($trace,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)
                try{
                    $reader=[IO.StreamReader]::new($stream)
                    try{$lines=$reader.ReadToEnd() -split "\r?\n"}finally{$reader.Dispose()}
                }finally{$stream.Dispose()}
            }catch{$lines=@()}
            foreach($line in $lines){
                if(!$line.Trim()){continue}
                try{$entry=$line|ConvertFrom-Json}catch{continue}
                if($entry.Phase -eq $targetPhase){$mark=$entry;break}
            }
        }
        if($mark){$detected=[DateTimeOffset]::UtcNow;break}
        Start-Sleep -Milliseconds 10
        $process.Refresh()
    }
    if(!$mark){
        if(!$process.HasExited){try{Stop-Process -Id $process.Id -Force}catch{}}
        throw "Run ${run}: $targetPhase was not reached. Preserve this output directory."
    }
    $forced=$false;$closed=$false
    if(!$process.HasExited){
        $process.Refresh()
        try{$closed=$process.CloseMainWindow()}catch{}
        if(!$process.WaitForExit(20000)){
            try{[GitPadWindowClose]::PostMessage($process.MainWindowHandle,0x10,[IntPtr]::Zero,[IntPtr]::Zero)|Out-Null}catch{}
            $null=$process.WaitForExit(10000)
        }
        if(!$process.HasExited){Stop-Process -Id $process.Id -Force;$forced=$true;$process.WaitForExit(10000)}
    }
    $entries=@()
    if(Test-Path -LiteralPath $trace){
        $entries=@([IO.File]::ReadAllLines($trace) | Where-Object {$_.Trim()} | ForEach-Object {try{$_|ConvertFrom-Json}catch{$null}} | Where-Object {$_})
    }
    function PhaseMark([string]$name){$entries | Where-Object Phase -eq $name | Select-Object -First 1}
    $appReady=PhaseMark 'app.ready'
    $editorReady=PhaseMark 'editor.ready'
    $wallFromMark=([DateTimeOffset]$mark.Utc - $anchor).TotalMilliseconds
    $wallFromDetection=($detected-$anchor).TotalMilliseconds
    $wall=if($wallFromMark -gt 0 -and $wallFromMark -lt 180000){$wallFromMark}else{$wallFromDetection}
    [ordered]@{
        run=$run
        target=$Target
        wallToTargetMs=[Math]::Round($wall,1)
        wallFromDetectionMs=[Math]::Round($wallFromDetection,1)
        inProcessTargetMs=[Math]::Round([double]$mark.ElapsedMs,1)
        observerLagMs=[Math]::Round($wallFromDetection-$wall,1)
        wallToAppReadyMs=if($appReady){[Math]::Round(($appReady.ElapsedMs),1)}else{$null}
        inProcessAppReadyMs=if($appReady){[Math]::Round([double]$appReady.ElapsedMs,1)}else{$null}
        inProcessEditorReadyMs=if($editorReady){[Math]::Round([double]$editorReady.ElapsedMs,1)}else{$null}
        pageCtorMs=[Math]::Round([double](PhaseMark 'page.ctor.start').ElapsedMs,1)
        vaultReadyMs=[Math]::Round([double](PhaseMark 'vault.ready').ElapsedMs,1)
        webViewCreatedMs=[Math]::Round([double](PhaseMark 'webview.created').ElapsedMs,1)
        windowCreatedMs=[Math]::Round([double](PhaseMark 'window.created').ElapsedMs,1)
        gracefulClose=$closed
        forcedExit=$forced
        trace=Split-Path -Leaf $trace
    }
}
function Get-Median([double[]]$values){
    $sorted=@($values|Sort-Object);$middle=[int][Math]::Floor($sorted.Count/2)
    if($sorted.Count%2 -eq 0){return ($sorted[$middle-1]+$sorted[$middle])/2}
    return $sorted[$middle]
}
$os=Get-CimInstance Win32_OperatingSystem
$cpu=Get-CimInstance Win32_Processor
[ordered]@{
    capturedAt=[DateTimeOffset]::UtcNow
    scenario=Split-Path -Leaf $output
    target=$Target
    runs=$Runs
    freshData=[bool]$FreshData
    idleSeconds=$IdleSeconds
    executableSha256=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
    executable=$exe
    osBuild=$os.BuildNumber
    freePhysicalKilobytes=$os.FreePhysicalMemory
    logicalProcessors=[Environment]::ProcessorCount
    processorLoadPercent=($cpu | Measure-Object -Property LoadPercentage -Average).Average
    webView2Runtime=(Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue).pv
    measurementScope='Wall clock from immediately before CreateProcess to the native startup mark written after the first editor accepts input (or app.ready for an empty library). Not a post-reboot cold-start measurement; OS file cache and WebView2 startup services are not dropped.'
}|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $output 'environment.json') -Encoding utf8
if($FreshData){Reset-Vault;Reset-Profile}else{
    if(!(Test-Path -LiteralPath $vault)){Reset-Vault}
}
if($Warmup -and !$FreshData){
    Write-Host 'Discarded warm-up launch…'
    $null=Invoke-Sample 0 (Join-Path $output 'warmup-trace.jsonl')
}
$samples=@()
foreach($run in 1..$Runs){
    if($FreshData){Reset-Vault;Reset-Profile}
    if($IdleSeconds -gt 0 -and $run -gt 1){Start-Sleep -Seconds $IdleSeconds}
    $trace=Join-Path $output "trace-$run.jsonl"
    $sample=Invoke-Sample $run $trace
    Write-Host ("Run {0}: {1:N1} ms to {2}" -f $run,$sample.wallToTargetMs,$targetPhase)
    $samples+=$sample
    $samples|ConvertTo-Json -Depth 4|Set-Content -LiteralPath (Join-Path $output 'samples.json') -Encoding utf8
}
$walls=[double[]]@($samples.wallToTargetMs)
$inProcess=[double[]]@($samples.inProcessTargetMs)
$sorted=@($walls|Sort-Object)
$p90=$sorted[[int][Math]::Ceiling($sorted.Count*0.9)-1]
[ordered]@{
    scenario=Split-Path -Leaf $output
    target=$Target
    runs=$Runs
    medianWallMs=[Math]::Round((Get-Median $walls),1)
    minimumWallMs=$sorted[0]
    p90WallMs=$p90
    maximumWallMs=$sorted[-1]
    medianInProcessMs=[Math]::Round((Get-Median $inProcess),1)
    samples=@($samples|ForEach-Object{$_.wallToTargetMs})
    scope='See environment.json. Single host, sequential runs; no synthetic early window and no cache dropping.'
}|ConvertTo-Json -Depth 3|Set-Content -LiteralPath (Join-Path $output 'distribution.json') -Encoding utf8
Get-Content -LiteralPath (Join-Path $output 'distribution.json')
