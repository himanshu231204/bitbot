# Fixed host for enumerating Start Menu shortcuts for the open_app allowlist.
# No user- or model-supplied arguments enter the command line; only plain .exe
# shortcut targets with empty arguments are eligible for the allowlist.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Node decodes this output as UTF-8; Windows PowerShell 5.1 defaults to the OEM code page.
try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch { }
try {
    $shell = New-Object -ComObject WScript.Shell
    $folders = @($shell.SpecialFolders("StartMenu"), $shell.SpecialFolders("CommonStartMenu"))
    $shortcuts = @()
    foreach ($folder in $folders) {
        if (-not $folder -or -not (Test-Path -Path $folder -PathType Container)) { continue }
        Get-ChildItem -Path $folder -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
            $lnk = $null
            try { $lnk = $shell.CreateShortcut($_.FullName) } catch { return }
            if (-not $lnk) { return }
            $target = $lnk.TargetPath
            if (-not $target -or -not $target.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) { return }
            if ($lnk.Arguments) { return }
            $shortcuts += @{
                name = $_.BaseName
                targetPath = $target
                arguments = "$($lnk.Arguments)"
                workingDirectory = [Environment]::ExpandEnvironmentVariables("$($lnk.WorkingDirectory)")
                folder = $_.DirectoryName
            }
        }
    }
    @($shortcuts) | ConvertTo-Json -Compress -Depth 3
} catch {
    # Emit nothing on failure; main treats empty output as an empty allowlist.
}
