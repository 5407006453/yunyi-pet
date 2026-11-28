$git = 'C:\Users\GIGABYTE\AppData\Local\GitHubDesktop\app-3.6.11\resources\app\git\cmd\git.exe'
Set-Location 'G:\梦幻商人计算器'

Write-Host ''
Write-Host '=== 云驿灵宠 P0-D3 收尾：仓库状态（未提交，仅展示） ===' -ForegroundColor Cyan
Write-Host ''
Write-Host '分支 / 远端：'
& $git status -sb | Select-Object -First 1
Write-Host ''
Write-Host '最后一次提交（时间没变 = 这一轮一条 commit 都没打）：'
& $git --no-pager log -1 --date=iso --format='%h  %ad  %s'
Write-Host ('累计提交数：' + (& $git rev-list --count HEAD))
Write-Host ''
Write-Host '工作树变更：'
& $git -c core.quotepath=false status --short
Write-Host ''
Write-Host ('变更条数：' + (& $git status --short | Measure-Object).Count)
Write-Host '桌宠子工程是否被忽略：'
& $git -c core.quotepath=false check-ignore -v '梦幻云驿阁桌宠/src/shared/parse/tradeParser.ts'
Write-Host ''
Write-Host '红线：本轮只跑了 typecheck / build / 单测，没有 add、没有 commit、没有 push。' -ForegroundColor Yellow
