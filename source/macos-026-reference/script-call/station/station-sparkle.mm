#import <AppKit/AppKit.h>
#import <Sparkle/Sparkle.h>
#include <node_api.h>

@interface DeskUpdateDelegate : NSObject <SPUUpdaterDelegate>
@property(nonatomic,copy) void (^pending)(void);
@end
@implementation DeskUpdateDelegate
- (BOOL)updater:(SPUUpdater *)updater shouldPostponeRelaunchForUpdate:(SUAppcastItem *)item untilInvokingBlock:(void (^)(void))installHandler {
    self.pending = installHandler;
    return YES;
}
@end

static SPUStandardUpdaterController *controller;
static DeskUpdateDelegate *delegate;
static napi_value flag(napi_env env, bool value) {
    napi_value result;
    napi_get_boolean(env,value,&result);
    return result;
}
static napi_value start(napi_env env, napi_callback_info) {
    if (![NSThread isMainThread]) {
        napi_throw_error(env,nullptr,"Sparkle must start on the app's main thread.");
        return nullptr;
    }
    if (!controller) {
        delegate = [[DeskUpdateDelegate alloc] init];
        controller = [[SPUStandardUpdaterController alloc] initWithStartingUpdater:NO updaterDelegate:delegate userDriverDelegate:nil];
        [controller startUpdater];
        controller.updater.automaticallyDownloadsUpdates = NO;
    }
    return flag(env, controller != nil);
}
static napi_value check(napi_env env, napi_callback_info) {
    if (!(controller.updater.canCheckForUpdates)) return flag(env,false);
    [controller checkForUpdates:nil];
    return flag(env,true);
}
static napi_value hasPending(napi_env env, napi_callback_info) {
    return flag(env,delegate.pending != nil);
}
static napi_value install(napi_env env, napi_callback_info) {
    void (^action)(void) = delegate.pending;
    if (!action) return flag(env,false);
    delegate.pending = nil;
    action();
    return flag(env,true);
}
static napi_value init(napi_env env, napi_value exports) {
    const napi_property_descriptor methods[] = {
        {"start",nullptr,start,nullptr,nullptr,nullptr,napi_default,nullptr},
        {"check",nullptr,check,nullptr,nullptr,nullptr,napi_default,nullptr},
        {"hasPending",nullptr,hasPending,nullptr,nullptr,nullptr,napi_default,nullptr},
        {"install",nullptr,install,nullptr,nullptr,nullptr,napi_default,nullptr}
    };
    napi_define_properties(env,exports,sizeof(methods)/sizeof(methods[0]),methods);
    return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME,init)
