package io.mosip.residentapp;

import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;

public class RNDeepLinkIntentModule extends ReactContextBaseJavaModule {


  @Override
  public String getName() {
    return "DeepLinkIntent";
  }

  RNDeepLinkIntentModule(ReactApplicationContext context) {
    super(context);
  }

  @ReactMethod
  public void getDeepLinkIntentData(String flowType, Promise promise) {
    try {
      IntentData intentData = IntentData.getInstance();
      String result = intentData.getDataByFlow(flowType);
      promise.resolve(result);

    } catch (Exception e) {
      promise.reject("E_UNKNOWN", e.getMessage());
    }
  }

  @ReactMethod
  public void resetDeepLinkIntentData(String flowType) {
      IntentData intentData = IntentData.getInstance();
      intentData.resetDataByFlow(flowType);
  }

  // When the holder switches to or from Arabic, the app reloads its JavaScript to flip the layout
  // (react-native-restart), which forgets that the wallet was unlocked. Just before that reload
  // the language screen sets this pass; the reloaded app takes it once to skip the lock screen.
  // It lives only in this process's memory, so a real restart or a killed app never has it, and
  // it is only good for a few seconds.
  private static final long LANGUAGE_RESTART_PASS_MAX_AGE_MS = 15_000;
  private static volatile long languageRestartPassSetAt = 0;

  // Synchronous: the reload starts right after this call, and an asynchronous call could still be
  // queued when it does, so the pass was lost and switching to Arabic landed on the lock screen.
  @ReactMethod(isBlockingSynchronousMethod = true)
  public boolean setLanguageRestartPass() {
      languageRestartPassSetAt = android.os.SystemClock.elapsedRealtime();
      return true;
  }

  @ReactMethod
  public void takeLanguageRestartPass(Promise promise) {
      long setAt = languageRestartPassSetAt;
      languageRestartPassSetAt = 0;
      long age = android.os.SystemClock.elapsedRealtime() - setAt;
      promise.resolve(setAt != 0 && age >= 0 && age <= LANGUAGE_RESTART_PASS_MAX_AGE_MS);
  }

}

