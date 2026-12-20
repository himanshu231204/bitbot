# Shared foreground-input eligibility policy, used by both fixed UIA hosts.
# No control name, value, document text or process path leaves this function.
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
function Get-BitBotFocusedInput([IntPtr]$hwnd, [uint32]$owner) {
    try {
        $process = Get-Process -Id $owner -ErrorAction Stop
        $image = $process.MainModule.FileName
        # Only the real Windows Notepad installation is eligible. An arbitrary
        # process named notepad.exe is not enough.
        $system = [Environment]::GetFolderPath('System')
        $windows = [Environment]::GetFolderPath('Windows')
        $programFiles = [Environment]::GetFolderPath('ProgramFiles')
        $packagedRoot = Join-Path $programFiles 'WindowsApps'
        $packagePattern = '^' + [regex]::Escape($packagedRoot) + '\\Microsoft\.WindowsNotepad_[^\\]+\\(?:Notepad\\)?notepad\.exe$'
        if ($image -ine (Join-Path $system 'notepad.exe') -and
            $image -ine (Join-Path $windows 'notepad.exe') -and
            $image -notmatch $packagePattern) { return $null }
        $focus = [System.Windows.Automation.AutomationElement]::FocusedElement
        if ($null -eq $focus) { return $null }
        $current = $focus.Current
        $type = $current.ControlType.ProgrammaticName
        if ($current.ProcessId -ne $owner -or $current.IsPassword -or
            -not $current.IsEnabled -or -not $current.HasKeyboardFocus -or
            $current.IsOffscreen -or $type -notin @('ControlType.Edit', 'ControlType.Document')) { return $null }

        # Prove the focused control belongs to the actual foreground window.
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
        # A writable search box, file dialog or tab rename is not the document
        # editor. Require the known classic or modern Notepad document identity.
        if ($root.Current.ClassName -cne 'Notepad') { return $null }
        $classicEditor = $current.ClassName -ceq 'Edit' -and $current.AutomationId -ceq '15'
        $modernEditor = $current.ClassName -ceq 'RichEditD2DPT' -and
            $current.AutomationId -cin @('RichEditD2DPT', 'TextEditor')
        if (-not ($classicEditor -or $modernEditor)) { return $null }
        $rootId = $root.GetRuntimeId() -join '.'
        if ([string]::IsNullOrEmpty($rootId)) { return $null }
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        $node = $focus
        $inside = $false
        for ($i = 0; $null -ne $node -and $i -lt 32; $i++) {
            if ($node.Current.IsPassword) { return $null }
            if (($node.GetRuntimeId() -join '.') -eq $rootId) { $inside = $true; break }
            $node = $walker.GetParent($node)
        }
        if (-not $inside) { return $null }
        # Inspect only writability, not the value. Unknown support is denied.
        $pattern = $null
        if ($focus.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
            if ($pattern.Current.IsReadOnly) { return $null }
        } elseif ($focus.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
            $readOnly = $pattern.DocumentRange.GetAttributeValue([System.Windows.Automation.TextPattern]::IsReadOnlyAttribute)
            if ($readOnly -isnot [bool] -or $readOnly) { return $null }
        } else { return $null }
        $runtimeId = $focus.GetRuntimeId() -join '.'
        if ($runtimeId -notmatch '^-?\d+(\.-?\d+)*$' -or $runtimeId.Length -gt 200) { return $null }
        return @{ eligible = $true; runtimeId = $runtimeId }
    } catch { return $null }
}
