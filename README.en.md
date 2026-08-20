# MUTE

English | [中文](README.md)

A desktop pet of **Mute** from Trickcal Revive, built with the original in-game Spine model.

## Run

```bash
cd mute_agent
npm install
npm start        # build + launch the pet
```

Portable exe: `node build_exe.js` → `dist/MUTE-win-x64/MUTE.exe`

## Controls

| Action | Effect |
|---|---|
| Drag the face | Pull cheek (springs back on release) |
| Drag the head / tap it quickly | Pat / smash |
| Swipe the body quickly | Tickle |
| Drag empty area | Move the window |
| Right-click | Menu (expressions / persona / volume / show-hide / quit) |
| Double-click non-interactive area | AI chat |
| Middle-click | Switch expression |

## Persona

Switch persona via the right-click menu or tray. Two built-in personas are included, both editable, and you can also create or delete personas:

- **Mute**: calm, sharp-tongued, a bit tsundere
- **Nata**: earnest, gentle, eager to help

## DSH progress display

Install the `dsh-mute-bridge` plugin to show DeepSeek Harness progress with expression changes. Scripts are bundled in the portable build (DSH must be installed):

```bash
# Install: double-click install-mute-bridge.bat (or right-click install-mute-bridge.ps1 → Run with PowerShell)
# Uninstall: double-click uninstall-mute-bridge.bat
```

Manual install:

```bash
cd dsh-mute-bridge
pnpm pack
dsh plugin --profile web install dsh-mute-bridge-0.1.0.tgz
```

Restart DSH after installing or uninstalling.

## Chat API key

Priority: `.deepseek-key` next to the exe → env `DEEPSEEK_API_KEY` → DSH `~/.dsh/.credentials.yaml`.
Works out of the box on a machine with DSH configured; on other machines set the key via the right-click menu.

## References

- Interaction logic (cheek pull / pat / smash / tickle) ported from [trickcalviewer](https://github.com/trickcal-revive/trickcalviewer)
- Voice files from [assets.927927927.xyz/local-voices](https://assets.927927927.xyz/local-voices/voice-index.json)
- DSH state reduction inspired by dsh-dafeiyu's CompanionReducer
- Model is an in-game asset extracted via the trickcalviewer site
