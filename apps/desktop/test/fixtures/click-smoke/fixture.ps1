# Synthetic native window for the Windows click smoke (#78). A WinForms
# button "Turn on" renames itself "Turn off" when pressed, and back. With
# -Plain it shows only a label, to take the foreground away. No private data.
param([switch]$Plain)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = if ($Plain) { 'Other window' } else { 'BitBot click fixture' }
$form.Size = New-Object System.Drawing.Size(420, 220)
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
if ($Plain) {
    $label = New-Object System.Windows.Forms.Label
    $label.Text = 'Another window in front'
    $label.AutoSize = $true
    $label.Location = New-Object System.Drawing.Point(20, 20)
    $form.Controls.Add($label)
} else {
    $button = New-Object System.Windows.Forms.Button
    $button.Text = 'Turn on'
    $button.Size = New-Object System.Drawing.Size(160, 50)
    $button.Location = New-Object System.Drawing.Point(120, 60)
    $button.Add_Click({ if ($button.Text -eq 'Turn on') { $button.Text = 'Turn off' } else { $button.Text = 'Turn on' } })
    $form.Controls.Add($button)
}
$form.Add_Shown({ $form.Activate() })
[void][System.Windows.Forms.Application]::Run($form)
