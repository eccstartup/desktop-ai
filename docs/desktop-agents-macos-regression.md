# 桌面智能体 · 原生 helper 与 macOS 升级回归记录

> 对应计划：[desktop-agents-plan.md](archive/desktop-agents-plan.md)
> 对应实现：[desktop-agents-implementation.md](desktop-agents-implementation.md)

## 1. 原生组件的边界

- `native/desktop-spaces.swift` 编译成独立 helper：通过 `CGSMainConnectionID`、`CGSCopyManagedDisplaySpaces`、`CGSGetDisplayForUUID` 读取每个显示器当前 Space 和拓扑。主进程 `src/main/agents/desktop-space.ts` 只解析 JSON 并根据变化调和窗口。
- `native/space-window.mm` 编译成 N-API addon（`native/bin/zhiliao-space-window.node`），加载进 Electron 主进程：从 `BrowserWindow.getNativeWindowHandle()` 的 `NSView*` 取 `windowNumber`，用 `CGSAddWindowsToSpaces` / `CGSRemoveWindowsFromSpaces` 把窗口的 Space 成员关系收窄到目标 Space；`CGSMoveWindowsToManagedSpace` 作为缺少 add/remove 时的回退。
  - 之所以是 in-process addon 而不是 helper 进程：实测跨进程调用这些私有窗口 API 会被 WindowServer 忽略；只有窗口所属进程能修改自己的 Space 成员关系。
  - 私有符号同样用 `dlsym` 从 SkyLight / CoreGraphics 加载；主进程 JS 不直接调用这些符号。
- 两个原生组件的私有 API 都可能在 macOS 升级后失效。helper 失败时输出 `{"available":false,...}`；addon 缺失或 `available()` 为 false 时，`src/main/agents/space-window.ts` 回退到「固定所有 Space + 按活动 Space 显示 / 隐藏」。回退不会改写已保存的 presence 布局。
- **NSPanel 注意点**：`type: 'panel'` 的宠物 / 对话浮层 / 连线层窗口默认加入所有 Space，而且每次 `show()` 后可能重新加入所有 Space。所有显示路径（宠物 ready-to-show、对话浮层、舞台、连线层、截图后的恢复）都在显示后再次调用 `applyWindowSpacePolicy`。改窗口显示逻辑时不要把这一步删掉。
- 单智能体模式的全局窗口、`display:<id>` 回退键和 addon 不可用时，仍使用 `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })`；多智能体模式的 `space:<id>` 窗口则使用真实绑定。
- Node-API 头文件随仓库放在 `native/include/node/`，构建 addon 不依赖本机单独安装 Node 头文件。可用 `ZHILIAO_SPACE_DEBUG=1` 打印 `[知了] 窗口 Space 策略` / `绑定窗口到 Space` 日志。

## 2. 升级 / 公证流程（可选）

本地开发和开源自构建分发使用 `npm run pack`（本地固定自签名，不公证），**不需要 Developer ID**。下面仅给希望让用户下载后不触发 Gatekeeper 提示的发布者使用：

```bash
# 一次性：把公证凭据存进钥匙串（不要写进仓库）
xcrun notarytool store-credentials zhiliao-notary \
  --apple-id "you@example.com" --team-id "TEAMID" --password "app-specific-password"

# 先按本地流程构建出 .app（scripts/package.sh 会先构建 helper 和 addon）
npm run pack

# 用 Developer ID 重签、公证并 staple；可选生成并公证 DMG
export ZHILIAO_SIGN_IDENTITY='Developer ID Application: Your Name (TEAMID)'
export ZHILIAO_NOTARY_PROFILE='zhiliao-notary'
ZHILIAO_BUILD_DMG=1 npm run notarize
```

`scripts/notarize.sh` 依次做：

1. 单独给 `Contents/Resources/zhiliao-desktop-spaces` 做 hardened runtime 签名；
2. 优先用 electron-builder 自带的 `@electron/osx-sign` 给整个 app 逐个签嵌套组件（hardened runtime + Apple 时间戳 + `build/entitlements.mac.plist`）；找不到它时退回 `codesign --deep`；
3. 压缩成 zip 提交 `notarytool`，成功后 `stapler staple` 到 app；
4. 如设置 `ZHILIAO_BUILD_DMG=1`，从已公证的 app 生成 DMG，再对 DMG 签名、公证、staple。

