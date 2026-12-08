# 天工裁图 · Agent 使用说明

## Windows EXE 入口

下载发行版后，在 EXE 所在目录执行以下命令。仅下载 EXE 也可以用 `agent-guide` 读取本文件。

```powershell
.\TiangongCrop.exe agent-guide
.\TiangongCrop.exe batch --dry-run
.\TiangongCrop.exe batch
.\TiangongCrop.exe batch "D:\素材\待处理" --output "D:\成品" --mode max --ratio auto
```

EXE 的 `batch` 子命令和下文的 `crop_batch.py` 共用参数、用户设置、JSON 结果和退出码。双击 EXE 打开交互界面。

## 源码入口和用户选择

在本项目目录运行 `crop_batch.py`。它直接读取本地图片，使用与界面「批量处理文件夹」相同的函数。命令行可独立运行，无需启动网页服务或模拟鼠标。依赖安装见 [README](README.md)。

用户在界面点「应用」保存输出根目录；输入批量文件夹后按 Enter 或移开焦点即可记住该目录。勾选批量方式或更换批量比例也会保存当前选择。执行 `python crop_batch.py` 即可复用全部已保存设置。每次命令只覆盖显式传入的参数。若根目录尚未设置，请使用用户指定的绝对路径传给 `--output`，或让用户在界面填写。

下面示例使用 Windows PowerShell。已激活项目虚拟环境时可直接使用 `python`。将示例路径换成实际路径。

```powershell
# 查看界面中已选择的输入目录、模式、比例和输出位置
.\.venv\Scripts\python.exe crop_batch.py --dry-run

# 执行相同计划
.\.venv\Scripts\python.exe crop_batch.py

# 本次指定最大选区，每张自动匹配比例
.\.venv\Scripts\python.exe crop_batch.py "D:\素材\待处理" --output "D:\成品" --mode max --ratio auto

# 只处理点名的图片，也适用于重试失败文件
.\.venv\Scripts\python.exe crop_batch.py "D:\素材\甲.png" "D:\素材\乙.jpg" --mode center --ratio 3:4
```

## 裁剪规则

- `--mode center` 使用居中的默认选区。取宽度约 80%，固定比例时限高约 90%。`--mode max` 使用从左上角开始的最大选区，与编辑器的「最大选区」取景一致。
- `--ratio auto` 选择理论上保留面积最大的预设比例。`--ratio 3:4` 等固定比例对所有输入生效。也可用 `2.35:1` 或 `free`。自由比例配合 `max` 会选中整张图。
- 输入可混合多个文件和文件夹。文件夹仅扫描当前层，显式列出多个目录可覆盖多组素材。PNG、JPEG、TIFF、BMP、WebP、GIF 按可解码的静态图像处理。批量导出 PNG，保留支持的 8 位或 16 位整型像素。
- 输出位置由工具计算。相同比例和约分后的等价比例共用目录。原图和已有同名成品都会保留，重复执行成功项会产生带序号的新副本。

## 读取结果与重试

标准输出为一份 UTF-8 JSON。顶层的 `mode`、`ratio`、`out_dir` 是实际生效的选项，`total`、`succeeded`、`failed` 是计数。预览时 `succeeded` 表示能生成计划的图片数。`files` 每项包含 `source`、实际 `ratio`、像素坐标 `crop` 和比例目录 `directory`，执行成功时还会包含 `output`。失败项包含 `source` 和 `error`。

退出码 0 表示所有发现的输入处理成功，空文件夹返回 0 张。退出码 1 表示存在单文件错误，其余图片仍会处理。配置、目录或参数错误返回退出码 2。修复原因后，只向命令行传入失败项的 `source`。向用户报告成功数、失败数和实际输出根目录，可按需用 `output` 验证文件与选区尺寸。

需要隔离测试时，将环境变量 `TIANGONG_CROP_CONFIG` 指向临时配置文件，并把测试成品输出到临时目录。
