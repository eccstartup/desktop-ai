// 逐 Space 窗口绑定的原生 addon。
//
// Electron 主进程的窗口是进程自己拥有的 NSWindow；私有 Space API 只允许
// 窗口所属进程修改自己的窗口（跨进程调用会被 WindowServer 忽略）。
// 因此这里以 N-API addon 的形式加载进主进程，直接从 BrowserWindow 的
// NSView* 取 windowNumber，再调用 CGSAddWindowsToSpaces /
// CGSRemoveWindowsFromSpaces 把窗口的 Space 成员关系收窄到目标 Space。
//
// 注意：Electron 的 NSPanel（type: 'panel'）默认加入所有 Space，而且每次
// show() 后可能重新加入所有 Space；所以 JS 侧必须在每次显示窗口后再绑一次。
//
// 私有 API 全部通过 dlsym 隔离在本文件；缺失时 addon 的 available() 返回
// false，JS 侧回退到「setVisibleOnAllWorkspaces + 按活动 Space 显示/隐藏」。
#define NAPI_VERSION 8
#include <node_api.h>

#import <Cocoa/Cocoa.h>
#import <dlfcn.h>
#include <cstring>

namespace {

typedef int32_t (*MainConnectionFn)(void);
typedef void (*MoveWindowsToManagedSpaceFn)(int32_t, CFArrayRef, unsigned long long);
typedef CFArrayRef (*CopySpacesForWindowsFn)(int32_t, int32_t, CFArrayRef);
typedef CFArrayRef (*CopyManagedDisplaySpacesFn)(int32_t);
typedef void (*WindowsToSpacesFn)(int32_t, CFArrayRef, CFArrayRef);

struct PrivateSpaceApi {
  MainConnectionFn mainConnection = nullptr;
  MoveWindowsToManagedSpaceFn moveWindows = nullptr;
  CopySpacesForWindowsFn copySpacesForWindows = nullptr;
  CopyManagedDisplaySpacesFn copyManagedDisplaySpaces = nullptr;
  WindowsToSpacesFn addWindows = nullptr;
  WindowsToSpacesFn removeWindows = nullptr;
  bool ok = false;
};

PrivateSpaceApi& privateApi() {
  static PrivateSpaceApi api;
  static bool initialized = false;
  if (initialized) return api;
  initialized = true;
  const char* paths[] = {
    "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight",
    "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics"
  };
  for (const char* path : paths) {
    void* handle = dlopen(path, RTLD_NOW);
    if (!handle) continue;
    if (!api.mainConnection) {
      api.mainConnection =
          (MainConnectionFn)dlsym(handle, "CGSMainConnectionID");
    }
    if (!api.moveWindows) {
      api.moveWindows = (MoveWindowsToManagedSpaceFn)dlsym(
          handle, "CGSMoveWindowsToManagedSpace");
    }
    if (!api.copySpacesForWindows) {
      api.copySpacesForWindows = (CopySpacesForWindowsFn)dlsym(
          handle, "CGSCopySpacesForWindows");
    }
    if (!api.copyManagedDisplaySpaces) {
      api.copyManagedDisplaySpaces = (CopyManagedDisplaySpacesFn)dlsym(
          handle, "CGSCopyManagedDisplaySpaces");
    }
    if (!api.addWindows) {
      api.addWindows =
          (WindowsToSpacesFn)dlsym(handle, "CGSAddWindowsToSpaces");
    }
    if (!api.removeWindows) {
      api.removeWindows =
          (WindowsToSpacesFn)dlsym(handle, "CGSRemoveWindowsFromSpaces");
    }
  }
  api.ok = api.mainConnection != nullptr &&
           ((api.moveWindows != nullptr) ||
            (api.addWindows != nullptr && api.removeWindows != nullptr));
  return api;
}

// getNativeWindowHandle() 返回的 Buffer 里存的是 NSView* 指针值本身，
// 需要先解引用，不能直接把 Buffer 数据地址当成 NSView*。
NSWindow* windowFromHandle(napi_env env, napi_value value) {
  void* data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, value, &data, &length) != napi_ok) return nil;
  if (!data || length < sizeof(void*)) return nil;
  void* viewPointer = nullptr;
  memcpy(&viewPointer, data, sizeof(viewPointer));
  if (!viewPointer) return nil;
  NSView* view = (__bridge NSView*)viewPointer;
  NSWindow* window = nil;
  @try {
    window = [view window];
  } @catch (NSException* exception) {
    return nil;
  }
  return window;
}

CGWindowID windowIdFromHandle(napi_env env, napi_value value) {
  NSWindow* window = windowFromHandle(env, value);
  if (!window) return 0;
  return (CGWindowID)[window windowNumber];
}

napi_value makeBool(napi_env env, bool value) {
  napi_value out = nullptr;
  napi_get_boolean(env, value, &out);
  return out;
}

napi_value Available(napi_env env, napi_callback_info info) {
  (void)info;
  return makeBool(env, privateApi().ok);
}

