package cloud.eventledger.mobile;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    if (getBridge() != null && getBridge().getWebView() != null) {
      getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
    }
    getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
      @Override
      public void handleOnBackPressed() {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) {
          moveTaskToBack(true);
          return;
        }
        webView.evaluateJavascript(
          "(function(){ try { return (window.__elHandleAndroidBack && window.__elHandleAndroidBack()) ? 'HANDLED' : 'NONE'; } catch (e) { return 'NONE'; } })()",
          value -> {
            if (value != null && value.contains("HANDLED")) {
              return;
            }
            if (webView.canGoBack()) {
              webView.goBack();
            } else {
              moveTaskToBack(true);
            }
          }
        );
      }
    });
  }
}
