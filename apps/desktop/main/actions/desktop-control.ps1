# Fixed Windows observation and guard for the direct RobotJS adapter.
# Only one JSON request on stdin; no shell commands, credentials or arbitrary scripts.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, UIAutomationClientsideProviders
    $providers = [UIAutomationClientsideProviders.UIAutomationClientSideProviders].Assembly.GetName()
    foreach ($attempt in 1..2) {
        try { [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($providers); break } catch { }
    }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BitBotDesktop {
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X,Y; }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint owner);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd, int command);
    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hwnd, int x, int y, int w, int h, bool repaint);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr data, uint length, out uint needed);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
    public static bool NormalToken(uint pid) {
        IntPtr process=OpenProcess(0x1000,false,pid), token=IntPtr.Zero, data=IntPtr.Zero;
        if(process==IntPtr.Zero) return false;
        try {
            if(!OpenProcessToken(process,8,out token)) return false;
            uint n; data=Marshal.AllocHGlobal(4);
            if(!GetTokenInformation(token,20,data,4,out n) || Marshal.ReadInt32(data)!=0) return false;
            Marshal.FreeHGlobal(data); data=IntPtr.Zero;
            GetTokenInformation(token,25,IntPtr.Zero,0,out n);
            if(n==0 || n>65536) return false;
            data=Marshal.AllocHGlobal((int)n);
            if(!GetTokenInformation(token,25,data,n,out n)) return false;
            IntPtr sid=Marshal.ReadIntPtr(data); if(sid==IntPtr.Zero) return false;
            byte count=Marshal.ReadByte(GetSidSubAuthorityCount(sid)); if(count==0) return false;
            return Marshal.ReadInt32(GetSidSubAuthority(sid,(uint)(count-1))) <= 0x2000;
        } finally { if(data!=IntPtr.Zero) Marshal.FreeHGlobal(data); if(token!=IntPtr.Zero) CloseHandle(token); CloseHandle(process); }
    }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk,wScan; public uint dwFlags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx,dy; public uint mouseData,dwFlags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public KEYBDINPUT key; [FieldOffset(0)] public MOUSEINPUT mouse; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION data; }
    [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
    static INPUT Key(ushort vk,ushort scan,uint flags) { INPUT r=new INPUT();r.type=1;r.data.key=new KEYBDINPUT{wVk=vk,wScan=scan,dwFlags=flags};return r; }
    static INPUT Mouse(uint flags,uint data=0,int x=0,int y=0) { INPUT r=new INPUT();r.data.mouse=new MOUSEINPUT{dwFlags=flags,mouseData=data,dx=x,dy=y};return r; }
    static bool SameRoot(IntPtr hwnd, POINT p) { return GetAncestor(WindowFromPoint(p),2)==hwnd; }
    static bool Ready(IntPtr hwnd,uint pid) {
        uint current;
        if(GetForegroundWindow()!=hwnd || GetWindowThreadProcessId(hwnd,out current)==0 || current!=pid) return false;
        foreach(int k in new int[]{1,2,4,16,17,18,91,92}) if((GetAsyncKeyState(k)&0x8000)!=0) return false;
        return true;
    }
    static bool Send(INPUT[] input) {
        uint n=SendInput((uint)input.Length,input,Marshal.SizeOf(typeof(INPUT)));
        // A partial batch may leave one injected button/key or modifier down. Release only accepted downs.
        if(n>0 && n<input.Length) {
            for(int i=(int)n-1;i>=0;i--) {
                INPUT a=input[i];
                if(a.type==1 && (a.data.key.dwFlags&2)==0) {
                    KEYBDINPUT k=a.data.key; bool released=false;
                    for(int j=i+1;j<(int)n;j++) if(input[j].type==1 && input[j].data.key.wVk==k.wVk && input[j].data.key.wScan==k.wScan && (input[j].data.key.dwFlags&2)!=0){released=true;break;}
                    if(!released) SendInput(1,new INPUT[]{Key(k.wVk,k.wScan,k.dwFlags|2)},Marshal.SizeOf(typeof(INPUT)));
                } else if(a.type==0 && (a.data.mouse.dwFlags==2 || a.data.mouse.dwFlags==8)) {
                    uint up=a.data.mouse.dwFlags==2?4u:16u; bool released=false;
                    for(int j=i+1;j<(int)n;j++) if(input[j].type==0 && input[j].data.mouse.dwFlags==up){released=true;break;}
                    if(!released) SendInput(1,new INPUT[]{Mouse(up)},Marshal.SizeOf(typeof(INPUT)));
                }
            }
        }
        return n==input.Length;
    }
    public static bool Text(IntPtr hwnd,uint pid,string text) {
        var batch=new System.Collections.Generic.List<INPUT>();foreach(char c in text){batch.Add(Key(0,c,4));batch.Add(Key(0,c,6));}
        return Ready(hwnd,pid) && Send(batch.ToArray());
    }
    public static bool Shortcut(IntPtr hwnd,uint pid,ushort key,ushort modifier) {
        uint flags=(key>=0x21&&key<=0x28)?1u:0u;
        var batch=new System.Collections.Generic.List<INPUT>();if(modifier!=0)batch.Add(Key(modifier,0,0));batch.Add(Key(key,0,flags));batch.Add(Key(key,0,flags|2));if(modifier!=0)batch.Add(Key(modifier,0,2));
        return Ready(hwnd,pid) && Send(batch.ToArray());
    }
    public static bool Pointer(IntPtr hwnd,uint pid,string kind,int x,int y,int tx,int ty,int wheel) {
        POINT start=new POINT{X=x,Y=y},end=new POINT{X=tx,Y=ty},cursor;
        if(!Ready(hwnd,pid)||!GetCursorPos(out cursor)||cursor.X!=x||cursor.Y!=y||!SameRoot(hwnd,start))return false;
        var batch=new System.Collections.Generic.List<INPUT>();
        if(kind=="scroll")batch.Add(Mouse(0x800,unchecked((uint)wheel)));
        else if(kind=="drag") {
            if(!SameRoot(hwnd,end))return false;
            int left=GetSystemMetrics(76),top=GetSystemMetrics(77),w=GetSystemMetrics(78),h=GetSystemMetrics(79);
            if(w<2||h<2||tx<left||ty<top||tx>=left+w||ty>=top+h)return false;
            batch.Add(Mouse(2));batch.Add(Mouse(0xc001,0,(int)Math.Round((tx-left)*65535.0/(w-1)),(int)Math.Round((ty-top)*65535.0/(h-1))));batch.Add(Mouse(4));
        } else {
            uint down=kind=="right_click"?8u:2u,up=kind=="right_click"?16u:4u;
            if(kind!="click"&&kind!="right_click"&&kind!="double_click")return false;
            batch.Add(Mouse(down));batch.Add(Mouse(up));if(kind=="double_click"){batch.Add(Mouse(down));batch.Add(Mouse(up));}
        }
        return Ready(hwnd,pid) && SameRoot(hwnd,start) && (kind!="drag"||SameRoot(hwnd,end)) && GetCursorPos(out cursor) && cursor.X==x && cursor.Y==y && Send(batch.ToArray());
    }
}
'@
    [void][BitBotDesktop]::SetProcessDpiAwarenessContext([IntPtr](-4))
    $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))
    $req = $reader.ReadToEnd() | ConvertFrom-Json
    if ($req.kind -ceq 'focus') {
        # After approval: bring back only the observed window, unchanged, then confirm it is in front.
        $t = $req.target
        if ($t.windowId -cnotmatch '^[1-9]\d{0,19}$') { throw 'Target' }
        $want = [IntPtr][long]$t.windowId
        [uint32]$wantPid = 0
        [void][BitBotDesktop]::GetWindowThreadProcessId($want, [ref]$wantPid)
        $r = New-Object BitBotDesktop+RECT
        if ($wantPid -eq 0 -or $wantPid -ne $t.processId -or -not [BitBotDesktop]::NormalToken($wantPid) -or
            -not [BitBotDesktop]::GetWindowRect($want, [ref]$r) -or
            # A reviewed click has no bounds from this host; it compares its own on the read that follows.
            ($null -ne $t.bounds -and ($r.Left -ne $t.bounds.x -or $r.Top -ne $t.bounds.y -or
            ($r.Right - $r.Left) -ne $t.bounds.width -or ($r.Bottom - $r.Top) -ne $t.bounds.height)) -or
            (Get-Process -Id $wantPid -ErrorAction Stop).ProcessName -cne $t.processName) { throw 'Target changed' }
        foreach ($key in @(1,2,4,16,17,18,91,92)) { if (([BitBotDesktop]::GetAsyncKeyState($key) -band 0x8000) -ne 0) { throw 'User input' } }
        if ([BitBotDesktop]::GetForegroundWindow() -ne $want) { [void][BitBotDesktop]::SetForegroundWindow($want) }
        for ($i = 0; $i -lt 20 -and [BitBotDesktop]::GetForegroundWindow() -ne $want; $i++) { Start-Sleep -Milliseconds 25 }
        if ([BitBotDesktop]::GetForegroundWindow() -ne $want) { throw 'Not restored' }
        '{"ok":true}'
        return
    }
    $hwnd = [BitBotDesktop]::GetForegroundWindow()
    if ($hwnd -eq [IntPtr]::Zero) { throw 'No foreground' }
    [uint32]$owner = 0
    [void][BitBotDesktop]::GetWindowThreadProcessId($hwnd, [ref]$owner)
    if ($owner -eq 0 -or -not [BitBotDesktop]::NormalToken($owner) -or -not [BitBotDesktop]::NormalToken([uint32]$PID)) { throw 'Protected or elevated process' }
    $process = Get-Process -Id $owner -ErrorAction Stop
    # No shell/terminal, system credential UI, admin tools or BitBot itself.
    if ($process.ProcessName -in @('cmd','powershell','pwsh','WindowsTerminal','OpenConsole','conhost','wsl','wslhost','regedit','taskmgr','consent','CredentialUIBroker','LogonUI','winlogon','lsass','bitbot','electron')) { throw 'Protected app' }
    $rect = New-Object BitBotDesktop+RECT
    if (-not [BitBotDesktop]::GetWindowRect($hwnd, [ref]$rect) -or $rect.Right -le $rect.Left -or $rect.Bottom -le $rect.Top) { throw 'Bounds' }
    function Test-Front {
        [uint32]$pidNow = 0
        [void][BitBotDesktop]::GetWindowThreadProcessId($hwnd, [ref]$pidNow)
        $fresh = New-Object BitBotDesktop+RECT
        return [BitBotDesktop]::GetForegroundWindow() -eq $hwnd -and $pidNow -eq $owner -and
            [BitBotDesktop]::GetWindowRect($hwnd, [ref]$fresh) -and $fresh.Left -eq $rect.Left -and
            $fresh.Top -eq $rect.Top -and $fresh.Right -eq $rect.Right -and $fresh.Bottom -eq $rect.Bottom
    }
    function Test-NonPassword($element) {
        if ($null -eq $element) { return $false }
        $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
        for ($i = 0; $null -ne $element -and $i -lt 32; $i++) {
            if ($element.Current.IsPassword) { return $false }
            if ($element.Current.NativeWindowHandle -eq $hwnd.ToInt64()) { return $true }
            $element = $walker.GetParent($element)
        }
        return $false
    }
    function Get-Focus {
        try {
            $focus = [System.Windows.Automation.AutomationElement]::FocusedElement
            if ($null -eq $focus -or $focus.Current.ProcessId -ne $owner -or -not $focus.Current.HasKeyboardFocus -or -not (Test-NonPassword $focus)) { return $null }
            return $focus
        } catch { return $null }
    }
    function Test-Text($focus) {
        if ($null -eq $focus -or -not $focus.Current.IsEnabled) { return $false }
        $type = $focus.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
        if ($type -cnotin @('Edit','Document')) { return $false }
        $pattern = $null
        # Do not read the value or document text. Require explicit writable pattern.
        if ($focus.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) { return -not $pattern.Current.IsReadOnly }
        if ($focus.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
            $readonly = $pattern.DocumentRange.GetAttributeValue([System.Windows.Automation.TextPattern]::IsReadOnlyAttribute)
            return $readonly -is [bool] -and -not $readonly
        }
        return $false
    }
    $focus = Get-Focus
    $textAllowed = Test-Text $focus
    $focusId = if ($null -ne $focus) { $focus.GetRuntimeId() -join '.' } else { '' }
    if ($req.kind -ceq 'observe') {
        if (-not (Test-Front)) { throw 'Changed' }
        @{ windowId = $hwnd.ToInt64().ToString(); processId = $owner; processName = $process.ProcessName; bounds = @{ x = $rect.Left; y = $rect.Top; width = $rect.Right - $rect.Left; height = $rect.Bottom - $rect.Top }; textAllowed = $textAllowed; focusId = $focusId } | ConvertTo-Json -Depth 3 -Compress
        return
    }
    if ($req.kind -cnotin @('check','native')) { throw 'Invalid' }
    $target = $req.target
    if ($target.windowId -cne $hwnd.ToInt64().ToString() -or $target.processId -ne $owner -or $target.processName -cne $process.ProcessName -or
        $target.bounds.x -ne $rect.Left -or $target.bounds.y -ne $rect.Top -or $target.bounds.width -ne ($rect.Right - $rect.Left) -or $target.bounds.height -ne ($rect.Bottom - $rect.Top)) { throw 'Target changed' }
    foreach ($key in @(1,2,4,16,17,18,91,92)) { if (([BitBotDesktop]::GetAsyncKeyState($key) -band 0x8000) -ne 0) { throw 'User input' } }
    $a = $req.action
    if ($a.kind -cin @('type','key')) {
        if ($null -eq $focus -or $focusId -cne $target.focusId) { throw 'Focus changed' }
        if ($a.kind -ceq 'type' -and -not $textAllowed) { throw 'Not editable' }
    }
    $element = $null
    $hits = @()
    foreach ($p in $req.points) {
        if ($null -eq $p -or $p.x -lt $rect.Left -or $p.x -ge $rect.Right -or $p.y -lt $rect.Top -or $p.y -ge $rect.Bottom) { throw 'Point' }
        $nativePoint = New-Object BitBotDesktop+POINT
        $nativePoint.X = [int]$p.x; $nativePoint.Y = [int]$p.y
        if ([BitBotDesktop]::GetAncestor([BitBotDesktop]::WindowFromPoint($nativePoint), 2) -ne $hwnd) { throw 'Occluded' }
        $element = [System.Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point($p.x,$p.y)))
        if (-not (Test-NonPassword $element)) { throw 'Unknown or sensitive target' }
        $cur = $element.Current
        $type = $cur.ControlType.ProgrammaticName
        # No editable names/values. A coarse custom canvas may expose only its root.
        $name = if ($type -cin @('ControlType.Edit','ControlType.Document')) { '' } else { [string]$cur.Name }
        if ($name.Length -gt 256) { throw 'Target label too large' }
        $b = $cur.BoundingRectangle
        $hits += @{ id = ($element.GetRuntimeId() -join '.'); type = $type; name = $name; x = $b.X; y = $b.Y; width = $b.Width; height = $b.Height; enabled = $cur.IsEnabled }

    }
    if (-not (Test-Front)) { throw 'Changed' }
    $proof = ConvertTo-Json -InputObject @($hits | ForEach-Object { [ordered]@{ id = $_.id; type = $_.type; name = $_.name; x = $_.x; y = $_.y; width = $_.width; height = $_.height; enabled = $_.enabled } }) -Depth 3 -Compress
    if ($req.kind -ceq 'check') { @{ ok = $true; fingerprint = $proof } | ConvertTo-Json -Compress; return }
    if ($req.proof -isnot [string] -or $req.proof -cne $proof) { throw 'Changed hit' }
    # Fixed native operations. Recheck identity here, never execute arbitrary code.
    if ($a.kind -cin @('click','right_click','double_click','drag','scroll')) {
        $count = if ($a.kind -ceq 'drag') { 2 } else { 1 }
        if (@($req.points).Count -ne $count) { throw 'Points' }
        $p = $req.points[0]; $to = if ($count -eq 2) { $req.points[1] } else { $p }
        $wheel = 0
        if ($a.kind -ceq 'scroll') {
            if ($a.steps -lt 1 -or $a.steps -gt 5 -or $a.direction -cnotin @('up','down')) { throw 'Scroll' }
            $wheel = [int]$a.steps * $(if ($a.direction -ceq 'up') { 120 } else { -120 })
        }
        if (-not [BitBotDesktop]::Pointer($hwnd,$owner,$a.kind,[int]$p.x,[int]$p.y,[int]$to.x,[int]$to.y,$wheel)) { throw 'Dispatch' }
    } elseif ($a.kind -cin @('type','key')) {
        $nowFocus = Get-Focus
        if ($null -eq $nowFocus -or ($nowFocus.GetRuntimeId() -join '.') -cne $target.focusId -or -not (Test-Front)) { throw 'Focus' }
        if ($a.kind -ceq 'type') {
            if (-not (Test-Text $nowFocus) -or $a.text -isnot [string] -or $a.text.Length -lt 1 -or $a.text.Length -gt 256 -or $a.text -match '[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]') { throw 'Text' }
            if (-not [BitBotDesktop]::Text($hwnd,$owner,$a.text)) { throw 'Dispatch' }
        } else {
            $codes = @{ tab=9; 'shift+tab'=9; left=37; up=38; right=39; down=40; home=36; end=35; escape=27; 'ctrl+a'=65; 'ctrl+z'=90; 'ctrl+y'=89; 'ctrl+s'=83 }
            if ($a.key -cnotin @('tab','shift+tab','left','right','up','down','home','end','escape','ctrl+a','ctrl+z','ctrl+y','ctrl+s')) { throw 'Key' }
            $modifier = if ($a.key -ceq 'shift+tab') { 16 } elseif ($a.key.StartsWith('ctrl+')) { 17 } else { 0 }
            if (-not [BitBotDesktop]::Shortcut($hwnd,$owner,[uint16]$codes[$a.key],[uint16]$modifier)) { throw 'Dispatch' }
        }
    } elseif ($a.kind -ceq 'window') {
        switch -CaseSensitive ($a.operation) {
            'switch' { if (-not [BitBotDesktop]::Shortcut($hwnd,$owner,9,18)) { throw 'Window' } }
            'maximize' { if (-not [BitBotDesktop]::ShowWindowAsync($hwnd, 3)) { throw 'Window' } }
            'minimize' { if (-not [BitBotDesktop]::ShowWindowAsync($hwnd, 6)) { throw 'Window' } }
            'restore' { if (-not [BitBotDesktop]::ShowWindowAsync($hwnd, 9)) { throw 'Window' } }
            'resize' {
                if ($a.width -lt 200 -or $a.width -gt 2048 -or $a.height -lt 200 -or $a.height -gt 2048) { throw 'Size' }
                if (-not [BitBotDesktop]::MoveWindow($hwnd, $rect.Left, $rect.Top, [int]$a.width, [int]$a.height, $true)) { throw 'Window' }
            }
            default { throw 'Unsupported' }
        }
    } elseif ($a.kind -ceq 'range') {
        if ($null -eq $element -or $element.Current.ProcessId -ne $owner -or -not $element.Current.IsEnabled) { throw 'Range' }
        $range = $null
        if (-not $element.TryGetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern, [ref]$range)) { throw 'Unsupported range' }
        $value = [double]$a.value
        if ($range.Current.IsReadOnly -or [double]::IsNaN($value) -or [double]::IsInfinity($value) -or $value -lt $range.Current.Minimum -or $value -gt $range.Current.Maximum -or -not (Test-Front)) { throw 'Range' }
        $range.SetValue($value)
    } else { throw 'Unsupported' }
    '{"ok":true}'
} catch { '{"ok":false}' }
