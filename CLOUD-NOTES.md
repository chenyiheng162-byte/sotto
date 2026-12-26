# CLOUD-NOTES：修复 main 上 CI 的 replay 检查

分支：`claude/fix-replay-check`。代码修复提交：`37db99c`（其后只有本笔记的提交）。

## 已完成
- 找到根因并在本地用模拟节点复现了与 CI 一字不差的报错。
- 修了页面和检查脚本，跑完下列测试。

## 进行中
- 无。

## 结论（根因）
页面和检查两边都有问题，都是 18c7690 加入备用节点后出现的：
1. 检查脚本的“节点连不上”只屏蔽了主节点 publicnode。CI 能连到 bnbchain.org 备用节点，链上读取成功，于是走到了解密那一步。
2. 解密这一步，Zama SDK 拿到节点网址后只用这一个节点（主节点），不走备用节点，所以失败，页面还把原因说成 relayer。真实用户在主节点挂掉时也会遇到。

## 改了哪些文件
- `web/src/lib/fhe-zama.ts`：公开解密改用带备用节点的读取通道；加密和用户解密仍按原样用主节点网址。
- `web/src/lib/fhe.ts`：传入该通道。
- `scripts/check-replay-page.mjs`：“节点连不上”屏蔽全部三个节点；期望文字和断言没有放宽；LIVE 模式新增“只屏蔽主节点仍应五项通过”。

## 跑过的测试
| 项目 | 改前 | 改后 |
|---|---|---|
| compile / abi（abi.ts 无差异） | 过 | 过 |
| npm test | 79/79 | 79/79 |
| typecheck / web:build | 过 | 过 |
| check-pages.sh（含 check-replay-page.mjs） | 1/1 过 | 2/2 过 |
| check:web（5 个流程） | 过 | 过 |
| 本地链 deploy:local、demo:local、flap:local | 未跑 | 3/3 过 |

模拟备用节点的临时脚本（未提交）：
- 改前：CI 的报错复现；SDK 的读取只打到主节点。
- 改后只屏蔽主节点：SDK 的 3 次合约版本读取打到了备用节点。模拟节点不完整，页面仍显示解密失败。
- 改后屏蔽全部节点：页面说节点连不上，符合期望。

本地环境的绕法（不在仓库里）：编译器下载站被拦，用 npm 上的 solc 0.8.27（wasm）放进 Hardhat 缓存；以 root 运行浏览器需加 `--no-sandbox`。沙箱里节点本来就连不上，所以改前本地的 check-pages 是通过的。

## 还没验证的
- 主节点挂掉时，经备用节点能否真正解密成功（需要真实节点和 relayer；可用 `LIVE=1 node scripts/check-replay-page.mjs <地址>`）。
- 主节点正常时的真实公开解密（改了这条路径，同样需要上面的 LIVE 检查）。
- GitHub 上的 CI 没跑：ci.yml 只在 main、ci/**、PR 或手动触发时运行。
- 没跑：openfour:fork、fork:flap、flap:simulate、check-web-fork.mjs（需要外网节点）。

## 没做
- 没推 main、没动 gh-pages、没开 PR。线上页面仍是旧版本。
- 主节点挂掉时，加密出价和用户解密仍只用主节点，这次没改。
