
package io.mosip.residentapp;

import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import android.os.SystemClock;
import android.provider.Settings;
import io.mosip.residentapp.BuildConfig;



public class RNVersionModule extends ReactContextBaseJavaModule {

    private static final String NAME = "VersionModule";

    // The context is needed to read the boot count (bootId); without it the call threw.
    public RNVersionModule(ReactApplicationContext reactContext) {
        super(reactContext);
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    public String getVersion() {
        return BuildConfig.TUVALI_LIB_VERSION;
    }

    /**
     * Milliseconds since the phone started, counting deep sleep. The holder can't change it, so
     * the passcode wait (shared/passcodeLockout.ts) is measured on it rather than the wall clock.
     */
    @ReactMethod(isBlockingSynchronousMethod = true)
    public double elapsedSinceBoot() {
        return (double) SystemClock.elapsedRealtime();
    }

    /**
     * Which start of the phone this is (the boot count), so a wait begun before a restart is
     * recognised even when the new time since boot has already passed the old one.
     */
    @ReactMethod(isBlockingSynchronousMethod = true)
    public String bootId() {
        try {
            return String.valueOf(Settings.Global.getInt(
                    getReactApplicationContext().getContentResolver(), Settings.Global.BOOT_COUNT));
        } catch (Exception e) {
            return "";
        }
    }

    @Override
    public String getName() {
        return NAME;
    }
}


