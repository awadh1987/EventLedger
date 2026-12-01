package cloud.eventledger.mobile;

import android.media.AudioAttributes;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import java.util.Locale;
import java.util.Set;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
  private final Object ttsLock = new Object();
  private TextToSpeech tts;
  private boolean ttsReady = false;
  private boolean ttsInitFailed = false;
  private PendingSpeech pendingSpeech = null;
  private WebView cachedWebView = null;
  private String cachedVoiceKey = null;
  private Voice cachedVoice = null;
  private boolean cachedVoiceGenderMatched = false;
  private boolean cachedMaleAvailable = false;

  /** Known male voice markers across Google, Samsung and vendor engines (best-effort, name based). */
  private static final String[] MALE_VOICE_HINTS = {
    "#male", "male_", "-male", "_male", "ar-xa-x-ard", "ar-xa-x-are", "naayf", "hamed", "maged", "tarik", "shakir"
  };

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

  private void dispatchTtsEvent(WebView fallbackWebView, String utteranceId, String status) {
    if (utteranceId == null) {
      return;
    }
    runOnUiThread(() -> {
      try {
        WebView targetWebView = getBridge() != null ? getBridge().getWebView() : null;
        if (targetWebView == null) {
          targetWebView = fallbackWebView != null ? fallbackWebView : cachedWebView;
        }
        if (targetWebView == null) {
          return;
        }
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

  private void initTtsEngine(final String enginePkg) {
    TextToSpeech oldTts;
    synchronized (ttsLock) {
      oldTts = tts;
      tts = null;
      ttsReady = false;
      ttsInitFailed = false;
      cachedVoiceKey = null;
      cachedVoice = null;
    }
    if (oldTts != null) {
      try {
        oldTts.stop();
        oldTts.shutdown();
      } catch (Exception ignored) {
        // Ignore shutdown failures on previous engine instance
      }
    }

    try {
      final TextToSpeech.OnInitListener listener =
        status -> {
          PendingSpeech queued = null;
          boolean initOk = false;
          boolean shouldRetryGoogle = false;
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
                    dispatchTtsEvent(cachedWebView, utteranceId, "done");
                  }

                  @Override
                  public void onError(String utteranceId) {
                    dispatchTtsEvent(cachedWebView, utteranceId, "error");
                  }

                  @Override
                  public void onError(String utteranceId, int errorCode) {
                    dispatchTtsEvent(cachedWebView, utteranceId, "error");
                  }
                }
              );
              queued = pendingSpeech;
              pendingSpeech = null;
            } else if (enginePkg == null) {
              shouldRetryGoogle = true;
            } else {
              ttsReady = false;
              ttsInitFailed = true;
              queued = pendingSpeech;
              pendingSpeech = null;
            }
          }

          if (shouldRetryGoogle) {
            initTtsEngine("com.google.android.tts");
            return;
          }

          if (queued != null) {
            if (!initOk) {
              dispatchTtsEvent(cachedWebView, queued.utteranceId, "unavailable");
            } else {
              String res =
                speakInternal(
                  queued.text,
                  queued.langTag,
                  queued.rate,
                  queued.gender,
                  queued.utteranceId
                );
              if (res == null || !res.startsWith("OK")) {
                dispatchTtsEvent(cachedWebView, queued.utteranceId, res);
              }
            }
          }
        };

      TextToSpeech created =
        enginePkg == null
          ? new TextToSpeech(getApplicationContext(), listener)
          : new TextToSpeech(getApplicationContext(), listener, enginePkg);
      synchronized (ttsLock) {
        if (!ttsInitFailed) {
          tts = created;
        }
      }
    } catch (Exception ex) {
      if (enginePkg == null) {
        initTtsEngine("com.google.android.tts");
        return;
      }
      PendingSpeech failedSpeech;
      synchronized (ttsLock) {
        tts = null;
        ttsReady = false;
        ttsInitFailed = true;
        failedSpeech = pendingSpeech;
        pendingSpeech = null;
      }
      if (failedSpeech != null) {
        dispatchTtsEvent(cachedWebView, failedSpeech.utteranceId, "unavailable");
      }
    }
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
            Locale.forLanguageTag("ar-001"),
            Locale.forLanguageTag("ar-AE"),
            Locale.forLanguageTag("ar-EG"),
            Locale.forLanguageTag("ar-JO"),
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

    String targetPrefix = isEnglish ? "en" : "ar";
    try {
      Set<Voice> voices = tts.getVoices();
      if (voices != null) {
        Voice fallbackVoice = null;
        for (Voice v : voices) {
          if (v == null || v.getLocale() == null) {
            continue;
          }
          String vLang = v.getLocale().getLanguage();
          if (vLang == null || !vLang.toLowerCase(Locale.ROOT).startsWith(targetPrefix)) {
            continue;
          }
          Set<String> features = v.getFeatures();
          if (features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
            continue;
          }
          fallbackVoice = v;
          if (!v.isNetworkConnectionRequired()) {
            break;
          }
        }
        if (fallbackVoice != null) {
          int voiceRes = tts.setVoice(fallbackVoice);
          if (voiceRes != TextToSpeech.LANG_MISSING_DATA && voiceRes != TextToSpeech.LANG_NOT_SUPPORTED) {
            return "OK";
          }
        }
      }
    } catch (Exception ignored) {
      // Ignore voice enumeration errors on vendor TTS engines
    }
    return isEnglish ? "MISSING_LANG:en" : "MISSING_LANG:ar";
  }

  private static boolean isMaleVoice(Voice v) {
    String name = v.getName() == null ? "" : v.getName().toLowerCase(Locale.ROOT);
    if (name.contains("female")) {
      return false;
    }
    for (String hint : MALE_VOICE_HINTS) {
      if (name.contains(hint)) {
        return true;
      }
    }
    Set<String> features = v.getFeatures();
    if (features != null) {
      for (String f : features) {
        String lf = f == null ? "" : f.toLowerCase(Locale.ROOT);
        if (lf.contains("male") && !lf.contains("female")) {
          return true;
        }
      }
    }
    return false;
  }

  private static boolean isFemaleVoice(Voice v) {
    String name = v.getName() == null ? "" : v.getName().toLowerCase(Locale.ROOT);
    return name.contains("female");
  }

  /**
   * Picks the most fluent installed voice for the active language, preferring the requested gender,
   * then the exact region, then offline voices and higher quality. Result is cached per lang+gender.
   * Must be called with ttsLock held and an initialised engine.
   */
  private void selectGenderVoice(String langTag, String gender) {
    String key = (langTag == null ? "" : langTag) + "|" + (gender == null ? "" : gender.toUpperCase(Locale.ROOT));
    boolean wantMale = "MALE".equalsIgnoreCase(gender);
    if (key.equals(cachedVoiceKey)) {
      if (cachedVoice != null) {
        try {
          tts.setVoice(cachedVoice);
        } catch (Exception ignored) {
          // keep language default
        }
      }
      return;
    }
    cachedVoiceKey = key;
    cachedVoice = null;
    cachedVoiceGenderMatched = !wantMale && !"FEMALE".equalsIgnoreCase(gender);
    cachedMaleAvailable = false;
    Locale active = null;
    try {
      Voice current = tts.getVoice();
      active = current != null ? current.getLocale() : null;
    } catch (Exception ignored) {
      active = null;
    }
    String cleanTag = langTag == null ? "" : langTag.trim().replace('_', '-');
    String wantLang = active != null && active.getLanguage() != null && !active.getLanguage().isEmpty()
      ? active.getLanguage().toLowerCase(Locale.ROOT)
      : (cleanTag.toLowerCase(Locale.ROOT).startsWith("en") ? "en" : "ar");
    String wantCountry = "";
    try {
      wantCountry = Locale.forLanguageTag(cleanTag).getCountry().toUpperCase(Locale.ROOT);
    } catch (Exception ignored) {
      wantCountry = "";
    }
    try {
      Set<Voice> voices = tts.getVoices();
      if (voices == null) {
        return;
      }
      Voice best = null;
      int bestScore = Integer.MIN_VALUE;
      boolean bestGenderMatch = false;
      for (Voice v : voices) {
        if (v == null || v.getLocale() == null) {
          continue;
        }
        String vLang = v.getLocale().getLanguage() == null ? "" : v.getLocale().getLanguage().toLowerCase(Locale.ROOT);
        if (!vLang.startsWith(wantLang)) {
          continue;
        }
        Set<String> features = v.getFeatures();
        if (features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
          continue;
        }
        boolean male = isMaleVoice(v);
        boolean female = isFemaleVoice(v);
        if (male) {
          cachedMaleAvailable = true;
        }
        boolean genderMatch = wantMale ? male : ("FEMALE".equalsIgnoreCase(gender) ? !male : true);
        int score = 0;
        if (genderMatch) {
          score += 100;
        }
        if (!wantMale && female && "FEMALE".equalsIgnoreCase(gender)) {
          score += 10;
        }
        String vCountry = v.getLocale().getCountry() == null ? "" : v.getLocale().getCountry().toUpperCase(Locale.ROOT);
        if (!wantCountry.isEmpty() && wantCountry.equals(vCountry)) {
          score += 20;
        }
        if (!v.isNetworkConnectionRequired()) {
          score += 5;
        }
        score += Math.max(0, Math.min(500, v.getQuality())) / 100;
        if (score > bestScore) {
          bestScore = score;
          best = v;
          bestGenderMatch = genderMatch;
        }
      }
      if (best != null && (bestGenderMatch || !wantMale)) {
        int res = tts.setVoice(best);
        if (res == TextToSpeech.SUCCESS) {
          cachedVoice = best;
        }
      }
      cachedVoiceGenderMatched = wantMale ? (bestGenderMatch && cachedVoice != null) : true;
    } catch (Exception ignored) {
      // Vendor engines may throw on voice enumeration; keep the language default voice.
    }
  }

  private String speakInternal(String text, String langTag, float rate, String gender, String utteranceId) {
    String cleanText = text == null ? "" : text.trim();
    if (cleanText.isEmpty()) {
      return "OK";
    }
    boolean needsInit = false;
    synchronized (ttsLock) {
      if (tts == null || ttsInitFailed) {
        pendingSpeech = new PendingSpeech(cleanText, langTag, rate, gender, utteranceId);
        needsInit = true;
      } else if (!ttsReady) {
        pendingSpeech = new PendingSpeech(cleanText, langTag, rate, gender, utteranceId);
        return "PENDING";
      } else {
        String langResult = resolveAndConfigureLanguage(langTag);
        if (!"OK".equals(langResult)) {
          return langResult;
        }
        selectGenderVoice(langTag, gender);
        boolean wantMale = "MALE".equalsIgnoreCase(gender);
        // Rate arrives pre-calibrated from the web layer (Arabic cadence + tone); only clamp here.
        float clampedRate = Math.max(0.6f, Math.min(1.6f, rate));
        tts.setSpeechRate(clampedRate);
        // Pitch shaping is only a secondary polish when the requested gender voice is not installed.
        float pitch = wantMale ? (cachedVoiceGenderMatched ? 0.97f : 0.84f) : 1.0f;
        tts.setPitch(pitch);

        Bundle params = new Bundle();
        params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId);
        int speakCode = tts.speak(cleanText, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
        if (speakCode != TextToSpeech.SUCCESS) {
          return "ERROR";
        }
        return wantMale && !cachedVoiceGenderMatched ? "OK:NO_MALE_VOICE" : "OK";
      }
    }
    if (needsInit) {
      runOnUiThread(() -> initTtsEngine(null));
      return "PENDING";
    }
    return "TTS_UNAVAILABLE";
  }

  private final class NativeTtsBridge {
    @JavascriptInterface
    public boolean isSupported() {
      return true;
    }

    @JavascriptInterface
    public String speak(String text, String langTag, float rate, String gender, String utteranceId) {
      return speakInternal(text, langTag, rate, gender, utteranceId);
    }

    @JavascriptInterface
    public String getVoiceDiagnostics(String langTag, String gender) {
      synchronized (ttsLock) {
        try {
          JSONObject out = new JSONObject();
          if (tts == null || !ttsReady) {
            out.put("ready", false);
            out.put("arabic", false);
            out.put("male", false);
            out.put("voice", "");
            return out.toString();
          }
          String langRes = resolveAndConfigureLanguage(langTag);
          boolean langOk = "OK".equals(langRes);
          if (langOk) {
            selectGenderVoice(langTag, gender);
          }
          Voice active = null;
          try {
            active = tts.getVoice();
          } catch (Exception ignored) {
            active = null;
          }
          out.put("ready", true);
          out.put("arabic", langOk);
          out.put("male", langOk && cachedMaleAvailable);
          out.put("voice", active != null && active.getName() != null ? active.getName() : "");
          return out.toString();
        } catch (Exception ex) {
          return "{\"ready\":false,\"arabic\":false,\"male\":false,\"voice\":\"\"}";
        }
      }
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
    this.cachedWebView = webView;
    if (webView != null) {
      webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
      webView.addJavascriptInterface(new NativeTtsBridge(), "__elNativeTts");
    }

    initTtsEngine(null);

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
