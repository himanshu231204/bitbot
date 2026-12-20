# Fixed click host. Reads one JSON request on stdin and takes no arguments.
# It presses only the control main resolved: same foreground window, same
# process, same UI Automation runtime id, name and type. Answers with a fixed
# result and never native error text.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'
$semanticRequested = $false
$attempted = $false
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
public static class BitBotInput {
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
        public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Explicit)] public struct INPUT {
        [FieldOffset(0)] public uint type;
        [FieldOffset(8)] public MOUSEINPUT mi;
    }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
    public static bool Click() {
        INPUT[] inputs = new INPUT[2];
        inputs[0].type = 0; inputs[0].mi.dwFlags = 0x0002; // left down
        inputs[1].type = 0; inputs[1].mi.dwFlags = 0x0004; // left up
        return SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT))) == 2;
    }
}
'@
    # Physical pixels everywhere, matching UI Automation's bounding rectangles.
    [void][BitBotInput]::SetProcessDpiAwarenessContext([IntPtr](-4))
    # Node writes UTF-8; the console code page may not be, so read the raw stream.
    $stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), (New-Object System.Text.UTF8Encoding($false)))
    $request = $stdin.ReadToEnd() | ConvertFrom-Json
    $semanticRequested = $null -ne $request.PSObject.Properties['semantic']
    if ($semanticRequested) {
        $semantic = $request.semantic
        if (@($request.PSObject.Properties).Count -ne 7 -or $null -eq $semantic -or
            @($semantic.PSObject.Properties).Count -ne 2 -or $semantic.before -isnot [string] -or $semantic.desired -isnot [string]) { throw 'Invalid' }
        $transition = "$($semantic.before):$($semantic.desired)"
        if ($transition -cnotin @('checked:unchecked','unchecked:checked','unselected:selected','expanded:collapsed','collapsed:expanded')) { throw 'Invalid' }
    }
    # The reader's normalisation, so the same control compares equal here.
    function Get-Label($value) {
        if ($null -eq $value) { return '' }
        return ([string]$value -replace '[\x00-\x1f\x7f]', ' ').Trim()
    }
    $types = @('Button', 'CheckBox', 'ComboBox', 'Hyperlink', 'MenuItem', 'RadioButton', 'TabItem', 'ListItem', 'TreeItem', 'Slider', 'SplitButton', 'ToolBar')
    $move = $request.move
    if (-not ($request.windowId -is [string] -and $request.windowId -match '^[1-9]\d{0,19}$') -or
        -not ($request.processId -is [int] -or $request.processId -is [long]) -or $request.processId -le 0 -or
        -not ($request.runtimeId -is [string] -and $request.runtimeId.Length -le 200 -and $request.runtimeId -match '^-?\d+(\.-?\d+)*$') -or
        -not ($request.name -is [string]) -or $request.name.Length -lt 1 -or $request.name.Length -gt 120 -or
        $types -notcontains $request.type -or $null -eq $move -or
        $move.minMs -lt 0 -or $move.maxMs -gt 2000 -or $move.minMs -gt $move.maxMs -or $move.pxPerMs -le 0) { throw 'Invalid' }

    $hwnd = [IntPtr][long]$request.windowId
    function Test-Front {
        if ([BitBotInput]::GetForegroundWindow() -ne $hwnd) { return $false }
        [uint32]$owner = 0
        [void][BitBotInput]::GetWindowThreadProcessId($hwnd, [ref]$owner)
        return $owner -eq [uint32]$request.processId
    }
    if (-not (Test-Front)) { throw 'Focus' }

    # Find the control by runtime id within the same bounded walk the reader uses.
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $stack = New-Object 'System.Collections.Generic.Stack[object]'
    $child = $walker.GetFirstChild($root)
    if ($null -ne $child) { $stack.Push(@{ element = $child; depth = 1 }) }
    $found = $null
    $visited = 0
    while ($stack.Count -gt 0 -and $visited -lt 400 -and $null -eq $found) {
        $entry = $stack.Pop()
        $visited++
        try {
            $sibling = $walker.GetNextSibling($entry.element)
            if ($null -ne $sibling) { $stack.Push(@{ element = $sibling; depth = $entry.depth }) }
            if ($semanticRequested) {
                $candidate = $entry.element.Current
                $candidateType = $candidate.ControlType.ProgrammaticName -replace '^ControlType\.', ''
                if ($candidate.IsPassword -or $candidateType -cin @('Edit','Document')) { continue }
            }
            if (($entry.element.GetRuntimeId() -join '.') -eq $request.runtimeId) { $found = $entry.element; break }
            if ($entry.depth -lt 12) {
                $descendant = $walker.GetFirstChild($entry.element)
                if ($null -ne $descendant) { $stack.Push(@{ element = $descendant; depth = $entry.depth + 1 }) }
            }
        } catch { continue }
    }
    if ($null -eq $found) { throw 'Target' }
    $current = $found.Current
    $type = $current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    if ($current.IsPassword -or $current.IsOffscreen -or $type -ne $request.type -or (Get-Label $current.Name) -ne $request.name) { throw 'Target' }
    # Semantic requests use only the fixed, state-aware UIA patterns. No cursor or raw input fallback.
    if ($semanticRequested) {
        if ($current.ProcessId -ne [uint32]$request.processId -or -not $current.IsEnabled) { throw 'Target' }
        $state = Get-BitBotControlState $found $type
        if ($null -eq $state -or $state.state -cne $semantic.before) { throw 'State' }
        $now = $found.Current
        if (-not (Test-Front) -or $now.ProcessId -ne [uint32]$request.processId -or
            $now.IsPassword -or $now.IsOffscreen -or -not $now.IsEnabled -or
            ($found.GetRuntimeId() -join '.') -cne $request.runtimeId -or
            ($now.ControlType.ProgrammaticName -replace '^ControlType\.', '') -cne $request.type -or
            (Get-Label $now.Name) -cne $request.name) { throw 'Target' }
        $state = Get-BitBotControlState $found $type
        if ($null -eq $state -or $state.state -cne $semantic.before -or -not (Test-Front)) { throw 'State' }
        $attempted = $true
        switch -CaseSensitive ($semantic.desired) {
            # Toggle once only; UIA providers can cycle through Indeterminate.
            'checked' { $state.pattern.Toggle() }
            'unchecked' { $state.pattern.Toggle() }
            'selected' {
                if ($state.multiple) { $state.pattern.AddToSelection() }
                else { $state.pattern.Select() }
            }
            'expanded' { $state.pattern.Expand() }
            'collapsed' { $state.pattern.Collapse() }
            default { throw 'Invalid' }
        }
        '{"ok":true,"method":"semantic"}'
        return
    }
    $rect = $current.BoundingRectangle
    if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { throw 'Target' }
    $endX = [int][Math]::Round($rect.X + $rect.Width / 2)
    $endY = [int][Math]::Round($rect.Y + $rect.Height / 2)

    # A gentle curve: a quadratic Bezier whose control point sits 15% of the
    # distance off the straight line, eased in and out.
    $start = New-Object BitBotInput+POINT
    [void][BitBotInput]::GetCursorPos([ref]$start)
    $dx = $endX - $start.X
    $dy = $endY - $start.Y
    $distance = [Math]::Sqrt($dx * $dx + $dy * $dy)
    $duration = [Math]::Min($move.maxMs, [Math]::Max($move.minMs, $distance / $move.pxPerMs))
    $controlX = ($start.X + $endX) / 2 - $dy * 0.15
    $controlY = ($start.Y + $endY) / 2 + $dx * 0.15
    $steps = [Math]::Max(1, [int][Math]::Round($duration / 10))
    for ($i = 1; $i -le $steps; $i++) {
        $t = $i / $steps
        $e = if ($t -lt 0.5) { 2 * $t * $t } else { 1 - [Math]::Pow(-2 * $t + 2, 2) / 2 }
        $u = 1 - $e
        $x = $u * $u * $start.X + 2 * $u * $e * $controlX + $e * $e * $endX
        $y = $u * $u * $start.Y + 2 * $u * $e * $controlY + $e * $e * $endY
        [void][BitBotInput]::SetCursorPos([int][Math]::Round($x), [int][Math]::Round($y))
        Start-Sleep -Milliseconds 10
    }
    [void][BitBotInput]::SetCursorPos($endX, $endY)

    # Re-check right before pressing: the window and control must not have moved
    # or changed into something else during the move.
    if (-not (Test-Front)) { throw 'Focus' }
    $now = $found.Current
    $nowType = $now.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    if ($now.IsPassword -or $now.IsOffscreen -or $nowType -ne $request.type -or
        (Get-Label $now.Name) -ne $request.name) { throw 'Target' }
    $after = $now.BoundingRectangle
    if ($after.IsEmpty -or $endX -lt $after.X -or $endX -gt $after.X + $after.Width -or
        $endY -lt $after.Y -or $endY -gt $after.Y + $after.Height) { throw 'Target' }

    $pattern = $null
    if ($found.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        $pattern.Invoke()
        '{"ok":true,"method":"invoke"}'
    } else {
        # A raw click lands on whatever is at the point, so it must be the target
        # (or a part of it, such as its text), never a control covering it.
        $hit = [System.Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point($endX, $endY)))
        $ours = $false
        for ($level = 0; $level -lt 6 -and $null -ne $hit; $level++) {
            if (($hit.GetRuntimeId() -join '.') -eq $request.runtimeId) { $ours = $true; break }
            $hit = $walker.GetParent($hit)
        }
        if (-not $ours) { throw 'Target' }
        if ([BitBotInput]::Click()) { '{"ok":true,"method":"mouse"}' } else { throw 'Input' }
    }
} catch {
    if ($semanticRequested -and -not $attempted) { '{"ok":false,"blocked":true}' }
    else { '{"ok":false}' }
}
