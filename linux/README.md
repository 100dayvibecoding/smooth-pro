# Smooth Pro for Linux (Linux Mint Cinnamon)

**This folder is for Linux only.** It is a separate implementation of the Smooth Pro look for the Cinnamon desktop, written as a
Cinnamon extension in JavaScript. The Windows program in `crates/` is not used, changed or needed.

![Smooth Pro on Cinnamon: bar, Home, AI limits and Quick Settings, combined from several screenshots](../docs/images/linux-cinnamon.jpg)

## Install

Needs Linux Mint 22.3 with Cinnamon 6.6 on X11. Nothing to build, no root.

```bash
git clone https://github.com/100dayvibecoding/smooth-pro
cd smooth-pro/linux
./install.sh             # install or update
./install.sh --remove    # remove; the Cinnamon panel comes back
```

The text uses the Inter font when it is installed and the system font otherwise.

If something goes wrong, switch *Smooth Pro (Linux)* off in *System Settings → Extensions*. The Cinnamon panel is only hidden while the
extension runs, its settings are not changed.

## What it does

- **Bar**: Home, apps with window previews, CPU, RAM, network, AI limits, music, tray, keyboard layout, clock, notifications. Can hide by itself.
- **Home**: music player, timer and focus mode, to-do list, notifications, calendar with events.
- **Start**: pinned apps, recent files, all apps, and search with a web fallback.
- **Quick Settings**: network, Bluetooth, sound output, power mode, volume, quiet mode, dark/light, screenshot, colour picker, night light.
- **Snap layouts** when the pointer rests on a window's maximise button.
- Colours come from the wallpaper.

## Privacy

No telemetry. To-dos, events and settings are kept in `~/.config/smooth-pro-linux/state.json`, readable only by you.
AI limits are read from `~/.claude.json` and the newest file in `~/.codex/sessions`. If the Antigravity CLI is installed,
`agy usage --json` runs every 10 minutes, and that program contacts Google. A web search in Start opens Google in your browser.

Quiet mode and focus switch the system notifications off (`org.cinnamon.desktop.notifications`) and on again afterwards.

## Known limits

- Tested on Cinnamon 6.6.9 with X11 only. Not tested on Wayland, other Cinnamon versions or other desktops.
- The interface is in Vietnamese only for now.
- The bar is on the primary screen only.
- The Super key does not open this Start; click the Start button on the bar.
- Not included: clipboard history, Alt+Tab, weather, GitHub activity, presets, settings window.
- Brightness needs `brightnessctl` and a screen with a backlight; it was not tested on such a machine.
- A click can miss while the bar buttons are sliding, for example when a notification pill closes.

## Tests

The desktop tests start a throwaway Cinnamon on a virtual screen (Xvfb) with its own home folder and session bus, so they do not touch your desktop.
They need `node`, `xvfb`, `xdotool`, `scrot` and Python 3 with `dbus`, `gi` and `PIL`.

```bash
node tests/lint.cjs && node --test tests/*.test.cjs
bash tests/iso.sh /tmp/out smooth-pro@setup tests/act.driver.sh    # also click, hover, misc, motion, pair, reload
bash tests/iso.sh /tmp/out - tests/install.driver.sh
```

## Tiếng Việt

**Thư mục này chỉ dành cho Linux** (Linux Mint 22.3, Cinnamon 6.6, X11). Đây là bản làm lại giao diện Smooth Pro dưới dạng extension
Cinnamon, không dùng và không sửa mã của bản Windows.

- Cài hoặc cập nhật: `./install.sh`
- Gỡ: `./install.sh --remove`, thanh gốc của Cinnamon sẽ hiện lại.
- Nếu có lỗi, tắt *Smooth Pro (Linux)* trong *Cài đặt hệ thống → Extensions*.

Licence: GPL-3.0, like the rest of the project.
