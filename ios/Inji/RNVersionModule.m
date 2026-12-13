#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(VersionModule, RCTEventEmitter)

RCT_EXTERN_METHOD(setTuvaliVersion:(NSString *)version
                  resolver:(RCTPromiseResolveBlock)resolver
                  rejecter:(RCTPromiseRejectBlock)rejecter)


// Milliseconds since the phone started; see VersionModule.elapsedSinceBoot.
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(elapsedSinceBoot)

// Which start of the phone this is; see VersionModule.bootId.
RCT_EXTERN__BLOCKING_SYNCHRONOUS_METHOD(bootId)

@end
