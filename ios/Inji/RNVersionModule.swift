import Foundation
import React
import os.log


@objc(VersionModule)
class VersionModule: RCTEventEmitter {
    private var tuvaliVersion: String = "unknown"
    
    @objc
    func setTuvaliVersion(_ version: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        do {
            tuvaliVersion = version
            os_log("Tuvali version - %{public}@", tuvaliVersion)
            resolver(tuvaliVersion)
        } catch let error {
            rejecter("SET_VERSION_ERROR", "Failed to set Tuvali version", error)
        }
    }
    
    /// Milliseconds since the phone started, counting sleep (CLOCK_MONOTONIC on Darwin). The
    /// holder can't change it, so the passcode wait (shared/passcodeLockout.ts) is measured on it
    /// rather than the wall clock.
    @objc
    func elapsedSinceBoot() -> NSNumber {
        return NSNumber(value: Double(clock_gettime_nsec_np(CLOCK_MONOTONIC)) / 1_000_000)
    }

    /// Which start of the phone this is (kern.bootsessionuuid), so a passcode wait begun before a
    /// restart is recognised even when the new time since boot has passed the old one.
    @objc
    func bootId() -> String {
        var size = 0
        guard sysctlbyname("kern.bootsessionuuid", nil, &size, nil, 0) == 0, size > 0 else {
            return ""
        }
        var buffer = [CChar](repeating: 0, count: size)
        guard sysctlbyname("kern.bootsessionuuid", &buffer, &size, nil, 0) == 0 else {
            return ""
        }
        return String(cString: buffer)
    }

    @objc
    override func supportedEvents() -> [String]! {
        return []
    }
    
    override static func requiresMainQueueSetup() -> Bool {
        return true
    }

    @objc
  override static func moduleName() -> String {
        return "VersionModule"
    }
}