验证：

```bash
codesign --verify --deep --strict --verbose=2 "dist/mac-arm64/知了.app"
codesign -dv --verbose=4 "dist/mac-arm64/知了.app"
spctl -a -vv "dist/mac-arm64/知了.app"
xcrun stapler validate "dist/mac-arm64/知了.app"
```

注意（仅公证发布）：

- ad-hoc / 本地自签名不能通过 Apple 公证；没有 Developer ID 时不要发布为已公证版本。
- 升级 helper 或 addon 后必须重新执行签名 / 公证，不能只替换 app 内的二进制。
- 分发版本还要确认 `Info.plist` 的权限说明没有被签名流程改动。

## 3. 回归记录

| 日期 | macOS | 机器 | helper | 单显示器 | 双显示器 / 独立 Space | 跨显示器 Space | 舞台逐桌面 | 休眠 / 唤醒 / 热插拔 | 公证 | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-16 | 26.7.3 (25G342) | Apple Silicon，单显示器，5 个 Space | helper `--once` 输出 `available:true`；addon `available()=true` | 自动测试、构建、打包与启动 / 设置页 smoke 通过；逐 Space 绑定实测：`space:3` 宠物窗口成员关系为 `[3]`，切到 Space 2970 后新窗口为 `[2970]`、旧窗口为 `[3]`，切回后恢复，App 没有自动切换 Space | 未验证 | 未验证 | 待手测 | 未验证 | 按自构建分发，不要求 Developer ID；公证脚本仅可选且未执行 | 本行只记录 base machine 上能验证的部分 |

## 4. 每次 macOS 大版本升级的检查单

- [ ] `npm run helper` 编译成功；`./native/bin/zhiliao-desktop-spaces --once` 输出 `available:true` 且 `displays[].currentSpaceId`、`spaces[]` 合理；`native/bin/zhiliao-space-window.node` 存在且主进程日志有「逐 Space 窗口绑定已启用」。
- [ ] 主进程日志没有「桌面 Space helper 不可用 / 逐 Space 窗口绑定 addon 不可用」以外的异常；任一组件缺失 / 失败时分别回退到 `display:<id>` 和「固定所有 Space + 按活动 Space 显示 / 隐藏」，已保存的显示布局不丢。
- [ ] 多智能体模式下，宠物 / 浮层 / 连线层 / 舞台窗口的 Space 成员关系都只有它所属的 Space；切换 Space 不会让 App 自己切换 Space；隐藏后再显示（含截图前的隐藏 / 恢复）仍留在原 Space。
- [ ] 多智能体模式下，两个独立 Space 各有一只宠物；切换 Space 后只显示该桌面的宠物 / 浮层 / 连线 / 子智能体舞台。
- [ ] 跨显示器 Space：宠物可跨显示器拖动，连线坐标系正确；不出现宠物闪到错误显示器。
- [ ] 同一个桌面有两个父任务同时派生子智能体：该桌面只有一个舞台，节点不锚定到另一个桌面；两个父任务分别在不同桌面时，各桌面各有一个舞台。
- [ ] 单智能体模式：知了在所有桌面同步显示；舞台仍只有一个，不因父任务来自不同桌面而复制出多个。
- [ ] 隐藏 / 重新显示宠物、切换模式、切换当前宠物后，舞台和连线随之隐藏 / 恢复，不留下孤儿窗口。
- [ ] 休眠 / 唤醒、拔插显示器、显示器重排后，没有错桌面宠物、悬空浮层或幽灵连线。
- [ ] 重新签名 / 公证后：`codesign --verify --deep --strict`、`spctl -a`、`stapler validate` 均通过；helper 和空间绑定 addon 都在 app 签名覆盖范围内。
- [ ] 记录本表新行，失败项写明复现步骤与是否回退到 Electron 显示器键。
