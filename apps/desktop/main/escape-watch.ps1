# Fixed Escape watch host (#98). Takes no arguments and reads nothing but the
# end of its stdin, which tells it to exit. A low-level keyboard hook prints
# "esc <tick ms>" once per physical Escape press (not repeats while held, not
# a hold that began before the watch, not input another program injected). Every key, Escape included, is passed on
# unchanged: the hook only watches, and it never sees or prints any other key.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'
try {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
public static class BitBotEscapeWatch {
    const int WH_KEYBOARD_LL = 13;
    const int WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_SYSKEYDOWN = 0x0104, WM_SYSKEYUP = 0x0105;
    const uint VK_ESCAPE = 0x1B;
    const uint LLKHF_INJECTED = 0x10;
    [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT {
        public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)] struct MSG {
        public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y;
    }
    delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    // Kept in a static field so the collector cannot free the callback.
    static HookProc proc = Hook;
    static IntPtr hook = IntPtr.Zero;
    static bool down = false;
    static IntPtr Hook(int code, IntPtr wParam, IntPtr lParam) {
        if (code >= 0) {
            KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            if (k.vkCode == VK_ESCAPE && (k.flags & LLKHF_INJECTED) == 0) {
                int message = wParam.ToInt32();
                if (message == WM_KEYDOWN || message == WM_SYSKEYDOWN) {
                    if (!down) {
                        down = true;
                        // The key's own time, so main can time presses it reads together.
                        try { Console.Out.WriteLine("esc " + k.time); Console.Out.Flush(); } catch { }
                    }
                } else if (message == WM_KEYUP || message == WM_SYSKEYUP) {
                    down = false;
                }
            }
        }
        return CallNextHookEx(hook, code, wParam, lParam);
    }
    public static int Run() {
        // Main closes stdin to stop the watch, and a dead parent closes it too.
        Thread stdinWatch = new Thread(() => {
            try { Console.OpenStandardInput().CopyTo(Stream.Null); } catch { }
            Environment.Exit(0);
        });
        stdinWatch.IsBackground = true;
        stdinWatch.Start();
        // An Escape already held when the watch starts must be released before
        // it counts, or its first repeat would read as a fresh press.
        down = (GetAsyncKeyState((int)VK_ESCAPE) & 0x8000) != 0;
        hook = SetWindowsHookEx(WH_KEYBOARD_LL, proc, GetModuleHandle(null), 0);
        if (hook == IntPtr.Zero) return 1;
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
        UnhookWindowsHookEx(hook);
        return 0;
    }
}
'@
    $bitbotCode = [BitBotEscapeWatch]::Run()
    exit $bitbotCode
} catch {
    exit 1
}
