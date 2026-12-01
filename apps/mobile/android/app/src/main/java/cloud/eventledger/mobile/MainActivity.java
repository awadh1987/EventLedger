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
  private boolean ttsInitializing = false;
  private boolean ttsInitFailed = false;
  private int ttsInitGeneration = 0;
  private PendingSpeech pendingSpeech = null;
  private WebView cachedWebView = null;
  private String cachedVoiceKey = null;
  private Voice cachedVoice = null;
  private boolean cachedVoiceGenderMatched = false;
  private boolean cachedMaleAvailable = false;

  private static final String[] ARABIC_COUNTRY_RANK = {
    "YE", "SA", "AE", "OM", "KW", "QA", "BH", "JO", "001", "XA", "EG", "LB", "SY", "IQ"
  };
  private static final String[] ENGLISH_COUNTRY_RANK = { "US", "GB", "AU", "IN" };

  private static final String[] FEMALE_VOICE_NAME_HINTS = {
    "laila", "layla", "salma", "zariyah", "hoda", "fatima", "sana",
    "amany", "mouna", "noura", "mariam", "maryam", "samantha", "zira", "victoria", "karen"
  };

  private static final String[] MALE_VOICE_NAME_HINTS = {
    "hamed", "naayf", "naif", "shakir", "maged", "majed", "tarik", "tariq",
    "taim", "fahed", "saleh", "bassel", "moaz", "abdullah", "omar", "khalid",
    "ahmed", "hassan", "daniel", "alex", "thomas", "guy", "andrew", "brian"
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

  private static final class VoiceSelection {
    final Voice bestVoice;
    final boolean genderMatched;
    final boolean maleAvailable;

    VoiceSelection(Voice bestVoice, boolean genderMatched, boolean maleAvailable) {
      this.bestVoice = bestVoice;
      this.genderMatched = genderMatched;
      this.maleAvailable = maleAvailable;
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

  private static void shutdownTtsQuietly(TextToSpeech instance) {
    if (instance == null) {
      return;
    }
    try {
      instance.stop();
      instance.shutdown();
    } catch (Exception ignored) {
      // Ignore shutdown failures on previous/stale engine instance
    }
  }

  private void completeTtsInit(int generation, String enginePkg, int status) {
    PendingSpeech queued = null;
    boolean initOk = false;
    boolean shouldRetryGoogle = false;

    synchronized (ttsLock) {
      if (generation != ttsInitGeneration) {
        return;
      }
      if (status == TextToSpeech.SUCCESS && tts != null) {
        ttsReady = true;
        ttsInitializing = false;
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
            public void onStop(String utteranceId, boolean interrupted) {
              dispatchTtsEvent(cachedWebView, utteranceId, "stopped");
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
        ttsInitializing = false;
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
        if (res == null || (!res.startsWith("OK") && !"PENDING".equals(res))) {
          dispatchTtsEvent(cachedWebView, queued.utteranceId, res);
        }
      }
    }
  }

  private void initTtsEngine(final String enginePkg) {
    TextToSpeech oldTts;
    final int myGen;
    synchronized (ttsLock) {
      oldTts = tts;
      myGen = ++ttsInitGeneration;
      tts = null;
      ttsReady = false;
      ttsInitializing = true;
      ttsInitFailed = false;
      cachedVoiceKey = null;
      cachedVoice = null;
      cachedVoiceGenderMatched = false;
      cachedMaleAvailable = false;
    }
    shutdownTtsQuietly(oldTts);

    try {
      final int[] syncStatus = new int[] { Integer.MIN_VALUE };
      final TextToSpeech.OnInitListener listener =
        status -> {
          synchronized (ttsLock) {
            if (myGen != ttsInitGeneration) {
              return;
            }
            if (tts == null) {
              syncStatus[0] = status;
              return;
            }
          }
          completeTtsInit(myGen, enginePkg, status);
        };

      TextToSpeech created =
        enginePkg == null
          ? new TextToSpeech(getApplicationContext(), listener)
          : new TextToSpeech(getApplicationContext(), listener, enginePkg);

      int immediateStatus = Integer.MIN_VALUE;
      boolean stale = false;
      synchronized (ttsLock) {
        if (myGen != ttsInitGeneration) {
          stale = true;
        } else {
          tts = created;
          immediateStatus = syncStatus[0];
        }
      }
      if (stale) {
        shutdownTtsQuietly(created);
        return;
      }
      if (immediateStatus != Integer.MIN_VALUE) {
        completeTtsInit(myGen, enginePkg, immediateStatus);
      }
    } catch (Exception ex) {
      if (enginePkg == null) {
        initTtsEngine("com.google.android.tts");
        return;
      }
      PendingSpeech failedSpeech = null;
      synchronized (ttsLock) {
        if (myGen == ttsInitGeneration) {
          tts = null;
          ttsReady = false;
          ttsInitializing = false;
          ttsInitFailed = true;
          failedSpeech = pendingSpeech;
          pendingSpeech = null;
        }
      }
      if (failedSpeech != null) {
        dispatchTtsEvent(cachedWebView, failedSpeech.utteranceId, "unavailable");
      }
    }
  }

  private static boolean isLanguageMatch(Locale loc, boolean wantEnglish) {
    if (loc == null || loc.getLanguage() == null) {
      return false;
    }
    String lang = loc.getLanguage().toLowerCase(Locale.ROOT);
    if (wantEnglish) {
      return "en".equals(lang) || "eng".equals(lang);
    }
    return "ar".equals(lang)
      || "ara".equals(lang)
      || "arb".equals(lang)
      || "ars".equals(lang)
      || "arz".equals(lang)
      || "ayn".equals(lang)
      || "acq".equals(lang);
  }

  private static boolean hasWordToken(String lower, String word) {
    int idx = 0;
    int len = lower.length();
    int wLen = word.length();
    while (idx <= len - wLen) {
      int pos = lower.indexOf(word, idx);
      if (pos < 0) {
        return false;
      }
      boolean leftOk = pos == 0 || !Character.isLetterOrDigit(lower.charAt(pos - 1));
      int end = pos + wLen;
      boolean rightOk = end == len || !Character.isLetterOrDigit(lower.charAt(end));
      if (leftOk && rightOk) {
        return true;
      }
      idx = pos + 1;
    }
    return false;
  }

  private static String classifyVoiceGender(Voice v) {
    if (v == null) {
      return "UNKNOWN";
    }
    String name = v.getName() == null ? "" : v.getName().toLowerCase(Locale.ROOT);
    Set<String> features = v.getFeatures();

    // Check FEMALE first so "female" never matches "male"
    if (
      name.contains("#female")
        || name.contains("female")
        || hasWordToken(name, "woman")
        || name.contains("ar-xa-x-arc")
        || name.contains("ar-xa-x-arz")
        || name.contains("ar-xa-x-ara")
        || name.contains("wavenet-a")
        || name.contains("wavenet-d")
        || name.contains("standard-a")
        || name.contains("standard-d")
    ) {
      return "FEMALE";
    }
    for (String hint : FEMALE_VOICE_NAME_HINTS) {
      if (hasWordToken(name, hint)) {
        return "FEMALE";
      }
    }
    if (features != null) {
      for (String f : features) {
        if (f != null && f.toLowerCase(Locale.ROOT).contains("female")) {
          return "FEMALE";
        }
      }
    }

    // Check MALE second
    if (
      name.contains("#male")
        || name.contains("male_")
        || name.contains("-male")
        || name.contains("_male")
        || hasWordToken(name, "male")
        || hasWordToken(name, "man")
        || name.contains("ar-xa-x-ard")
        || name.contains("ar-xa-x-are")
        || name.contains("ar-xa-x-arb")
        || name.contains("wavenet-b")
        || name.contains("wavenet-c")
        || name.contains("standard-b")
        || name.contains("standard-c")
    ) {
      return "MALE";
    }
    for (String hint : MALE_VOICE_NAME_HINTS) {
      if (hasWordToken(name, hint)) {
        return "MALE";
      }
    }
    if (features != null) {
      for (String f : features) {
        if (f != null) {
          String lf = f.toLowerCase(Locale.ROOT);
          if (lf.contains("male") && !lf.contains("female")) {
            return "MALE";
          }
        }
      }
    }

    return "UNKNOWN";
  }

  private static VoiceSelection selectBestVoiceFromSet(Set<Voice> voices, String langTag, String gender) {
    if (voices == null || voices.isEmpty()) {
      boolean wantMale = "MALE".equalsIgnoreCase(gender);
      boolean wantFemale = "FEMALE".equalsIgnoreCase(gender);
      return new VoiceSelection(null, !wantMale && !wantFemale, false);
    }

    String cleanTag = langTag == null ? "" : langTag.trim().replace('_', '-');
    boolean wantEnglish = cleanTag.toLowerCase(Locale.ROOT).startsWith("en");
    boolean wantMale = "MALE".equalsIgnoreCase(gender);
    boolean wantFemale = "FEMALE".equalsIgnoreCase(gender);
    String wantCountry = "";
    try {
      if (!cleanTag.isEmpty()) {
        wantCountry = Locale.forLanguageTag(cleanTag).getCountry().toUpperCase(Locale.ROOT);
      }
    } catch (Exception ignored) {
      wantCountry = "";
    }
    String[] regionRank = wantEnglish ? ENGLISH_COUNTRY_RANK : ARABIC_COUNTRY_RANK;

    Voice best = null;
    int bestScore = Integer.MIN_VALUE;
    String bestGender = "UNKNOWN";
    boolean maleAvailable = false;

    for (Voice v : voices) {
      if (v == null || v.getLocale() == null || !isLanguageMatch(v.getLocale(), wantEnglish)) {
        continue;
      }
      Set<String> features = v.getFeatures();
      if (features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
        continue;
      }

      String vGender = classifyVoiceGender(v);
      if ("MALE".equals(vGender)) {
        maleAvailable = true;
      }

      int score = 0;
      if (wantMale) {
        if ("MALE".equals(vGender)) {
          score += 120;
        } else if ("UNKNOWN".equals(vGender)) {
          score += 15;
        }
      } else if (wantFemale) {
        if ("FEMALE".equals(vGender)) {
          score += 120;
        } else if ("UNKNOWN".equals(vGender)) {
          score += 40;
        }
      }

      String vCountry = v.getLocale().getCountry() == null ? "" : v.getLocale().getCountry().toUpperCase(Locale.ROOT);
      if (!wantCountry.isEmpty() && wantCountry.equals(vCountry)) {
        score += 30;
      }
      for (int i = 0; i < regionRank.length; i++) {
        if (regionRank[i].equals(vCountry)) {
          score += (regionRank.length - i) * 2;
          break;
        }
      }
      if (!v.isNetworkConnectionRequired()) {
        score += 12;
      }
      score += Math.max(0, Math.min(500, v.getQuality())) / 25;

      if (score > bestScore) {
        bestScore = score;
        best = v;
        bestGender = vGender;
      }
    }

    boolean genderMatched =
      (wantMale && "MALE".equals(bestGender))
        || (wantFemale && "FEMALE".equals(bestGender))
        || (!wantMale && !wantFemale);
    return new VoiceSelection(best, genderMatched, maleAvailable);
  }

  private boolean isArabicLocaleAvailableReadOnly() {
    Locale[] arCandidates = new Locale[] {
      Locale.forLanguageTag("ar-YE"),
      Locale.forLanguageTag("ar-SA"),
      Locale.forLanguageTag("ar-001"),
      Locale.forLanguageTag("ar-AE"),
      Locale.forLanguageTag("ar-EG"),
      Locale.forLanguageTag("ar-JO"),
      Locale.forLanguageTag("ar")
    };
    for (Locale candidate : arCandidates) {
      try {
        int avail = tts.isLanguageAvailable(candidate);
        if (avail != TextToSpeech.LANG_MISSING_DATA && avail != TextToSpeech.LANG_NOT_SUPPORTED) {
          return true;
        }
      } catch (Exception ignored) {
        // Continue checking fallback Arabic locales
      }
    }
    try {
      Set<Voice> voices = tts.getVoices();
      if (voices != null) {
        for (Voice v : voices) {
          if (v == null || v.getLocale() == null || !isLanguageMatch(v.getLocale(), false)) {
            continue;
          }
          Set<String> features = v.getFeatures();
          if (features != null && features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) {
            continue;
          }
          return true;
        }
      }
    } catch (Exception ignored) {
      // Ignore vendor engine errors
    }
    return false;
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
            Locale.forLanguageTag("ar-OM"),
            Locale.forLanguageTag("ar-KW"),
            Locale.forLanguageTag("ar-QA"),
            Locale.forLanguageTag("ar-BH"),
            Locale.forLanguageTag("ar-JO"),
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

    try {
      VoiceSelection sel = selectBestVoiceFromSet(tts.getVoices(), cleanTag, null);
      if (sel.bestVoice != null) {
        int voiceRes = tts.setVoice(sel.bestVoice);
        if (voiceRes != TextToSpeech.LANG_MISSING_DATA && voiceRes != TextToSpeech.LANG_NOT_SUPPORTED) {
          return "OK";
        }
      }
    } catch (Exception ignored) {
      // Ignore voice enumeration errors on vendor TTS engines
    }
    return isEnglish ? "MISSING_LANG:en" : "MISSING_LANG:ar";
  }

  private String speakInternal(String text, String langTag, float rate, String gender, String utteranceId) {
    String cleanText = text == null ? "" : text.trim();
    if (cleanText.isEmpty()) {
      dispatchTtsEvent(cachedWebView, utteranceId, "done");
      return "OK";
    }
    boolean needsInit = false;
    synchronized (ttsLock) {
      if ((tts == null && !ttsInitializing) || ttsInitFailed) {
        pendingSpeech = new PendingSpeech(cleanText, langTag, rate, gender, utteranceId);
        ttsInitializing = true;
        ttsInitFailed = false;
        needsInit = true;
      } else if (!ttsReady || tts == null) {
        pendingSpeech = new PendingSpeech(cleanText, langTag, rate, gender, utteranceId);
        return "PENDING";
      } else {
        String cleanTag = langTag == null ? "" : langTag.trim().replace('_', '-');
        String normGender = gender == null ? "" : gender.trim().toUpperCase(Locale.ROOT);
        String voiceKey = cleanTag + "|" + normGender;

        if (!voiceKey.equals(cachedVoiceKey)) {
          String langResult = resolveAndConfigureLanguage(cleanTag);
          if (!"OK".equals(langResult)) {
            return langResult;
          }
          cachedVoiceKey = voiceKey;
          cachedVoice = null;
          cachedVoiceGenderMatched = !"MALE".equals(normGender) && !"FEMALE".equals(normGender);
          cachedMaleAvailable = false;

          try {
            VoiceSelection sel = selectBestVoiceFromSet(tts.getVoices(), cleanTag, normGender);
            cachedMaleAvailable = sel.maleAvailable;
            if (sel.bestVoice != null) {
              int res = tts.setVoice(sel.bestVoice);
              if (res == TextToSpeech.SUCCESS) {
                cachedVoice = sel.bestVoice;
              }
            }
            cachedVoiceGenderMatched =
              "MALE".equals(normGender) ? (sel.genderMatched && cachedVoice != null) : sel.genderMatched;
          } catch (Exception ignored) {
            // Vendor engines may throw on voice enumeration; keep language default voice.
          }
        } else if (cachedVoice != null) {
          try {
            tts.setVoice(cachedVoice);
          } catch (Exception ignored) {
            // Keep active language default voice
          }
        }

        boolean wantMale = "MALE".equals(normGender);
        float clampedRate =
          (Float.isNaN(rate) || Float.isInfinite(rate) || rate <= 0f)
            ? 0.92f
            : Math.max(0.6f, Math.min(1.6f, rate));
        tts.setSpeechRate(clampedRate);
        float pitch = wantMale ? (cachedVoiceGenderMatched ? 0.98f : 0.86f) : 1.0f;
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
          if (tts == null || !ttsReady || ttsInitFailed) {
            out.put("ready", false);
            out.put("arabic", false);
            out.put("male", false);
            out.put("voice", "");
            return out.toString();
          }
          Set<Voice> voices = null;
          try {
            voices = tts.getVoices();
          } catch (Exception ignored) {
            voices = null;
          }
          boolean arabicOk = isArabicLocaleAvailableReadOnly();
          VoiceSelection arSel = selectBestVoiceFromSet(voices, "ar-SA", gender);
          VoiceSelection reqSel = selectBestVoiceFromSet(voices, langTag, gender);
          Voice active = reqSel.bestVoice;
          if (active == null) {
            try {
              active = tts.getVoice();
            } catch (Exception ignored) {
              active = null;
            }
          }
          out.put("ready", true);
          out.put("arabic", arabicOk || arSel.bestVoice != null);
          out.put("male", (arabicOk || arSel.bestVoice != null) && arSel.maleAvailable);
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
    TextToSpeech toShutdown;
    synchronized (ttsLock) {
      ttsInitGeneration++;
      pendingSpeech = null;
      toShutdown = tts;
      tts = null;
      ttsReady = false;
      ttsInitializing = false;
      cachedVoiceKey = null;
      cachedVoice = null;
    }
    shutdownTtsQuietly(toShutdown);
    super.onDestroy();
  }
}
