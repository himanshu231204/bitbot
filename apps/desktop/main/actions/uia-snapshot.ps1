# Fixed read-only foreground UIA host. No user/model-controlled arguments or writes.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'
try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    . (Join-Path $PSScriptRoot "uia-control-state.ps1")
    # PowerShell does not load the client-side providers that describe Win32
    # and Windows Forms controls; without them a button reads as a Pane.
    # In Windows PowerShell 5.1 the first registration often throws and the
    # second succeeds (microsoft/Windows-Containers#47). Without providers,
    # controls that speak UI Automation themselves still read, so carry on.
    Add-Type -AssemblyName UIAutomationClientsideProviders
    $bitbotProviders = [UIAutomationClientsideProviders.UIAutomationClientSideProviders].Assembly.GetName()
    foreach ($bitbotTry in 1..2) {
        try {
            [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($bitbotProviders)
            break
        } catch { }
    }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BitBotForeground {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint command);
}
'@
    function Get-Rect($rect) {
        if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0 -or
            [double]::IsInfinity($rect.Width) -or [double]::IsInfinity($rect.Height) -or
            [double]::IsNaN($rect.X) -or [double]::IsNaN($rect.Y)) { return $null }
        return @{ x = $rect.X; y = $rect.Y; width = $rect.Width; height = $rect.Height }
    }
    $hwnd = [BitBotForeground]::GetForegroundWindow()
    if ($hwnd -eq [IntPtr]::Zero) { throw 'Unavailable' }
    [uint32]$processId = 0
    [void][BitBotForeground]::GetWindowThreadProcessId($hwnd, [ref]$processId)
    # The process name is only for the on-device action log; reading works without it.
    $processName = ''
    try { $processName = [System.Diagnostics.Process]::GetProcessById([int]$processId).ProcessName } catch { }
    $dpi = [BitBotForeground]::GetDpiForWindow($hwnd)
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $windowBounds = Get-Rect $root.Current.BoundingRectangle
    if (-not $windowBounds -or $processId -eq 0 -or $dpi -eq 0) { throw 'Unavailable' }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $types = @('Button', 'CheckBox', 'ComboBox', 'Hyperlink', 'MenuItem', 'RadioButton', 'TabItem', 'ListItem', 'TreeItem', 'Slider', 'SplitButton', 'ToolBar')
    # What a dialog says, so main can tell what its OK or Yes agrees to. Main
    # never logs it or sends it on. A window that another one owns (GW_OWNER) or
    # of the system dialog class is a dialog; so is a window inside this one, but
    # then the rest of the page is not read, so its text counts as incomplete.
    $isDialog = $root.Current.ClassName -ceq '#32770' -or [BitBotForeground]::GetWindow($hwnd, 4) -ne [IntPtr]::Zero
    $dialogComplete = $isDialog
    $dialogText = New-Object 'System.Collections.Generic.List[string]'
    $stack = New-Object 'System.Collections.Generic.Stack[object]'
    $child = $walker.GetFirstChild($root)
    if ($null -ne $child) { $stack.Push(@{ element = $child; depth = 1; dialog = $isDialog }) }
    $controls = New-Object 'System.Collections.Generic.List[object]'
    $visited = 0
    while ($stack.Count -gt 0 -and $visited -lt 400 -and $controls.Count -lt 80) {
        $entry = $stack.Pop()
        $element = $entry.element
        $depth = $entry.depth
        $visited++
        # A stale element can disappear during enumeration. Never reuse its identity.
        try {
            $sibling = $walker.GetNextSibling($element)
            if ($null -ne $sibling) { $stack.Push(@{ element = $sibling; depth = $depth; dialog = $entry.dialog }) }
            $current = $element.Current
            $type = $current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
            # Skip the entire password/edit subtree; never read ValuePattern or editable names.
            if ($current.IsPassword -or $type -eq 'Edit' -or $type -eq 'Document') { $dialogComplete = $false; continue }
            # The text inside a button or list item is that control's name, not the question.
            $inDialog = ($entry.dialog -or $type -eq 'Window') -and $types -notcontains $type
            $descendant = $walker.GetFirstChild($element)
            if ($null -ne $descendant) {
                if ($depth -lt 12) { $stack.Push(@{ element = $descendant; depth = $depth + 1; dialog = $inDialog }) }
                else { $dialogComplete = $false }
            }
            if ($inDialog -and ($type -eq 'Text' -or $type -eq 'Window')) {
                $part = [string]$current.Name
                if ($current.IsOffscreen -or $part.Length -gt 499 -or $dialogText.Count -ge 40) { $dialogComplete = $false }
                if ($part.Trim() -and $dialogText.Count -lt 40) { $dialogText.Add($part.Substring(0, [Math]::Min(499, $part.Length))) }
            }
            if ($current.IsOffscreen -or $types -notcontains $type) { continue }
            $rect = Get-Rect $current.BoundingRectangle
            if (-not $rect) { continue }
            $name = $current.Name
            if ([string]::IsNullOrWhiteSpace($name)) { continue }
            $name = $name.Substring(0, [Math]::Min(120, $name.Length))
            $identity = $element.GetRuntimeId() -join '.'
            if ([string]::IsNullOrWhiteSpace($identity)) { continue }
            $entryControl = @{ runtimeId = $identity; name = $name; type = $type; sensitive = $false; bounds = $rect }
            if ($current.ProcessId -eq $processId) {
                try {
                    $semanticState = Get-BitBotControlState $element $type
                    if ($null -ne $semanticState) { $entryControl.state = $semanticState.state }
                } catch { }
            }
            $controls.Add($entryControl)
        } catch { $dialogComplete = $false; continue }
    }
    if ($stack.Count -gt 0) { $dialogComplete = $false }
    $dialog = $null
    if ($isDialog -or $dialogText.Count -gt 0) {
        $title = [string]$root.Current.Name
        $dialog = @{ title = $title.Substring(0, [Math]::Min(499, $title.Length)); text = @($dialogText.ToArray()); complete = $dialogComplete }
    }
    # Reject focus/window geometry changes while traversing instead of publishing mixed state.
    [uint32]$finalPid = 0
    [void][BitBotForeground]::GetWindowThreadProcessId($hwnd, [ref]$finalPid)
    $finalBounds = Get-Rect $root.Current.BoundingRectangle
    if ([BitBotForeground]::GetForegroundWindow() -ne $hwnd -or $finalPid -ne $processId -or
        [BitBotForeground]::GetDpiForWindow($hwnd) -ne $dpi -or -not $finalBounds -or
        $windowBounds.x -ne $finalBounds.x -or $windowBounds.y -ne $finalBounds.y -or
        $windowBounds.width -ne $finalBounds.width -or $windowBounds.height -ne $finalBounds.height) { throw 'Unavailable' }
    $focusedInput = $null
    $policy = Join-Path $PSScriptRoot 'uia-input-policy.ps1'
    if (Test-Path -LiteralPath $policy) {
        . $policy
        $focusedInput = Get-BitBotFocusedInput $hwnd $processId
    }
    [uint32]$focusPid = 0
    [void][BitBotForeground]::GetWindowThreadProcessId($hwnd, [ref]$focusPid)
    if ([BitBotForeground]::GetForegroundWindow() -ne $hwnd -or $focusPid -ne $processId) { throw 'Unavailable' }
    @{ windowId = $hwnd.ToInt64().ToString(); processId = $processId; processName = $processName; dpi = $dpi; bounds = $windowBounds; controls = @($controls.ToArray()); focusedInput = $focusedInput; dialog = $dialog } | ConvertTo-Json -Depth 5 -Compress
} catch {
    # Fixed failure only, never emit native exception text or private observation data.
    'null'
}
