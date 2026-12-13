
package io.mosip.residentapp;

import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import android.os.SystemClock;
import io.mosip.residentapp.BuildConfig;



public class RNVersionModule extends ReactContextBaseJavaModule {

    private static final String NAME = "VersionModule";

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

    @Override
    public String getName() {
        return NAME;
    }
}


