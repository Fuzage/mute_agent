# MUTE

[English](README.en.md) | 中文

Trickcal Revive 角色「缪特（Mute）」的桌面宠物，基于游戏原版 Spine 模型制作。

## 运行

```bash
cd mute_agent
npm install
npm start        # 构建 + 启动桌宠
```

打包便携版 exe：`node build_exe.js` → `dist/MUTE-win-x64/MUTE.exe`

## 操作方式

| 操作 | 效果 |
|---|---|
| 按住脸拖拽 | 拉脸（松手回弹） |
| 按住头拖动 / 快速点击头 | 摸头 / 锤头 |
| 按住身体快速滑动 | 挠痒 |
| 拖动空白处 | 移动桌宠窗口 |
| 右键 | 菜单（表情 / 人格 / 音量 / 显示隐藏 / 退出） |
| 双击非互动区 | AI 对话 |
| 中键 | 切换表情 |

## 人格

右键菜单或托盘可切换人格。内置两人格，均可修改描述，也可新建、删除：

- **缪特**：冷静、毒舌、有点傲娇
- **纳塔**：认真、温和、乐于助人

## DSH 进度显示

安装 `dsh-mute-bridge` 插件后，桌宠会显示 DeepSeek Harness 的实时进度并切换表情。便携版根目录自带脚本（需本机已装 DSH）：

```bash
# 安装：双击 install-mute-bridge.bat（或右键 install-mute-bridge.ps1 → PowerShell 运行）
# 卸载：双击 uninstall-mute-bridge.bat
```

手动安装：

```bash
cd dsh-mute-bridge
pnpm pack
dsh plugin --profile web install dsh-mute-bridge-0.1.0.tgz
```

安装/卸载后需重启 DSH 生效。

## 对话 API Key

读取顺序：exe 同目录 `.deepseek-key` → 环境变量 `DEEPSEEK_API_KEY` → DSH `~/.dsh/.credentials.yaml`。
同一台电脑配过 DSH 即可直接对话；换电脑需在右键菜单中设置 API Key。

## 代码参考

- 交互逻辑（拉脸/摸头/锤头/挠痒）移植自 [trickcalviewer](https://github.com/trickcal-revive/trickcalviewer) 原站
- 语音文件来自 [assets.927927927.xyz/local-voices](https://assets.927927927.xyz/local-voices/voice-index.json)
- DSH 状态归约参考 dsh-dafeiyu 的 CompanionReducer
- 模型为游戏内资源，由 trickcalviewer 站点解密提取
