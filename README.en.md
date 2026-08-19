# MUTE (缪特)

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
| Right-click | Menu (expressions / volume / show-hide / quit) |
| Double-click non-interactive area | AI chat |
| Middle-click | Switch expression |

## DSH progress display

Install the `dsh-mute-bridge` plugin to show DeepSeek Harness progress with expression changes:

```bash
cd dsh-mute-bridge
npm pack
dsh plugin --profile web install dsh-mute-bridge-0.1.0.tgz
```

Restart DSH after editing the plugin source.

## Chat API key

Priority: `.deepseek-key` next to the exe → env `DEEPSEEK_API_KEY` → DSH `~/.dsh/.credentials.yaml`.
Works out of the box on a machine with DSH configured; on other machines set the key via the right-click menu.

## References

- Interaction logic (cheek pull / pat / smash / tickle) ported from [trickcalviewer](https://github.com/trickcal-revive/trickcalviewer)
- Voice files from [assets.927927927.xyz/local-voices](https://assets.927927927.xyz/local-voices/voice-index.json)
- DSH state reduction inspired by dsh-dafeiyu's CompanionReducer
- Model is an in-game asset extracted via the trickcalviewer site
