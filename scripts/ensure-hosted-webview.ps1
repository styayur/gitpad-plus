# SPDX-License-Identifier: AGPL-3.0-only
# Provision WebView2 only for a disposable hosted migration job.
$ErrorActionPreference='Stop'
if($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
   $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or !$IsWindows){
    throw 'This bootstrap is restricted to a dispatched GitHub-hosted Windows job'
}
function Get-InstalledWebViewVersion {
    $product='Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach($key in @("HKLM:\Software\WOW6432Node\$product","HKCU:\Software\$product")){
        $pv=Get-ItemPropertyValue -LiteralPath $key -Name pv -ErrorAction SilentlyContinue
        if($pv -and [version]$pv -gt [version]'0.0.0.0'){return $pv}
    }
}
$before=Get-InstalledWebViewVersion
if(!$before){
    Write-Host 'WebView2 Runtime missing. Provisioning Microsoft Evergreen on this runner.'
    $setup=Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebview2Setup.exe'
    curl.exe --disable --fail --location --proto '=https' --proto-redir '=https' --retry 2 --max-time 120 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -o $setup
    if($LASTEXITCODE){throw 'WebView2 bootstrapper download failed'}
    $signature=Get-AuthenticodeSignature -LiteralPath $setup
    if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'Microsoft Corporation'){
        throw 'WebView2 bootstrapper publisher or signature mismatch'
    }
    Write-Host "Verified Microsoft bootstrapper SHA-256 $((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash)"
    $job=Start-Process -FilePath $setup -ArgumentList '/silent','/install' -WindowStyle Hidden -Wait -PassThru
    if($job.ExitCode){throw "WebView2 bootstrapper exit $($job.ExitCode)"}
}
$version=Get-InstalledWebViewVersion
if(!$version){throw 'WebView2 Runtime dependency still missing'}
Write-Host "Installed WebView2 Runtime $version"
