# Fixed privacy host (#44). For each "check <number> <BitBot's process id>
# <window or 0>" line on stdin it prints one JSON line: the window in front, its
# program and title, and whether a password field has focus. It reads no value or
# text from any control, changes nothing, and exits when stdin closes.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'
try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    # As in uia-snapshot.ps1: describes Win32 and Windows Forms controls, and
    # the first registration often throws on Windows PowerShell 5.1.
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
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class BitBotPrivacy {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
        public int cbSize; public int flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret;
    }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr parent);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
    public static uint Owner(IntPtr hwnd) { uint pid; GetWindowThreadProcessId(hwnd, out pid); return pid; }
    public static string Title(IntPtr hwnd) {
        StringBuilder text = new StringBuilder(4096);
        GetWindowText(hwnd, text, text.Capacity);
        return text.ToString();
    }
    // What the user sees when a BitBot window is in front: each always-on-top
    // window (WS_EX_TOPMOST), top first, then the first ordinary one, which is
    // last. Visible, titled, not minimized or cloaked, and never BitBot's own.
    // Empty when there is no ordinary window.
    public static IntPtr[] Behind(uint own) {
        const uint GW_HWNDNEXT = 2;
        const int GWL_EXSTYLE = -20, WS_EX_TOPMOST = 8, DWMWA_CLOAKED = 14;
        List<IntPtr> found = new List<IntPtr>();
        IntPtr hwnd = GetTopWindow(IntPtr.Zero);
        for (int i = 0; i < 5000 && hwnd != IntPtr.Zero; i++, hwnd = GetWindow(hwnd, GW_HWNDNEXT)) {
            int cloaked;
            if (Owner(hwnd) == own || !IsWindowVisible(hwnd) || IsIconic(hwnd) || Title(hwnd).Length == 0) continue;
            if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) continue;
            found.Add(hwnd);
            if ((GetWindowLong(hwnd, GWL_EXSTYLE) & WS_EX_TOPMOST) == 0) return found.ToArray();
        }
        return new IntPtr[0];
    }
    // A classic Win32 or Windows Forms password box, without UI Automation.
    public static bool NativePassword(IntPtr hwnd) {
        const int GWL_STYLE = -16, ES_PASSWORD = 0x20;
        uint pid;
        GUITHREADINFO info = new GUITHREADINFO();
        info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
        if (!GetGUIThreadInfo(GetWindowThreadProcessId(hwnd, out pid), ref info) || info.hwndFocus == IntPtr.Zero) return false;
        StringBuilder name = new StringBuilder(256);
        GetClassName(info.hwndFocus, name, name.Capacity);
        return name.ToString().IndexOf("edit", StringComparison.OrdinalIgnoreCase) >= 0 && (GetWindowLong(info.hwndFocus, GWL_STYLE) & ES_PASSWORD) != 0;
    }
}
'@
    function Get-BitBotWindow([IntPtr]$hwnd) {
        $owner = [BitBotPrivacy]::Owner($hwnd)
        if ($owner -eq 0) { throw 'Unavailable' }
        return @{ processId = $owner; processName = (Get-Process -Id $owner).ProcessName + '.exe'; title = [BitBotPrivacy]::Title($hwnd) }
    }
    # Null when the window changed while it was being read: publish nothing mixed.
    function Read-BitBotForeground([uint32]$bitbot) {
        $front = [BitBotPrivacy]::GetForegroundWindow()
        if ($front -eq [IntPtr]::Zero) { return $null }
        $own = [BitBotPrivacy]::Owner($front) -eq $bitbot
        $hwnd = $front
        $password = $false
        if ($own) {
            $visible = @([BitBotPrivacy]::Behind($bitbot))
            if ($visible.Count -eq 0) { throw 'Unavailable' }
            $hwnd = $visible[$visible.Count - 1]
        } elseif ([BitBotPrivacy]::NativePassword($front)) {
            $password = $true
        } else {
            $focus = [System.Windows.Automation.AutomationElement]::FocusedElement
            if ($null -eq $focus) { throw 'Unavailable' }
            $password = [bool]$focus.Current.IsPassword
        }
        $result = Get-BitBotWindow $hwnd
        $result.windowId = $hwnd.ToInt64().ToString()
        $result.password = $password
        $result.own = $own
        if ($own) {
            # A typed array, so 0 or 1 windows still print as a JSON array on 5.1.
            [object[]]$above = @()
            for ($i = 0; $i -lt $visible.Count - 1; $i++) {
                $window = Get-BitBotWindow $visible[$i]
                $window.windowId = $visible[$i].ToInt64().ToString()
                $above += $window
            }
            $result.above = $above
        }
        if ([BitBotPrivacy]::GetForegroundWindow() -ne $front) { return $null }
        return $result
    }
    while ($null -ne ($line = [Console]::In.ReadLine())) {
        if ($line -notmatch '^check (\d{1,9}) (\d{1,10}) (\d{1,20})$') { exit 1 }
        $seq = [int]$Matches[1]
        $bitbot = [uint32]$Matches[2]
        $chosen = $Matches[3]
        try {
            $result = $null
            for ($try = 0; $null -eq $result -and $try -lt 3; $try++) { $result = Read-BitBotForeground $bitbot }
            if ($null -eq $result) { throw 'Unavailable' }
            if ($chosen -ne '0') {
                $chosen = [IntPtr][int64]$chosen
                $result.shared = $null
                if ([BitBotPrivacy]::IsWindow($chosen)) {
                    $result.shared = Get-BitBotWindow $chosen
                    $result.shared.minimized = [BitBotPrivacy]::IsIconic($chosen)
                }
            }
            $result.seq = $seq
            $result.ok = $true
            $json = $result | ConvertTo-Json -Depth 3 -Compress
        } catch {
            # Fixed failure only: no native error text or window data.
            $json = '{"seq":' + $seq + ',"ok":false}'
        }
        [Console]::Out.WriteLine($json)
        [Console]::Out.Flush()
    }
} catch {
    exit 1
}
