import Foundation
import React

@objc(DeepLinkIntent)
class RNDeepLinkIntentModule: NSObject, RCTBridgeModule {
  
  static func moduleName() -> String {
    return "DeepLinkIntent"
  }
  
  @objc func getDeepLinkIntentData(_ flowType: String, resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let intentData = IntentData.shared
    let result = intentData.getDataByFlow(flowType)
    resolve(result)
  }
  
  @objc func resetDeepLinkIntentData(_ flowType: String) {
    IntentData.shared.resetDataByFlow(flowType)
  }
  
  // When the holder switches to or from Arabic, the app reloads its JavaScript to flip the layout
  // (react-native-restart), which forgets that the wallet was unlocked. Just before that reload
  // the language screen sets this pass; the reloaded app takes it once to skip the lock screen.
  // It lives only in this process's memory, so a real restart or a killed app never has it, and
  // it is only good for a few seconds.
  private static let languageRestartPassMaxAge: TimeInterval = 15
  private static var languageRestartPassSetAt: TimeInterval?
  private static let languageRestartPassLock = NSLock()

  @objc func setLanguageRestartPass() {
    RNDeepLinkIntentModule.languageRestartPassLock.lock()
    RNDeepLinkIntentModule.languageRestartPassSetAt = ProcessInfo.processInfo.systemUptime
    RNDeepLinkIntentModule.languageRestartPassLock.unlock()
  }

  @objc func takeLanguageRestartPass(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    RNDeepLinkIntentModule.languageRestartPassLock.lock()
    let setAt = RNDeepLinkIntentModule.languageRestartPassSetAt
    RNDeepLinkIntentModule.languageRestartPassSetAt = nil
    RNDeepLinkIntentModule.languageRestartPassLock.unlock()
    guard let setAt = setAt else {
      resolve(false)
      return
    }
    let age = ProcessInfo.processInfo.systemUptime - setAt
    resolve(age >= 0 && age <= RNDeepLinkIntentModule.languageRestartPassMaxAge)
  }

  @objc static func requiresMainQueueSetup() -> Bool {
    return false
  }
}
