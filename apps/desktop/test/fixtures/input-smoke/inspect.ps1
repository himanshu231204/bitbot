# Test-only. Read only the uniquely named synthetic Notepad file, never a real document.
param([string]$ExpectedTitle)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, UIAutomationClientsideProviders
try {
    $providers = [UIAutomationClientsideProviders.UIAutomationClientSideProviders].Assembly.GetName()
    [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($providers)
} catch { }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class InputSmokeWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$hwnd = [InputSmokeWindow]::GetForegroundWindow()
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
if ($root.Current.Name -notlike "*$ExpectedTitle*") { throw 'Not the isolated fixture' }
$focus = [System.Windows.Automation.AutomationElement]::FocusedElement
if ($focus.Current.ProcessId -ne $root.Current.ProcessId -or $focus.Current.IsPassword) { throw 'Wrong focus' }
$pattern = $null
if ($focus.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
    $text = $pattern.Current.Value
} elseif ($focus.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
    $text = $pattern.DocumentRange.GetText(128)
} else { throw 'No synthetic text inspection pattern' }
@{ value = $text } | ConvertTo-Json -Compress
