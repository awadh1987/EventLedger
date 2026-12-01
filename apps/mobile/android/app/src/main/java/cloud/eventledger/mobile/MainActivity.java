package cloud.eventledger.mobile;

import android.media.AudioAttributes;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import java.util.Locale;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
  private final Object ttsLock = new Object();
  private TextToSpeech tts;
  private boolean ttsReady = false;
  private boolean ttsInitFailed = false;
  private PendingSpeech pendingSpeech = null;

  private static final class PendingSpeech {
    final String text;
    final String langTag;
    final float rate;
    final String gender;
    final String utteranceId;

    PendingSpeech(String text, String langTag, float rate, String gender, String utteranceId) {
      this.text = text;
      this.langTag = langTag;
      this.rate = rate;
      this.gender = gender;
      this.utteranceId = utteranceId;
    }
  }

  private void dispatchTtsEvent(WebView targetWebView, String utteranceId, String status) {
    if (targetWebView == null || utteranceId == null) {
      return;
    }
    runOnUiThread(() -> {
      try {
        String js =
          "window.__elOnNativeTtsEvent && window.__elOnNativeTtsEvent("
            + JSONObject.quote(utteranceId)
            + ","
            + JSONObject.quote(status)
            + ");";
        targetWebView.evaluateJavascript(js, null);
      } catch (Exception ignored) {
        // Ignore evaluation errors if WebView is being destroyed
      }
    });
  }

  private String resolveAndConfigureLanguage(String langTag) {
    String cleanTag = langTag == null ? "" : langTag.trim().replace('_', '-');
    boolean isEnglish = cleanTag.toLowerCase(Locale.ROOT).startsWith("en");
    Locale[] candidates =
      isEnglish
        ? new Locale[] { Locale.US, Locale.ENGLISH }
        : new Locale[] {
            !cleanTag.isEmpty() ? Locale.forLanguageTag(cleanTag) : Locale.forLanguageTag("ar-YE"),
            Locale.forLanguageTag("ar-YE"),
            Locale.forLanguageTag("ar-SA"),
            Locale.forLanguageTag("ar-EG"),
            Locale.forLanguageTag("ar")
          };

    for (Locale candidate : candidates) {
      if (candidate == null || candidate.getLanguage() == null || candidate.getLanguage().isEmpty()) {
        continue;
      }
      int avail = tts.isLanguageAvailable(candidate);
      if (avail != TextToSpeech.LANG_MISSING_DATA && avail != TextToSpeech.LANG_NOT_SUPPORTED) {
        int setRes = tts.setLanguage(candidate);
        if (setRes != TextToSpeech.LANG_MISSING_DATA && setRes != TextToSpeech.LANG_NOT_SUPPORTED) {
          return "OK";
        }
      }
    }
    return isEnglish ? "MISSING_LANG:en" : "MISSING_LANG:ar";
  }

  private String speakInternal(String text, String langTag, float rate, String gender, String utteranceId) {
    String cleanText = text == null ? "" : text.trim();
    if (cleanText.isEmpty()) {
      return "OK";
    }
    synchronized (ttsLock) {
      if (tts == null || ttsInitFailed) {
        return "TTS_UNAVAILABLE";
      }
      if (!ttsReady) {
        pendingSpeech = new PendingSpeech(cleanText, langTag, rate, gender, utteranceId);
        return "PENDING";
      }
      String langResult = resolveAndConfigureLanguage(langTag);
      if (!"OK".equals(langResult)) {
        return langResult;
      }
      float clampedRate = Math.max(0.6f, Math.min(1.6f, rate));
      tts.setSpeechRate(clampedRate);
      float pitch = "MALE".equalsIgnoreCase(gender) ? 0.92f : 1.02f;
      tts.setPitch(pitch);

      Bundle params = new Bundle();
      params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);
      int speakCode = tts.speak(cleanText, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
      return speakCode == TextToSpeech.SUCCESS ? "OK" : "ERROR";
    }
  }

  private final class NativeTtsBridge {
    @JavascriptInterface
    public boolean isSupported() {
      synchronized (ttsLock) {
        return !ttsInitFailed && tts != null;
      }
    }

    @JavascriptInterface
    public String speak(String text, String langTag, float rate, String gender, String utteranceId) {
      return speakInternal(text, langTag, rate, gender, utteranceId);
    }

    @JavascriptInterface
    public void stop() {
      synchronized (ttsLock) {
        pendingSpeech = null;
        if (tts != null && ttsReady) {
          try {
            tts.stop();
          } catch (Exception ignored) {
            // Ignore stop failures on shutting down engine
          }
        }
      }
    }
  }

  @Override
  public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
    if (webView != null) {
      webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
      webView.addJavascriptInterface(new NativeTtsBridge(), "__elNativeTts");
    }

    try {
      tts =
        new TextToSpeech(
          getApplicationContext(),
          status -> {
            PendingSpeech queued = null;
            boolean initOk = false;
            synchronized (ttsLock) {
              if (status == TextToSpeech.SUCCESS && tts != null) {
                ttsReady = true;
                ttsInitFailed = false;
                initOk = true;
                try {
                  tts.setAudioAttributes(
                    new AudioAttributes.Builder()
                      .setUsage(AudioAttributes.USAGE_MEDIA)
                      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                      .build()
                  );
                } catch (Exception ignored) {
                  // Default stream remains active
                }
                tts.setOnUtteranceProgressListener(
                  new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {}

                    @Override
                    public void onDone(String utteranceId) {
                      dispatchTtsEvent(webView, utteranceId, "done");
                    }

                    @Override
                    public void onError(String utteranceId) {
                      dispatchTtsEvent(webView, utteranceId, "error");
                    }

                    @Override
                    public void onError(String utteranceId, int errorCode) {
                      dispatchTtsEvent(webView, utteranceId, "error");
                    }
                  }
                );
              } else {
                ttsReady = false;
                ttsInitFailed = true;
              }
              queued = pendingSpeech;
              pendingSpeech = null;
            }
            if (queued != null) {
              if (!initOk) {
                dispatchTtsEvent(webView, queued.utteranceId, "unavailable");
              } else {
                String res =
                  speakInternal(
                    queued.text,
                    queued.langTag,
                    queued.rate,
                    queued.gender,
                    queued.utteranceId
                  );
                if (!"OK".equals(res)) {
                  dispatchTtsEvent(webView, queued.utteranceId, res);
                }
              }
            }
          }
        );
    } catch (Exception ex) {
      synchronized (ttsLock) {
        tts = null;
        ttsReady = false;
        ttsInitFailed = true;
      }
    }

    getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
      @Override
      public void handleOnBackPressed() {
        WebView activeWebView = getBridge() != null ? getBridge().getWebView() : null;
        if (activeWebView == null) {
          moveTaskToBack(true);
          return;
        }
        activeWebView.evaluateJavascript(
          "(function(){ try { return (window.__elHandleAndroidBack && window.__elHandleAndroidBack()) ? 'HANDLED' : 'NONE'; } catch (e) { return 'NONE'; } })()",
          value -> {
            if (value != null && value.contains("HANDLED")) {
              return;
            }
            if (activeWebView.canGoBack()) {
              activeWebView.goBack();
            } else {
              moveTaskToBack(true);
            }
          }
        );
      }
    });
  }

  @Override
  public void onDestroy() {
    synchronized (ttsLock) {
      pendingSpeech = null;
      if (tts != null) {
        try {
          tts.stop();
          tts.shutdown();
        } catch (Exception ignored) {
          // Ignore TTS shutdown exceptions
        }
        tts = null;
      }
      ttsReady = false;
    }
    super.onDestroy();
  }
}
