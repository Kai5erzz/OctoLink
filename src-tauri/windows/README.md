# OctoLink Windows Installer

The NSIS wizard is based on the Tauri 2.11.2 installer template. Keep its install,
update, silent-mode, WebView2, and uninstall behavior intact when changing the UI.

## Typography

- Simplified Chinese titles use the bundled `Noto Serif SC` subset.
- Simplified Chinese body text uses the Windows `FangSong_GB2312` font alias,
  which maps to `FangSong` on current Windows versions.
- Other installer languages use Segoe UI so Latin text is not rendered through a
  CJK body face.

`installer-assets/title-glyphs.txt` is the source character list for the title
font subset. Regenerate `NotoSerifSC-Installer.ttf` with `pyftsubset` whenever a
new Chinese title is added. The font remains under the SIL Open Font License in
`installer-assets/OFL.txt`.

## Layout

The welcome page uses a fixed 300 by 193 dialog-unit canvas. The sidebar occupies
the first 110 units. Keep right-column controls between x=124 and x=284 so labels
remain clear at Windows DPI scaling levels.
