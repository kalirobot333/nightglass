# Nightglass

A frosted-glass desktop window for [herdr](https://herdr.dev) on Windows: your real herdr session in the middle, with pull-up panels for YouTube, a browser, Gmail, TikTok, your phone, your files and your git changes, all on the same sheet of glass.

![Nightglass with the terminal on the left and a panel pulled up on the right](docs/screenshot.png)

The window is just the terminal until you call a panel. A panel slides in on the right, the terminal narrows to make room, and the same key puts it away again. Hidden panels keep running, so a video keeps playing while you work.

## Requirements

- Windows 10 or 11
- [Node.js](https://nodejs.org) 20 or newer
- `herdr` on your `PATH`
- Git for Windows (only for the `changes` panel)

## Install and run

```powershell
git clone https://github.com/kalirobot333/nightglass.git
cd nightglass
npm install
npx install-electron   # one-time download of the Electron runtime
npm start
```

Nightglass starts `herdr` inside its terminal. To start something else there, set `HERDR_BIN` to the command.

### Or install it as a herdr plugin

```powershell
herdr plugin install kalirobot333/nightglass
```

herdr clones the repo, runs the two install steps above for you (Node.js still has to be on your `PATH`) and adds an **Open Nightglass** action. Bind it to a key in herdr's `config.toml`:

```toml
[[keys.command]]
key = "prefix+g"
type = "plugin_action"
command = "nightglass.open"
description = "open Nightglass"
```

If Nightglass is already open, the action brings that window to the front.

### Optional: make `herdr` open Nightglass

Add this to your PowerShell profile (`notepad $PROFILE`) and set the path to where you cloned the repo. Plain `herdr` then opens Nightglass; `herdr <anything>` and `herdr-tui` run the ordinary TUI.

```powershell
$NightglassDir = 'C:\path\to\herdr-glass'
function herdr {
  $real = (Get-Command herdr -CommandType Application | Select-Object -First 1).Source
  if ($args.Count -eq 0 -and -not $env:HERDR_GLASS) {
    Start-Process -FilePath "$NightglassDir\node_modules\electron\dist\electron.exe" -ArgumentList $NightglassDir
  } else { & $real @args }
}
function herdr-tui { $env:HERDR_GLASS = '1'; try { herdr @args } finally { Remove-Item Env:HERDR_GLASS } }
```

Nightglass sets `HERDR_GLASS=1` for its own terminal, which is how the wrapper knows to run the real TUI there instead of opening another window.

## Keys

Hold `Ctrl+Alt` and every pane shows its number. The terminal header also rotates through these as tips, and clicking anything that has a key tells you the key.

| Key | Does |
| --- | --- |
| `Ctrl+Alt+1` | Back to the terminal |
| `Ctrl+Alt+2` and up | Pull up a panel, left to right as in the title bar. Same key again puts it away |
| `Ctrl+Alt+0` | Split: two panels at once, stacked |
| `Ctrl+Alt+R` | Redraw everything, without reloading any page |
| `Ctrl+L` | Address bar of the panel you are in (`Esc` returns to the page) |
| `Alt+Left` / `Alt+Right` | Back / forward |
| `Ctrl+R` or `F5` | Reload |
| `Ctrl` `+` / `-` / `0`, or `Ctrl`+wheel | Zoom the panel you are in |

The terminal keeps every key of its own; the browser-style keys only fire inside a web panel.

## Panels

- **youtube** starts zoomed out and decluttered so the video fills the panel. The `≡` button in its header brings YouTube's own menus back; search is in the header bar.
- **browser**, **gmail**, **tiktok** are ordinary web panels. Their address bars are address bars only (no search) and fade out when idle; hover the header or press `Ctrl+L`.
- **files** browses folders and previews text files. **changes** lists git changes with diffs for the repository that `files` is in. Both are read-only.
- **phone** docks Windows [Phone Link](https://apps.microsoft.com/detail/9nmpj99vjbwv) over the panel. Phone Link is a desktop app, not a page, so its own window is moved to sit on the panel, follows Nightglass around, and is minimised when you put the panel away. To put it away while you are typing in Phone Link, click Nightglass first.
- **local** (optional) is a panel for a server of your own. See below.

Each panel has a maximize button, and sign-ins are kept between runs.

## Your own settings

Personal settings live in `config.json` in the profile folder, `%APPDATA%\herdr-glass\config.json`, never in the code. Everything is optional.

```json
{
  "local": { "name": "notes", "url": "http://my-pc.my-tailnet.ts.net:8080/" },
  "root": "C:\\projects"
}
```

- `local` adds a panel (key `Ctrl+Alt+3`) for a server you host: on this machine or on a private network such as Tailscale. `name` is its title-bar label. A plain-`http` host named here is treated like `localhost`: its pages may scroll, sit on the glass and keep their sign-in. Leave `local` out and the panel is not shown.
- `root` is where `files` starts the first time. The default is your home folder. `NIGHTGLASS_ROOT` overrides it.

Restart Nightglass after editing the file.

## How the glass works

Windows 10 cannot blur what is behind a window, so Nightglass fakes it: it paints your own blurred wallpaper inside the window, lined up with the desktop as the window moves, and repaints when the wallpaper changes (Windows Spotlight included).

## Safety notes

- Web panels are sandboxed and get no camera, microphone, location or notifications. Only YouTube may go fullscreen.
- `phone` only moves, shows and minimises the Phone Link window (`phone.ps1`); it never reads what is in it.
- `files` and `changes` never write, never open network paths and never follow links.
- `changes` refuses any repository whose own settings could make git run a program (hooks, filters, external diff tools and the like), and any project that holds another repository or links. Use git in the terminal for those.

## Troubleshooting

- **Something looks glitched**: `Ctrl+Alt+R` redraws every surface without reloading anything.
- **It got laggy**: Nightglass keeps drawing on the graphics card even after the graphics process crashes (a driver reset or a crashing game can do that). Each such crash is noted in `%APPDATA%\herdr-glass\gpu-crashes.log`; a long list there usually means the graphics driver needs updating.
- **A panel shows a red address**: nothing answered at that address. For `local`, check that your server is running.

## Development

`GLASS_SHOT=shots/x.png npm start` takes a screenshot after a few seconds and quits (add `GLASS_W=900 GLASS_H=560` for a size). Screenshot runs use a throwaway profile, so they never touch your sign-ins. `NIGHTGLASS_CONFIG` points at a different `config.json`.

## License

[MIT](LICENSE)
