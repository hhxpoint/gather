# Gather 0.3.1

本地优先的文献阅读与管理工作台：SQLite 文献库与全文检索、流式 PDF 阅读器、七色批注与深链回跳笔记、术语表翻译与 AI 伴读（BYOK / Ollama / 本地规则速览）、查重与 GB/T 7714 引用，同时保留经过打磨的 Markdown 写作与文件安全底座。数据留在你自己的磁盘里，原始 PDF 字节不会被改写。

## 本版说明

- **0.3.1 是首个包含完整文献工作台的公开安装包**。它基于 tag `v0.3.1`（提交 `49a43761e87d746ae7f3324a20fcae6d58063cf3`）构建，包含 `v0.3.0` 之后的 16 处阅读器 / 检索 / 大纲问题修复，以及外部笔记在 2ms mtime 窗口内修改被漏检与并发覆盖的修复（详见仓库 `docs/DEBUG_LOG.md` P3-12 ~ P3-28）。
- 历史 `v0.3.0` tag（`39bceab`）与 `v0.1.0` 安装包均保留备查，未做移动或覆盖。

## 下载与校验

| 平台 | 文件 | 大小 |
| --- | --- | --- |
| Windows 10/11 x64（安装版，推荐） | [`Gather-Setup-0.3.1.exe`](https://github.com/hhxpoint/gather/releases/download/v0.3.1/Gather-Setup-0.3.1.exe) | 124,155,722 B（约 118.4 MiB） |
| Windows 10/11 x64（便携版） | [`Gather-Portable-0.3.1.exe`](https://github.com/hhxpoint/gather/releases/download/v0.3.1/Gather-Portable-0.3.1.exe) | 110,403,914 B（约 105.3 MiB） |
| Linux x86_64（AppImage） | [`Gather-0.3.1-linux-x86_64.AppImage`](https://github.com/hhxpoint/gather/releases/download/v0.3.1/Gather-0.3.1-linux-x86_64.AppImage) | 148,890,154 B（约 142.0 MiB） |
| Linux amd64（deb） | [`Gather-0.3.1-linux-amd64.deb`](https://github.com/hhxpoint/gather/releases/download/v0.3.1/Gather-0.3.1-linux-amd64.deb) | 115,469,296 B（约 110.1 MiB） |
| 全部 | [`SHA256SUMS.txt`](https://github.com/hhxpoint/gather/releases/download/v0.3.1/SHA256SUMS.txt) | 377 B |

| 文件 | SHA-256 |
| --- | --- |
| `Gather-Setup-0.3.1.exe` | `6c41b724a4b2df6d1d3654c04056c19d902e2936ca85ad4d129778c6b8cd6158` |
| `Gather-Portable-0.3.1.exe` | `e8d5ddc755635029b52fbd70ea00f2c6bcc3991382734ea3fb94e257c9906ecd` |
| `Gather-0.3.1-linux-x86_64.AppImage` | `3695a1993ae88f714d05d7e0388ab0b3dac642c30b5877bb267428c5dd5cd6e3` |
| `Gather-0.3.1-linux-amd64.deb` | `7c43e4e009dd78c8c9a88715d7abdb495b15ba31da1d5a9bae3ae6345930f743` |

```powershell
# Windows PowerShell
Get-FileHash .\Gather-Setup-0.3.1.exe -Algorithm SHA256
```

```bash
# Linux：把 SHA256SUMS.txt 与安装包放在同一目录
sha256sum -c SHA256SUMS.txt
chmod +x Gather-0.3.1-linux-x86_64.AppImage
```

## 快速上手

1. **Windows**：双击 `Gather-Setup-0.3.1.exe` 安装，或直接运行便携版。SmartScreen 提示时先核对 SHA-256，再选择「更多信息 → 仍要运行」。**Linux**：AppImage 加执行权限后运行，或 `sudo apt install ./Gather-0.3.1-linux-amd64.deb`。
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

- 四个安装包与 `SHA256SUMS.txt` 均由 GitHub Actions `release.yml`（run [`51498141034`](https://github.com/hhxpoint/gather/actions/runs/51498141034)）在同一 tag 提交 `49a4376` 上构建（Windows 包在 `windows-latest`，Linux 包在 `ubuntu-latest`），`SHA256SUMS.txt` 在发布 job 中统一计算上传。
- 发布后复核：四个包已从本 Release 实际下载到本机执行 `sha256sum -c SHA256SUMS.txt` 全部 `OK`，与 GitHub API `digest` 一致；`Gather-Setup-0.3.1.exe` 在本机 `/S` 覆盖安装后，`app.asar` 内版本为 `0.3.1`，隔离数据目录下 UI 与外部笔记 <2ms 修改/防覆盖冒烟通过，原有 `%APPDATA%\Gather` 元数据零改动。
