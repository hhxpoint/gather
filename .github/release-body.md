# Gather 0.3.1

本地优先的文献阅读与管理工作台：SQLite 文献库与全文检索、流式 PDF 阅读器、七色批注与深链回跳笔记、术语表翻译与 AI 伴读（BYOK / Ollama / 本地规则速览）、查重与 GB/T 7714 引用，同时保留经过打磨的 Markdown 写作与文件安全底座。数据留在你自己的磁盘里，原始 PDF 字节不会被改写。

## 本版说明

- **0.3.1 是首个包含完整文献工作台的公开安装包**。它基于 `v0.3.0` 之后的 `main` 构建，包含截图验收修掉的 16 处阅读器 / 检索 / 大纲问题，以及外部笔记在 2ms mtime 窗口内修改被漏检与并发覆盖的修复（详见仓库 `docs/DEBUG_LOG.md` P3-12 ~ P3-28）。
- 历史 `v0.3.0` tag（`39bceab`）与 `v0.1.0` 安装包均保留备查，未做移动或覆盖。

## 下载

- **Windows 安装版（推荐）**：[`Gather-Setup-0.3.1.exe`](https://github.com/hhxpoint/gather/releases/download/v0.3.1/Gather-Setup-0.3.1.exe)（NSIS，可选安装目录，创建桌面与开始菜单快捷方式）
- **Windows 便携版**：[`Gather-Portable-0.3.1.exe`](https://github.com/hhxpoint/gather/releases/download/v0.3.1/Gather-Portable-0.3.1.exe)（单文件直接运行）
- **Linux AppImage**：见下方资产列表的 `Gather-*-linux-*.AppImage`（需先 `chmod +x`）
- **Linux deb**：见下方资产列表的 `Gather-*.deb`
- **SHA-256 官方清单**：[`SHA256SUMS.txt`](https://github.com/hhxpoint/gather/releases/download/v0.3.1/SHA256SUMS.txt)，下载后请先校验。

```powershell
# Windows PowerShell
Get-FileHash .\Gather-Setup-0.3.1.exe -Algorithm SHA256
```

```bash
# Linux：把 SHA256SUMS.txt 与安装包放在同一目录
sha256sum -c SHA256SUMS.txt
chmod +x Gather-*-linux-*.AppImage
```

## 快速上手

1. **Windows**：双击 `Gather-Setup-0.3.1.exe` 安装，或直接运行便携版。SmartScreen 提示时先核对 SHA-256，再选择「更多信息 → 仍要运行」。**Linux**：AppImage 加执行权限后运行，或 `sudo apt install ./Gather-*-linux-*.deb`。
2. **导入文献**：启动后进入「文库」标签，把 PDF 拖进窗口，或用右上角「添加文献」按文件 / DOI / arXiv / BibTeX 导入。
3. **阅读与批注**：点文献进入阅读标签，支持选区七色高亮/便签/区域框选、页内查找、智能目录与图表、向右分屏。
4. **笔记与回跳**：选中文字点「加入笔记」，或右键「笔记」面板写 Markdown；点「回跳原文」跳回对应页并描框。
5. **升级与数据位置**：覆盖安装不会删除 `%APPDATA%\Gather` 下的文献库（NSIS 已配置 `deleteAppDataOnUninstall: false`）。完整步骤、快捷键与故障排查见 [QUICKSTART](https://github.com/hhxpoint/gather/blob/main/docs/QUICKSTART.md) 第 9 节与 [项目主页](https://hhxpoint.github.io/gather/)。

## 重要说明

- 本版本**未做代码签名**、**没有自动更新**，后续版本需手动下载覆盖安装。
- 未做干净 VM 安装/卸载矩阵、Linux 图形会话与输入法（IME）长测；Linux 包由 Ubuntu runner 构建，未在 Linux 桌面实机跑过 GUI。
- AI 问答默认不配置云端模型：未配 Key 时提供明确标注「非大模型生成」的本地规则速览；BYOK 或本地 Ollama 需自行配置，真实付费模型长测未做。
- 系统要求：Windows 10/11 x64；Linux x86_64 需要 Electron 的 GTK3 / NSS / ALSA 等运行库。

## 验证

每个产物由 GitHub Actions `release.yml` 在同一 tag 提交上构建（Windows NSIS / 便携版在 `windows-latest`，AppImage / deb 在 `ubuntu-latest`），`SHA256SUMS.txt` 在发布 job 中统一计算并随 Release 上传。
