# Fixed native input host. One bounded JSON request from trusted main on stdin.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$attempted = $false
try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, UIAutomationClientsideProviders
    $providers = [UIAutomationClientsideProviders.UIAutomationClientSideProviders].Assembly.GetName()
    foreach ($attempt in 1..2) {
        try { [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($providers); break } catch { }
    }
    . (Join-Path $PSScriptRoot 'uia-input-policy.ps1')
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class BitBotKeyboard {
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
        public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
        public int dx,dy; public uint mouseData,dwFlags,time; public UIntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Explicit)] public struct UNION {
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public MOUSEINPUT mi;
    }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT {
        public uint type; public UNION data;
    }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    static INPUT Key(ushort vk, ushort scan, uint flags) {
        INPUT result = new INPUT(); result.type = 1;
        result.data.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags };
        return result;
    }
    // Send down/up pairs in one call. Never hold an injected modifier across calls.
    public static INPUT[] Text(string text) {
        var keys = new List<INPUT>();
        foreach (char c in text) { keys.Add(Key(0,c,4)); keys.Add(Key(0,c,6)); }
        return keys.ToArray();
    }
    public static INPUT[] Navigation(ushort vk, bool shift, int count) {
        var keys = new List<INPUT>();
        if (shift) keys.Add(Key(0x10,0,0));
        uint extended = (vk >= 0x21 && vk <= 0x28) ? 1u : 0u;
        for (int i=0; i<count; i++) { keys.Add(Key(vk,0,extended)); keys.Add(Key(vk,0,extended|2)); }
        if (shift) keys.Add(Key(0x10,0,2));
        return keys.ToArray();
    }
    // -1: refused before any key was sent; 1: whole batch sent; 0: partial or unknown.
    public static int Dispatch(INPUT[] keys, IntPtr hwnd, uint owner) {
        uint current;
        if (GetForegroundWindow() != hwnd || GetWindowThreadProcessId(hwnd, out current) == 0 || current != owner)
            return -1;
        // Never combine injected keys with user-held modifiers.
        foreach (int vk in new int[] {0x10,0x11,0x12,0x5b,0x5c})
            if ((GetAsyncKeyState(vk) & 0x8000) != 0) return -1;
        uint n = SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT)));
        // A partial batch may leave an injected key pressed. Release only keys
        // accepted by this batch, never deliberately release user-held keys.
        if (n > 0 && n < keys.Length) {
            KEYBDINPUT last = keys[(int)n-1].data.ki;
            if ((last.dwFlags & 2) == 0)
                SendInput(1, new INPUT[] {Key(last.wVk,last.wScan,last.dwFlags|2)}, Marshal.SizeOf(typeof(INPUT)));
            if (keys[0].data.ki.wVk == 0x10 && n > 1)
                SendInput(1, new INPUT[] {Key(0x10,0,2)}, Marshal.SizeOf(typeof(INPUT)));
        }
        return n == keys.Length ? 1 : 0;
    }
}
'@
    $stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))
    $request = $stdin.ReadToEnd() | ConvertFrom-Json
    if (@($request.PSObject.Properties).Count -ne 4 -or
        $request.windowId -isnot [string] -or $request.windowId -notmatch '^[1-9]\d{0,19}$' -or
        ($request.processId -isnot [int] -and $request.processId -isnot [long]) -or
        $request.processId -le 0 -or $request.processId -gt [uint32]::MaxValue -or
        $request.runtimeId -isnot [string] -or $request.runtimeId -notmatch '^-?\d+(\.-?\d+)*$' -or
        $request.runtimeId.Length -gt 200) { throw 'Invalid' }
    $hwnd = [IntPtr][long]$request.windowId
    [uint32]$owner = $request.processId
    $operation = $request.input
    $fields = @($operation.PSObject.Properties).Count
    if ($operation.kind -ceq 'type_text') {
        $value = $operation.text
        if ($fields -ne 2 -or $value -isnot [string] -or $value.Length -lt 1 -or $value.Length -gt 512 -or
            $value -match '[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]') { throw 'Invalid' }
        $points = 0
        for ($i = 0; $i -lt $value.Length; $i++) {
            if ([char]::IsHighSurrogate($value[$i])) {
                if ($i + 1 -ge $value.Length -or -not [char]::IsLowSurrogate($value[$i+1])) { throw 'Invalid' }
                $i++
            } elseif ([char]::IsLowSurrogate($value[$i])) { throw 'Invalid' }
            $points++
        }
        if ($points -gt 256) { throw 'Invalid' }
        $keys = [BitBotKeyboard]::Text($value)
    } elseif ($operation.kind -ceq 'press_key') {
        $codes = @{ Tab = 9; 'Shift+Tab' = 9; Left = 37; Up = 38; Right = 39; Down = 40; Home = 36; End = 35 }
        if ($fields -ne 2 -or $operation.key -isnot [string] -or $operation.key -cnotin @('Tab','Shift+Tab','Left','Right','Up','Down','Home','End')) { throw 'Invalid' }
        $keys = [BitBotKeyboard]::Navigation($codes[$operation.key], ($operation.key -ceq 'Shift+Tab'), 1)
    } elseif ($operation.kind -ceq 'scroll') {
        if ($fields -ne 3 -or $operation.direction -cnotin @('up','down') -or
            ($operation.pages -isnot [int] -and $operation.pages -isnot [long]) -or $operation.pages -lt 1 -or $operation.pages -gt 3) { throw 'Invalid' }
        $vk = if ($operation.direction -ceq 'up') { 33 } else { 34 }
        $keys = [BitBotKeyboard]::Navigation($vk, $false, $operation.pages)
    } else { throw 'Invalid' }
    if ([BitBotKeyboard]::GetForegroundWindow() -ne $hwnd) { throw 'Focus' }
    [uint32]$actual = 0
    [void][BitBotKeyboard]::GetWindowThreadProcessId($hwnd, [ref]$actual)
    if ($actual -ne $owner) { throw 'Focus' }
    $focus = Get-BitBotFocusedInput $hwnd $owner
    if ($null -eq $focus -or $focus.runtimeId -cne $request.runtimeId) { throw 'Focus' }
    # Last focused element check after the slower policy read, before a single
    # native batch. The native code checks HWND and PID once more.
    $current = [System.Windows.Automation.AutomationElement]::FocusedElement
    if (($current.GetRuntimeId() -join '.') -cne $request.runtimeId -or
        $current.Current.ProcessId -ne $owner -or $current.Current.IsPassword -or
        -not $current.Current.HasKeyboardFocus) { throw 'Focus' }
    $attempted = $true
    $sent = [BitBotKeyboard]::Dispatch($keys, $hwnd, $owner)
    # -1 means Dispatch refused before SendInput, so no key was sent.
    if ($sent -eq -1) { $attempted = $false; throw 'Refused' }
    if ($sent -ne 1) { throw 'Failed' }
    '{"ok":true}'
} catch {
    if ($attempted) { '{"ok":false}' } else { '{"ok":false,"blocked":true}' }
}