// macOS 26 的 orderOut / orderFront 会留下隐式 CoreAnimation 动画：
// hide() 已经返回、isVisible() 也是 false 时，窗口还会以半透明残影留在屏幕上
// 约 0.2 秒。截图会把它拍进去，紧接着的 CGEvent 点击也会落到残影窗口上。
// 这些工具窗不需要系统开关动画，关掉之后 hide/show 才会立即生效。
napi_value DisableAnimations(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 1) return makeBool(env, false);
  NSWindow* window = windowFromHandle(env, argv[0]);
  if (!window) return makeBool(env, false);
  @try {
    [window setAnimationBehavior:NSWindowAnimationBehaviorNone];
  } @catch (NSException* exception) {
    return makeBool(env, false);
  }
  return makeBool(env, true);
}

napi_value BindToSpace(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  PrivateSpaceApi& api = privateApi();
  if (argc < 2 || !api.ok) return makeBool(env, false);
  CGWindowID windowId = windowIdFromHandle(env, argv[0]);
  double spaceId = 0;
  if (!windowId ||
      napi_get_value_double(env, argv[1], &spaceId) != napi_ok ||
      spaceId <= 0) {
    return makeBool(env, false);
  }
  int32_t connection = api.mainConnection();
  NSNumber* windowNumber = @(windowId);
  NSArray* windows = @[windowNumber];
  NSArray* targetSpaces = @[@(spaceId)];

  // 先把目标 Space 加进成员关系，再移除当前所在的其它 Space。
  // NSPanel 默认在所有 Space 上，仅做 move 不会移除这些成员关系。
  @try {
    if (api.copySpacesForWindows && api.addWindows && api.removeWindows) {
      CFArrayRef copied = api.copySpacesForWindows(
          connection, 7, (__bridge CFArrayRef)windows);
      NSArray* current = copied ? (__bridge_transfer NSArray*)copied : nil;
      api.addWindows(connection, (__bridge CFArrayRef)windows,
                     (__bridge CFArrayRef)targetSpaces);
      NSMutableArray<NSNumber*>* remove = [NSMutableArray array];
      for (NSNumber* number in current) {
        if (number.unsignedLongLongValue != (unsigned long long)spaceId) {
          [remove addObject:number];
        }
      }
      if (remove.count) {
        api.removeWindows(connection, (__bridge CFArrayRef)windows,
                          (__bridge CFArrayRef)remove);
      }
      return makeBool(env, true);
    }
    if (api.moveWindows) {
      api.moveWindows(connection, (__bridge CFArrayRef)windows,
                      (unsigned long long)spaceId);
      return makeBool(env, true);
    }
  } @catch (NSException* exception) {
    return makeBool(env, false);
  }
  return makeBool(env, false);
}

// 把窗口重新加入当前所有 Space。
//
// NSPanel 被 hide()（orderOut）后，WindowServer 会把它的显式 Space 成员关系
// 收敛到当时所在的那个 Space；Electron 的 setVisibleOnAllWorkspaces() 只设置
// collectionBehavior，重复调用并不会把它加回其它 Space。所以固定到所有 Space
// 的窗口每次 show() 之后都要用 CGSAddWindowsToSpaces 重新补全成员关系。
napi_value BindToAllSpaces(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  PrivateSpaceApi& api = privateApi();
  if (argc < 1 || !api.ok || !api.copyManagedDisplaySpaces || !api.addWindows) {
    return makeBool(env, false);
  }
  CGWindowID windowId = windowIdFromHandle(env, argv[0]);
  if (!windowId) return makeBool(env, false);
  int32_t connection = api.mainConnection();

  @try {
    CFArrayRef copied = api.copyManagedDisplaySpaces(connection);
    NSArray* displays = copied ? (__bridge_transfer NSArray*)copied : nil;
    NSMutableOrderedSet<NSNumber*>* spaceIds = [NSMutableOrderedSet orderedSet];
    for (NSDictionary* display in displays) {
      if (![display isKindOfClass:[NSDictionary class]]) continue;
      NSArray* spaces = display[@"Spaces"];
      if ([spaces isKindOfClass:[NSArray class]]) {
        for (NSDictionary* space in spaces) {
          if (![space isKindOfClass:[NSDictionary class]]) continue;
          NSNumber* sid = space[@"ManagedSpaceID"] ?: space[@"id64"];
          if ([sid isKindOfClass:[NSNumber class]] && sid.unsignedLongLongValue != 0) {
            [spaceIds addObject:sid];
          }
        }
      }
      NSDictionary* current = display[@"Current Space"];
      if ([current isKindOfClass:[NSDictionary class]]) {
        NSNumber* sid = current[@"ManagedSpaceID"] ?: current[@"id64"];
        if ([sid isKindOfClass:[NSNumber class]] && sid.unsignedLongLongValue != 0) {
          [spaceIds addObject:sid];
        }
      }
    }
    if (!spaceIds.count) return makeBool(env, false);
    NSArray* windows = @[@(windowId)];
    api.addWindows(connection, (__bridge CFArrayRef)windows,
                   (__bridge CFArrayRef)spaceIds.array);
    return makeBool(env, true);
  } @catch (NSException* exception) {
    return makeBool(env, false);
  }
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    {"available", nullptr, Available, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"disableAnimations", nullptr, DisableAnimations, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"bindToSpace", nullptr, BindToSpace, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
    {"bindToAllSpaces", nullptr, BindToAllSpaces, nullptr, nullptr, nullptr, napi_enumerable, nullptr}
  };
  napi_define_properties(env, exports,
                         sizeof(properties) / sizeof(properties[0]),
                         properties);
  return exports;
}

} // namespace

NAPI_MODULE_INIT() {
  return Init(env, exports);
}
