$ErrorActionPreference = 'Stop'
$name = '天工裁图'
$launcher = Join-Path $PSScriptRoot '启动-无损裁剪工具.cmd'
$sourceLauncher = $launcher
$exe = Join-Path $PSScriptRoot 'dist\TiangongCrop.exe'
if (Test-Path -LiteralPath $exe -PathType Leaf) { $launcher = $exe }
$icon = Join-Path $PSScriptRoot 'web\tiangong-crop.ico'
if (!(Test-Path -LiteralPath $launcher -PathType Leaf) -or !(Test-Path -LiteralPath $icon -PathType Leaf)) {
    throw '项目缺少启动脚本或图标文件'
}
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$path = Join-Path $desktop ($name + '.lnk')
$shell = New-Object -ComObject WScript.Shell
$legacy = Join-Path $desktop '天工开帧自用图片裁剪工具.lnk'
if (!(Test-Path -LiteralPath $path) -and (Test-Path -LiteralPath $legacy)) {
    $oldLink = $shell.CreateShortcut($legacy)
    if ($oldLink.TargetPath -in @($sourceLauncher, $exe)) {
        Move-Item -LiteralPath $legacy -Destination $path
    }
}
$link = $shell.CreateShortcut($path)
if ((Test-Path -LiteralPath $path) -and $link.TargetPath -notin @($sourceLauncher, $exe)) {
    throw "桌面上已有同名快捷方式指向其他位置：$path"
}
$link.TargetPath = $launcher
$link.WorkingDirectory = $PSScriptRoot
$link.IconLocation = "$icon,0"
$link.Description = $name
$link.Save()
Write-Output $path
