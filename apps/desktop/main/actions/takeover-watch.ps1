# Fixed physical input watch host (#38). Takes no arguments. The first line of
# stdin is BitBot's process number; the end of stdin tells it to exit.
# Low-level hooks print "ready" once, then "mouse" (moved beyond a small
# threshold), "click" (button or wheel) or "keyboard". Never which key, where,
# or what was typed. Injected input and input to BitBot's own windows are left
# out. Every event is passed on unchanged.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'
try {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
public static class BitBotTakeoverWatch {
    const int WH_KEYBOARD_LL = 13, WH_MOUSE_LL = 14;
    const int WM_KEYDOWN = 0x0100, WM_SYSKEYDOWN = 0x0104, WM_MOUSEMOVE = 0x0200;
    const int WM_LBUTTONUP = 0x0202, WM_RBUTTONUP = 0x0205, WM_MBUTTONUP = 0x0208, WM_XBUTTONUP = 0x020C;
    // Bit 1 marks input from a program at lower integrity, which is injected too.
    const uint LLKHF_INJECTED = 0x12, LLMHF_INJECTED = 0x03;
    const uint GA_ROOT = 2;
    const int GWL_EXSTYLE = -20, WS_EX_TRANSPARENT = 0x20;
    const int MOVE_PIXELS = 12;       // more than a bumped desk
    const uint STILL_MS = 400;        // a pause starts the count again
    const uint REPEAT_MS = 100;
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int x; public int y; }
    [StructLayout(LayoutKind.Sequential)] struct KBDLLHOOKSTRUCT {
        public uint vkCode; public uint scanCode; public uint flags; public uint time; public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)] struct MSLLHOOKSTRUCT {
        public POINT pt; public uint mouseData; public uint flags; public uint time; public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)] struct MSG {
        public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y;
    }
    delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint owner);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    // Kept in static fields so the collector cannot free the callbacks.
    static HookProc keyProc = OnKey, mouseProc = OnMouse;
    static uint own = 0, lastMove = 0, lastReport = 0;
    static bool reported = false;
    static int travelled = 0;
    static bool Own(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero) return false;
        uint owner;
        GetWindowThreadProcessId(hwnd, out owner);
        // BitBot's drawing overlay is click-through: what is under it gets the input.
        return owner == own && (GetWindowLong(GetAncestor(hwnd, GA_ROOT), GWL_EXSTYLE) & WS_EX_TRANSPARENT) == 0;
    }
    static void Report(string word, uint time) {
        if (reported && unchecked(time - lastReport) < REPEAT_MS) return;
        reported = true;
        lastReport = time;
        try { Console.Out.WriteLine(word); Console.Out.Flush(); } catch { }
    }
    static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }
    static bool Counts(uint key) {
        // Shift, Ctrl and Alt alone do nothing. Escape is half of BitBot's double-Escape Stop.
        if (key == 0x1B || (key >= 0x10 && key <= 0x12) || (key >= 0xA0 && key <= 0xA5)) return false;
        // BitBot's own shortcuts: Ctrl+Alt+Shift with a key, and Ctrl+Shift+Space.
        return !(Down(0x11) && Down(0x10) && (Down(0x12) || key == 0x20));
    }
    static IntPtr OnKey(int code, IntPtr wParam, IntPtr lParam) {
        if (code >= 0) {
            KBDLLHOOKSTRUCT k = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
            int message = wParam.ToInt32();
            if ((message == WM_KEYDOWN || message == WM_SYSKEYDOWN) && (k.flags & LLKHF_INJECTED) == 0
                && Counts(k.vkCode) && !Own(GetForegroundWindow())) Report("keyboard", k.time);
        }
        return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
    }
    static IntPtr OnMouse(int code, IntPtr wParam, IntPtr lParam) {
        if (code >= 0) {
            MSLLHOOKSTRUCT m = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
            if ((m.flags & LLMHF_INJECTED) == 0) Physical(wParam.ToInt32(), m);
        }
        return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
    }
    static void Physical(int message, MSLLHOOKSTRUCT m) {
        if (message == WM_LBUTTONUP || message == WM_RBUTTONUP || message == WM_MBUTTONUP || message == WM_XBUTTONUP) return;
        if (Own(WindowFromPoint(m.pt))) { travelled = 0; return; }
        if (message != WM_MOUSEMOVE) { Report("click", m.time); return; }
        // The cursor has not moved yet, so this is the hand's own step, wherever BitBot has put the cursor.
        POINT now;
        if (!GetCursorPos(out now)) now = m.pt;
        if (unchecked(m.time - lastMove) > STILL_MS) travelled = 0;
        lastMove = m.time;
        travelled += Math.Abs(m.pt.x - now.x) + Math.Abs(m.pt.y - now.y);
        if (travelled < MOVE_PIXELS) return;
        travelled = 0;
        Report("mouse", m.time);
    }
    public static int Run() {
        string line = Console.In.ReadLine();
        if (line == null || !uint.TryParse(line.Trim(), out own) || own == 0) return 1;
        // Main closes stdin to stop the watch, and a dead parent closes it too.
        Thread stdinWatch = new Thread(() => {
            try { while (Console.In.ReadLine() != null) { } } catch { }
            Environment.Exit(0);
        });
        stdinWatch.IsBackground = true;
        stdinWatch.Start();
        // Per monitor, so hook points, the cursor and windows share one coordinate space.
        SetThreadDpiAwarenessContext((IntPtr)(-4));
        IntPtr module = GetModuleHandle(null);
        if (SetWindowsHookEx(WH_KEYBOARD_LL, keyProc, module, 0) == IntPtr.Zero) return 1;
        if (SetWindowsHookEx(WH_MOUSE_LL, mouseProc, module, 0) == IntPtr.Zero) return 1;
        Console.Out.WriteLine("ready");
        Console.Out.Flush();
        MSG msg;
        while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) { }
        return 0;
    }
}
'@
    exit [BitBotTakeoverWatch]::Run()
} catch {
    exit 1
}
