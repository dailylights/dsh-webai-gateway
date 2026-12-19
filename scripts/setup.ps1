# 一键安装脚本（Windows PowerShell）：只做版本检查 + 执行官方 dsh plugin add
# 用法：powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 [-Profile web|desktop] [-Spec <安装源>] [-Yes]
param(
  [ValidateSet('web','desktop')]
  [string]$Profile = 'web',
  [string]$Spec = (Split-Path -Parent $PSScriptRoot),
  [switch]$Yes
)

$ErrorActionPreference = 'Stop'
function Fail($msg, $hint) { Write-Host "[X] $msg" -ForegroundColor Red; if ($hint) { Write-Host "    $hint" }; exit 1 }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail '未找到 node' '请安装 Node.js >= 22：https://nodejs.org/' }
$nodeVer = (& node -v).Trim()
$nodeMajor = [int](($nodeVer -replace '^v([0-9]+).*','$1'))
if ($nodeMajor -lt 22) { Fail "Node.js 版本过低（当前 $nodeVer，需要 >= 22）" '请升级 Node.js 后重试' }

if (-not (Get-Command dsh -ErrorAction SilentlyContinue)) { Fail '未找到 dsh 命令' '请先安装 DeepSeek Harness（DSH），并确认 dsh 在 PATH 中' }
$dshVer = ((& dsh --version 2>$null | Select-Object -First 1) -as [string]).Trim()
Write-Host "[i] Node $nodeVer · DSH $dshVer"
if ($dshVer -notmatch '^0\.3\.') { Write-Host "[!] 本插件声明 engines.dsh 为 >=0.3.0-rc.3 <0.4.0，当前 $dshVer 可能被拒绝。" -ForegroundColor Yellow }

Write-Host "[i] 即将执行：dsh plugin --profile $Profile add $Spec"
if (-not $Yes) {
  $ans = Read-Host '继续？[y/N]'
  if ($ans -notmatch '^(y|yes)$') { Write-Host '已取消。'; exit 0 }
}
& dsh plugin --profile $Profile add $Spec
if ($LASTEXITCODE -ne 0) { Fail 'dsh plugin add 失败' '检查上方错误信息；Desktop 用 -Profile desktop，web/手机桥用 -Profile web' }

@"

[OK] 安装命令已执行完成。下一步：
  1. 完全重启 DSH（Desktop 关掉应用重开；dsh web 重新执行启动命令），或按 Ctrl+R 重载界面。
  2. 左栏「插件」组应出现「DeepSeek V4」图标；也可在 设置 →「DeepSeek 网页版 V4」打开。
  3. 面板内先「登录」DeepSeek，再在「模型·路由 → 渠道与额度」添加其它渠道账号。
  4. DSH 里选择 auto 或任意模型开始对话；打开「总览」查看指标与防封水位。

  Desktop 注意：Desktop 使用 desktop profile；装到 web profile 界面里不会出现本插件。
  自检：dsh --profile $Profile --dump-config | Select-String 'deepseek-web-v4|deepseek-auto'
"@ | Write-Host
