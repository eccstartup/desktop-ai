import Foundation
import CoreGraphics
import Darwin

/// 知了桌面 Space helper。
///
/// macOS 没有公开「每个显示器当前 Space」的 API；Electron 的 screen 只提供显示器。
/// 这里使用 CoreGraphics 的本地空间查询私有 API（CGSCopyManagedDisplaySpaces /
/// CGSMainConnectionID），并只把结果以稳定的 UUID / ManagedSpaceID 输出。
/// 私有调用隔离在本 helper 内，不进入主进程 JS；macOS 升级后失败会退回到 Electron 显示器键。

typealias MainConnectionFn = @convention(c) () -> Int32
typealias CopyManagedDisplaySpacesFn = @convention(c) (Int32) -> Unmanaged<CFArray>?
typealias GetDisplayForUUIDFn = @convention(c) (CFUUID?) -> CGDirectDisplayID

func openPrivateSymbols() -> (MainConnectionFn, CopyManagedDisplaySpacesFn, GetDisplayForUUIDFn)? {
  let paths = [
    "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight",
    "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics"
  ]
  for path in paths {
    guard let handle = dlopen(path, RTLD_NOW) else { continue }
    guard let mainSym = dlsym(handle, "CGSMainConnectionID"),
          let copySym = dlsym(handle, "CGSCopyManagedDisplaySpaces"),
          let uuidSym = dlsym(handle, "CGSGetDisplayForUUID") else { continue }
    let mainFn = unsafeBitCast(mainSym, to: MainConnectionFn.self)
    let copyFn = unsafeBitCast(copySym, to: CopyManagedDisplaySpacesFn.self)
    let uuidFn = unsafeBitCast(uuidSym, to: GetDisplayForUUIDFn.self)
    return (mainFn, copyFn, uuidFn)
  }
  return nil
}

func topology() -> [String: Any] {
  // dlopen 只做一次；之前每 500ms 重新 dlopen 四个符号，既白耗 CPU 也会累积引用。
  guard let (mainFn, copyFn, uuidFn) = privateSymbols else {
    return ["available": false, "error": "private Space API unavailable"]
  }
  let connection = mainFn()
  guard let raw = copyFn(connection)?.takeRetainedValue() as? [[String: Any]] else {
    return ["available": false, "error": "CGSCopyManagedDisplaySpaces returned empty"]
  }
  var displays: [[String: Any]] = []
  var spaceDisplays: [Int: [Int]] = [:]
  for item in raw {
    let identifier = String(describing: item["Display Identifier"] ?? "")
    let displayId: Int = {
      guard !identifier.isEmpty,
            let uuid = CFUUIDCreateFromString(kCFAllocatorDefault, identifier as CFString) else { return 0 }
      return Int(uuidFn(uuid))
    }()
    let current = item["Current Space"] as? [String: Any] ?? [:]
    let currentSpace = Int((current["ManagedSpaceID"] as? NSNumber)?.intValue ?? (current["id64"] as? NSNumber)?.intValue ?? 0)
    var spaceIds: [Int] = []
    if let list = item["Spaces"] as? [[String: Any]] {
      for s in list {
        let sid = Int((s["ManagedSpaceID"] as? NSNumber)?.intValue ?? (s["id64"] as? NSNumber)?.intValue ?? 0)
        if sid != 0 {
          spaceIds.append(sid)
          var ds = spaceDisplays[sid] ?? []
          if displayId != 0 && !ds.contains(displayId) { ds.append(displayId) }
          spaceDisplays[sid] = ds
        }
      }
    }
    if currentSpace != 0 {
      var ds = spaceDisplays[currentSpace] ?? []
      if displayId != 0 && !ds.contains(displayId) { ds.append(displayId) }
      spaceDisplays[currentSpace] = ds
    }
    displays.append([
      "displayId": displayId,
      "uuid": identifier,
      "currentSpaceId": currentSpace,
      "spaceIds": spaceIds
    ])
  }
  let spaces = spaceDisplays.keys.sorted().map { sid -> [String: Any] in
    [
      "spaceId": sid,
      "displayIds": spaceDisplays[sid] ?? []
    ]
  }
  return ["available": true, "displays": displays, "spaces": spaces]
}

func emit(_ data: Data) {
  if let text = String(data: data, encoding: .utf8) {
    print(text)
    fflush(stdout)
  }
}

let privateSymbols = openPrivateSymbols()
let watch = !CommandLine.arguments.contains("--once")
let parentPID = getppid()
var last = Data()
while true {
  // 主进程被强杀 / 崩溃时不会走到 stopSpaceMonitor，helper 不能继续常驻。
  // 父进程已经不在（被 launchd 收养）就自行退出。
  if getppid() != parentPID { break }
  // 命令行工具没有 runloop，Autorelease Pool 不会自己排空；每次轮询包一层，
  // 否则桥接出来的字典会一直攒着（跑一小时后实测能涨到 30+ MB）。
  autoreleasepool {
    let t = topology()
    guard let data = try? JSONSerialization.data(withJSONObject: t, options: [.sortedKeys]) else { return }
    // 只有变化才输出，避免主进程反复调和窗口
    if !watch || data != last {
      last = data
      emit(data)
    }
  }
  if !watch { break }
  usleep(500_000)
}
