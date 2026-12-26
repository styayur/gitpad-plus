# SPDX-License-Identifier: AGPL-3.0-only
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Apply','Clear')][string]$Action,
    [Parameter(Mandatory)][ValidateRange(1024,65535)][int]$Port,
    [Parameter(Mandatory)][string]$TestProfile
)
$ErrorActionPreference='Stop'
if(!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
   $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch' -or $env:GITPAD_HOSTED_QUALIFICATION -ne '1'){
    throw 'Only the dedicated GitHub-hosted Windows qualification job may configure its test WebView'
}
$root=Join-Path $env:RUNNER_TEMP 'gitpad-windows-native'
$allowed=@('alpha2-webview-profile','upgrade-webview-profile','webview-profile') |
    ForEach-Object { [IO.Path]::GetFullPath((Join-Path $root $_)) }
if($TestProfile -notin $allowed){throw 'Unexpected WebView test profile'}
# Elevated runners ignore environment overrides. Scope to the one unpackaged
# test executable on this disposable VM. Never replace an existing policy.
$app='GitPadPlus.App.exe'
$settings=[ordered]@{
    UserDataFolder=$TestProfile
    AdditionalBrowserArguments="--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
}
$base='SOFTWARE\Policies\Microsoft\Edge\WebView2'
$keys=@{}
$created=@()
try {
    foreach($name in $settings.Keys){
        $key=[Microsoft.Win32.Registry]::LocalMachine.CreateSubKey("$base\$name")
        $keys[$name]=$key
        if($Action -eq 'Apply' -and ($app -in $key.GetValueNames() -or '*' -in $key.GetValueNames())){
            throw "Existing $name policy. Refusing to change it."
        }
        if($Action -eq 'Clear' -and $key.GetValue($app) -cne $settings[$name]){
            throw "Unexpected $name value. Refusing to remove it."
        }
    }
    foreach($name in $settings.Keys){
        if($Action -eq 'Apply'){
            $keys[$name].SetValue($app,$settings[$name],[Microsoft.Win32.RegistryValueKind]::String)
            $created+=$name
        } else {
            $keys[$name].DeleteValue($app)
        }
    }
    Write-Host "$Action scoped WebView test settings for $app"
} catch {
    foreach($name in $created){
        if($keys[$name].GetValue($app) -ceq $settings[$name]){$keys[$name].DeleteValue($app)}
    }
    throw
} finally {
    foreach($key in $keys.Values){$key.Dispose()}
}
