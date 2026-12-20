# Shared, fixed UIA state observation. No editable text or ValuePattern access.
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
function Get-BitBotControlState($element, [string]$type) {
    $current = $element.Current
    if ($current.IsPassword -or $current.IsOffscreen -or -not $current.IsEnabled) { return $null }
    $pattern = $null
    if ($type -ceq 'CheckBox' -and $element.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
        $state = [string]$pattern.Current.ToggleState
        if ($state -ceq 'On') { return @{ state = 'checked'; pattern = $pattern } }
        if ($state -ceq 'Off') { return @{ state = 'unchecked'; pattern = $pattern } }
        return $null
    }
    if ($type -cin @('ComboBox','TreeItem','MenuItem') -and $element.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
        $state = [string]$pattern.Current.ExpandCollapseState
        if ($state -ceq 'Expanded') { return @{ state = 'expanded'; pattern = $pattern } }
        if ($state -ceq 'Collapsed') { return @{ state = 'collapsed'; pattern = $pattern } }
        # Leaf and partially expanded states do not support a safe binary change.
    }
    if ($type -cin @('ListItem','RadioButton','TabItem','TreeItem') -and $element.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
        $container = $pattern.Current.SelectionContainer
        $selection = $null
        # Refuse an unknown selection mode rather than clearing other items.
        if ($null -eq $container -or -not $container.TryGetCurrentPattern([System.Windows.Automation.SelectionPattern]::Pattern, [ref]$selection)) { return $null }
        $multiple = $selection.Current.CanSelectMultiple
        $state = if ($pattern.Current.IsSelected) { 'selected' } else { 'unselected' }
        return @{ state = $state; pattern = $pattern; multiple = $multiple }
    }
    return $null
}
