# 天工裁图

一个在本机浏览器中使用的图片裁剪工具。支持拖放、粘贴、逐张编辑和按文件夹批量裁剪。Windows 桌面快捷方式和网页使用同一枚裁剪框图标。

## Windows 单文件版

在 [GitHub Releases](https://github.com/beiyege-01/tiangong-crop/releases/latest) 下载 `TiangongCrop.exe`，双击即可打开本地裁剪界面。Windows x64 版本已内置 Python 和图像库，关闭服务窗口即可退出。

Agent 可以用同一个 EXE 查看指引、预览批次或执行裁剪。

```powershell
.\TiangongCrop.exe agent-guide
.\TiangongCrop.exe batch --dry-run
.\TiangongCrop.exe batch
```

项目根目录的 [AGENTS.md](AGENTS.md) 也随 Release 提供。运行 `TiangongCrop.exe licenses` 可查看内置组件的许可说明。

## 从源码启动

使用 Python 3.10 或更高版本。在项目目录运行以下 Windows 命令。

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe crop_server.py
```

双击项目里的 `启动-无损裁剪工具.cmd` 也可以启动，启动器优先使用项目的 `.venv`。运行一次 `install-shortcut.ps1` 可创建带图标的桌面快捷方式。默认地址为 `http://127.0.0.1:8790/`。在其他系统中可用 Python 启动服务或命令行批处理，桌面快捷方式安装脚本适用于 Windows。

## 构建 Windows EXE

在 Windows x64 上使用 64 位 Python 3.12 和独立虚拟环境。在上一步安装运行依赖后执行以下命令。成品位于 `dist/TiangongCrop.exe`。

```powershell
.\.venv\Scripts\python.exe -m pip install "PyInstaller>=6.11,<7"
.\.venv\Scripts\python.exe build-windows.py
```

## 保存位置

首次打开时，在「保存位置 → 设置保存根目录」粘贴一个完整的文件夹路径并点「应用」。可选择任意可写磁盘。预设比例的子目录会自动建好，自定义比例的目录在首次使用时创建。根目录以后仍可更改，后续成品保存到新位置。

例如 3:4 使用「3比4」，自由裁剪使用「自由比例」。已有「4比三」的旧目录可以继续使用，新目录统一使用「4比3」。保存重名文件时，工具会给新文件加上 `(2)`、`(3)` 等序号。

## 手动裁剪

1. 拖入一张图片，或使用「打开图片」、Ctrl+V，以及「浏览文件夹」中的图片列表。
2. 「新图自动匹配」从 15 个预设中选择接近原图的宽高比。可以对单张图片改选，也可以关闭自动匹配并使用固定比例或自定义比例。
3. 拖动选区、边缘或角点。滚轮缩放，拖动画布空白处平移，方向键微调，按住 Shift 每次移动 10 像素。也可以直接填写坐标和尺寸。
4. 「最大选区」可跨图片记忆，「居中」将当前选区移到图像中央。双击框内、按 Enter / Ctrl+S 或点「确认裁剪并保存」即可输出。

手动输出格式在「输出选项」里选择。预览会缩小，保存时按原图坐标切取像素。PNG 适用于 8 位、16 位整型图片，TIFF 支持更多像素类型。JPEG 输出会再次压缩。拖放或粘贴的图片在本机暂存在 `_uploads/`，服务正常重新启动时清理上次的临时副本。

## 批量裁剪

展开「批量处理文件夹」，填写输入目录、勾选裁剪方式并选择比例。可以先点「预览计划」查看数量与比例分布，再点「开始批量裁剪」。批量结果保存为 PNG，程序处理当前目录中的图片，逐张报告失败文件。

| 方式 | 取景规则 |
| --- | --- |
| 居中裁剪 | 默认取原图宽度约 80%，固定比例时高度最多约 90%，取整到可用像素后居中。 |
| 最大比例裁剪 | 在原图范围内取指定比例的最大选区，从左上角开始。自由比例取整张图。 |

批量比例可选「随原图自动匹配」或固定比例。输入文件夹后按 Enter 即可记住。Agent 运行 `python crop_batch.py` 会沿用界面中的输入目录、输出根目录、批量方式和比例。应用设置位于 Windows 的 `%LOCALAPPDATA%\TiangongCrop\settings.json`，其他系统使用用户配置目录。

命令行示例及逐文件 JSON 结果见 [Agent 使用说明](AGENTS.md)。源码采用 [MIT 许可证](LICENSE)。
