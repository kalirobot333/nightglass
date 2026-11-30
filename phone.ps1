# Docks the Windows Phone Link window over Nightglass's phone panel. Phone Link is a desktop app, not a web page, so
# it can't live in a panel; its own window is moved to sit exactly on top of one instead.
# main.js starts this once and writes one command per line:
#   place <x> <y> <w> <h>   put the window there (screen pixels), above other windows, without taking the keyboard
#   hide                    minimise it
# It only ever moves, shows or minimises that one window, and ends when its input closes.
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Dock {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
}
'@
# Work in real pixels on every monitor, whatever its scaling.
try { if (-not [Dock]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [void][Dock]::SetProcessDPIAware() } } catch { try { [void][Dock]::SetProcessDPIAware() } catch {} }

$APP = 'shell:AppsFolder\Microsoft.YourPhone_8wekyb3d8bbwe!App'
$none = [IntPtr]::Zero
$script:hwnd = $none
$script:nextLaunch = [DateTime]::MinValue

# Phone Link's window. Starts the app if it has none (closing Phone Link only sends it to the tray), at most once
# every 20 seconds, and waits a little for the window to appear.
function Get-PhoneWindow {
  if ($script:hwnd -ne $none -and [Dock]::IsWindow($script:hwnd)) { return $script:hwnd }
  $script:hwnd = $none
  $launched = $false; $deadline = [DateTime]::UtcNow.AddSeconds(12)
  do {
    $p = Get-Process PhoneExperienceHost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne $none } | Select-Object -First 1
    if ($p) { $script:hwnd = $p.MainWindowHandle; return $script:hwnd }
    if (-not $launched) {
      if ([DateTime]::UtcNow -lt $script:nextLaunch) { return $none }
      $launched = $true; $script:nextLaunch = [DateTime]::UtcNow.AddSeconds(20)
      try { Start-Process $APP } catch { return $none }   # not installed
    }
    Start-Sleep -Milliseconds 250
  } while ([DateTime]::UtcNow -lt $deadline)
  return $none
}

function Set-PhonePlace([int]$x, [int]$y, [int]$w, [int]$h) {
  $hw = Get-PhoneWindow
  if ($hw -eq $none) { return }
  if ([Dock]::IsIconic($hw) -or [Dock]::IsZoomed($hw) -or -not [Dock]::IsWindowVisible($hw)) { [void][Dock]::ShowWindow($hw, 4) }   # back to a normal window, not activated
  # A window's real edge is wider than what you see (an invisible resize border); line up the visible part.
  $l = 0; $t = 0; $r = 0; $b = 0
  $outer = New-Object Dock+RECT; $seen = New-Object Dock+RECT
  if ([Dock]::GetWindowRect($hw, [ref]$outer) -and [Dock]::DwmGetWindowAttribute($hw, 9, [ref]$seen, 16) -eq 0) {
    $fit = { param($v) [Math]::Max(0, [Math]::Min(24, $v)) }
    $l = & $fit ($seen.L - $outer.L); $t = & $fit ($seen.T - $outer.T); $r = & $fit ($outer.R - $seen.R); $b = & $fit ($outer.B - $seen.B)
  }
  # Topmost and straight back again: the dependable way to lift a window above the active one without activating it.
  $flags = 0x0010 -bor 0x0040   # no activate, show
  [void][Dock]::SetWindowPos($hw, [IntPtr](-1), $x - $l, $y - $t, $w + $l + $r, $h + $t + $b, $flags)
  [void][Dock]::SetWindowPos($hw, [IntPtr](-2), 0, 0, 0, 0, 0x0010 -bor 0x0001 -bor 0x0002)
}

function Hide-Phone {
  # Only a window we already know about: putting the panel away must never start the app.
  if ($script:hwnd -ne $none -and [Dock]::IsWindow($script:hwnd) -and -not [Dock]::IsIconic($script:hwnd)) { [void][Dock]::ShowWindow($script:hwnd, 7) }   # minimised, not activated
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    if ($line -eq 'hide') { Hide-Phone }
    elseif ($line -match '^place (-?\d{1,6}) (-?\d{1,6}) (\d{1,6}) (\d{1,6})$') { Set-PhonePlace ([int]$Matches[1]) ([int]$Matches[2]) ([int]$Matches[3]) ([int]$Matches[4]) }
  } catch {}
}
