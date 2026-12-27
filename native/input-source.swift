import Carbon
import Foundation

/// 知了 Caps Lock「中英切换」helper。
///
/// macOS 的 Caps Lock 切换输入源由系统的 TextInputMenuAgent 处理，而它只对
/// 「激活的应用」生效。知了为了不切 Space，聊天窗 / 设置窗都是非激活 NSPanel，
/// 面板里按 Caps Lock 时系统不会切换输入源（菜单栏图标也不动）。
///
/// 面板里物理 Caps Lock 事件仍会到达页面（Chromium 只在 Caps Lock 点亮时发
/// keydown），所以渲染层把这次按键交给主进程，由本 helper 用 TIS API 切换
/// 当前输入源，等价于系统设置「用大写锁定键切换 ABC」。只有该设置显式关闭
/// (TISRomanSwitchState = 0) 或没有另一类输入源时才是 no-op。
///
/// 输出一行 JSON：{"ok":true,"from":"…","to":"…"} 或 {"ok":false,"reason":"…"}

func sourceProperty(_ source: TISInputSource, _ key: CFString) -> AnyObject? {
  guard let raw = TISGetInputSourceProperty(source, key) else { return nil }
  return Unmanaged<AnyObject>.fromOpaque(raw).takeUnretainedValue()
}

func sourceString(_ source: TISInputSource, _ key: CFString) -> String? {
  sourceProperty(source, key) as? String
}

func sourceBool(_ source: TISInputSource, _ key: CFString) -> Bool? {
  guard let value = sourceProperty(source, key) else { return nil }
  if let number = value as? NSNumber { return number.boolValue }
  return value as? Bool
}

func allInputSources() -> [TISInputSource] {
  guard let list = TISCreateInputSourceList(nil, false)?.takeRetainedValue() else { return [] }
  return list as? [TISInputSource] ?? []
}

/// 可选中的真实键盘输入源（排除 Emoji 等字符面板，以及不可选的输入法父项）。
func isSelectableKeyboardSource(_ source: TISInputSource) -> Bool {
  sourceString(source, kTISPropertyInputSourceCategory) == (kTISCategoryKeyboardInputSource as String)
    && sourceBool(source, kTISPropertyInputSourceIsEnabled) == true
    && sourceBool(source, kTISPropertyInputSourceIsSelectCapable) == true
}

func isLatinSource(_ source: TISInputSource) -> Bool {
  sourceBool(source, kTISPropertyInputSourceIsASCIICapable) ?? false
}

/// 系统设置里的「用大写锁定键切换…」。这个偏好没被用户改过时不在 plist 里，
/// 而 macOS 的默认行为就是开着，所以「不存在」按 true 处理；显式 0 才是关闭。
func capsLockSwitchEnabled() -> Bool {
  let key = "TISRomanSwitchState" as CFString
  let domains: [CFString] = [kCFPreferencesAnyApplication, "com.apple.HIToolbox" as CFString]
  for domain in domains {
    if let value = CFPreferencesCopyValue(
      key, domain, kCFPreferencesCurrentUser, kCFPreferencesAnyHost
    ) {
      if let number = value as? NSNumber { return number.intValue != 0 }
      return true
    }
  }
  return true
}

/// 系统按「最近用过的另一类输入源」切换。读取 AppleInputSourceHistory 的
/// 顺序给候选排序；匹配不到时仍按 TIS 列表顺序挑第一个，至少保证能切换。
func inputSourceHistory() -> [[String: Any]] {
  guard let raw = CFPreferencesCopyAppValue(
    "AppleInputSourceHistory" as CFString, "com.apple.HIToolbox" as CFString
  ) else { return [] }
  return raw as? [[String: Any]] ?? []
}

func historyRank(_ source: TISInputSource, _ history: [[String: Any]]) -> Int {
  let id = sourceString(source, kTISPropertyInputSourceID) ?? ""
  let name = sourceString(source, kTISPropertyLocalizedName) ?? ""
  for (index, entry) in history.enumerated() {
    if let mode = entry["Input Mode"] as? String, mode == id { return index }
    if let layout = entry["KeyboardLayout Name"] as? String, layout == name { return index }
    if let bundle = entry["Bundle ID"] as? String, bundle == id { return index }
  }
  return Int.max
}

func emit(_ payload: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
     let text = String(data: data, encoding: .utf8) {
    print(text)
    fflush(stdout)
  }
}

func failure(_ reason: String) -> Never {
  emit(["ok": false, "reason": reason])
  exit(1)
}

if !capsLockSwitchEnabled() {
  failure("caps-lock-switch-disabled")
}

guard let current = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else {
  failure("no-current-source")
}
guard let currentId = sourceString(current, kTISPropertyInputSourceID) else {
  failure("no-current-source-id")
}

let currentIsLatin = isLatinSource(current)
let wantLatin = !currentIsLatin
let history = inputSourceHistory()
let candidates = allInputSources().filter {
  isSelectableKeyboardSource($0) && isLatinSource($0) == wantLatin
}
guard !candidates.isEmpty else {
  failure(wantLatin ? "no-latin-source" : "no-non-latin-source")
}

let ranked = candidates.enumerated().map {
  (index: $0.offset, source: $0.element, rank: historyRank($0.element, history))
}
let target = ranked.min {
  $0.rank != $1.rank ? $0.rank < $1.rank : $0.index < $1.index
}?.source
guard let target = target, let targetId = sourceString(target, kTISPropertyInputSourceID) else {
  failure("no-target-source")
}

let status = TISSelectInputSource(target)
if status != noErr {
  failure("select-failed-\(status)")
}

emit(["ok": true, "from": currentId, "to": targetId])
