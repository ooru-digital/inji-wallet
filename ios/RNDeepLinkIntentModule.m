#import <Foundation/Foundation.h>
#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(DeepLinkIntent,NSObject)

RCT_EXTERN_METHOD(getDeepLinkIntentData:(NSString *)flowType resolve:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(resetDeepLinkIntentData:(NSString *)flowType)
// Synchronous, so the pass is set before the reload that follows it starts.
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(setLanguageRestartPass)
RCT_EXTERN_METHOD(takeLanguageRestartPass:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)

@end
