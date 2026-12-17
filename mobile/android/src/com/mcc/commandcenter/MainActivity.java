package com.mcc.commandcenter;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.text.InputType;
import android.util.DisplayMetrics;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * MCC Command Center mobile client.
 *
 * A thin, full-screen WebView shell for the self-hosted control plane.
 * It stores the server URL and pairing token locally; the page itself is
 * served by the server, so the desktop and mobile clients share one source
 * of truth (tasks, approvals, artifacts).
 */
public class MainActivity extends Activity {
    private static final String PREFS = "mcc_prefs";
    private static final String KEY_URL = "server_url";
    private static final String KEY_TOKEN = "server_token";
    private static final String KEY_WIDTH = "layout_width";
    private static final String DEFAULT_URL = "http://YOUR_SERVER/";
    private static final String DEFAULT_TOKEN = "";
    private static final int DEFAULT_WIDTH = 980;
    private static final int REQ_FILE_CHOOSER = 1001;

    private WebView web;
    private FrameLayout root;
    private ValueCallback<Uri[]> fileCallback;
    private long lastBackPress = 0L;
    private int cornerTaps = 0;
    private long firstCornerTap = 0L;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        root = new FrameLayout(this);
        root.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.setBackgroundColor(0xFF0E1117);

        web = new WebView(this);
        web.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(web);
        setContentView(root);

        applyEdgeToEdge(root);
        configureWebView();

        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
        } else {
            web.loadUrl(getServerUrl());
        }
    }

    private void applyEdgeToEdge(final View rootView) {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            rootView.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                    Insets cut = insets.getInsets(WindowInsets.Type.displayCutout());
                    int left = Math.max(bars.left, cut.left);
                    int top = Math.max(bars.top, cut.top);
                    int right = Math.max(bars.right, cut.right);
                    int bottom = Math.max(bars.bottom, cut.bottom);
                    v.setPadding(left, top, right, bottom);
                    return insets;
                }
            });
        } else {
            rootView.setFitsSystemWindows(true);
        }
    }

    private int getLayoutWidth() {
        int w = getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt(KEY_WIDTH, DEFAULT_WIDTH);
        if (w < 640 || w > 3840) w = DEFAULT_WIDTH;
        return w;
    }

    private int computeScale() {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        return (int) Math.round(100.0 * dm.widthPixels / getLayoutWidth());
    }

    private void applyViewport() {
        WebSettings s = web.getSettings();
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        web.setInitialScale(computeScale());
    }

    private String getRawServerUrl() {
        SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String u = sp.getString(KEY_URL, DEFAULT_URL);
        if (u == null || u.trim().length() == 0) u = DEFAULT_URL;
        return u.trim();
    }

    private String getServerToken() {
        SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String t = sp.getString(KEY_TOKEN, DEFAULT_TOKEN);
        return t == null ? "" : t.trim();
    }

    private String getServerUrl() {
        String u = getRawServerUrl();
        String token = getServerToken();
        if (token.length() == 0 || u.contains("token=")) return u;
        return u + (u.contains("?") ? "&" : "?") + "token=" + Uri.encode(token);
    }

    @SuppressWarnings("deprecation")
    private void configureWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (Build.VERSION.SDK_INT >= 23 && request != null && request.isForMainFrame()) {
                    CharSequence desc = error == null ? "网络错误" : error.getDescription();
                    showOfflinePage(desc == null ? "网络错误" : desc.toString());
                }
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (Build.VERSION.SDK_INT < 23) {
                    showOfflinePage(description == null ? "网络错误" : description);
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
            }
        });

        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                try {
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    String token = getServerToken();
                    if (token.length() > 0) req.addRequestHeader("Authorization", "Bearer " + token);
                    String name = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    req.setTitle(name);
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalFilesDir(MainActivity.this, Environment.DIRECTORY_DOWNLOADS, name);
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    dm.enqueue(req);
                    Toast.makeText(MainActivity.this, "开始下载：" + name, Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "下载失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            }
        });

        applyViewport();
    }

    private void showOfflinePage(String detail) {
        String html = "<!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{background:#0e1117;color:#e6edf5;font-family:sans-serif;padding:28px;line-height:1.7}"
                + "h2{margin:0 0 8px}p,small{color:#8b97a8}code{color:#9db9ff}a{color:#9db9ff}</style></head><body>"
                + "<h2>无法连接控制中心</h2>"
                + "<p>" + (detail == null ? "" : detail) + "</p>"
                + "<p><small>" + getServerUrl() + "</small></p>"
                + "<p>请检查服务器地址与配对令牌：连点屏幕右上角三次 → 打开设置。</p>"
                + "<p><a href='" + getServerUrl() + "'>重试</a></p>"
                + "</body></html>";
        web.loadDataWithBaseURL(getServerUrl(), html, "text/html", "utf-8", null);
    }

    /** Triple-tap the top-right corner to open settings. */
    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (ev.getAction() == MotionEvent.ACTION_DOWN) {
            int w = getWindow().getDecorView().getWidth();
            if (ev.getX() > w - 120 && ev.getY() < 160) {
                long now = System.currentTimeMillis();
                if (now - firstCornerTap > 1600L) cornerTaps = 0;
                firstCornerTap = now;
                cornerTaps++;
                if (cornerTaps >= 3) {
                    cornerTaps = 0;
                    showSettings();
                    return true;
                }
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    private void showSettings() {
        float dp = getResources().getDisplayMetrics().density;
        int pad = (int) (18 * dp);

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, (int) (8 * dp), pad, 0);

        TextView l1 = new TextView(this);
        l1.setText("服务器地址（如 http://YOUR_SERVER/）");
        box.addView(l1);

        final EditText urlInput = new EditText(this);
        urlInput.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        urlInput.setText(getRawServerUrl());
        urlInput.setSelection(urlInput.getText().length());
        box.addView(urlInput);

        TextView l2 = new TextView(this);
        l2.setText("配对令牌（服务器 MCC_TOKEN）");
        l2.setPadding(0, (int) (14 * dp), 0, 0);
        box.addView(l2);

        final EditText tokenInput = new EditText(this);
        tokenInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        tokenInput.setText(getServerToken());
        box.addView(tokenInput);

        TextView l3 = new TextView(this);
        l3.setText("版式宽度（CSS px，默认 " + DEFAULT_WIDTH + "；越大越接近桌面布局）");
        l3.setPadding(0, (int) (14 * dp), 0, 0);
        box.addView(l3);

        final EditText widthInput = new EditText(this);
        widthInput.setInputType(InputType.TYPE_CLASS_NUMBER);
        widthInput.setText(String.valueOf(getLayoutWidth()));
        box.addView(widthInput);

        final AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("MCC 设置")
                .setView(box)
                .setPositiveButton("保存并重新加载", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface d, int which) {
                        String u = urlInput.getText().toString().trim();
                        if (u.length() == 0) u = DEFAULT_URL;
                        if (!u.startsWith("http://") && !u.startsWith("https://")) {
                            u = "http://" + u;
                        }
                        String token = tokenInput.getText().toString().trim();
                        int lw = DEFAULT_WIDTH;
                        try {
                            lw = Integer.parseInt(widthInput.getText().toString().trim());
                        } catch (Exception ignored) { }
                        if (lw < 640 || lw > 3840) lw = DEFAULT_WIDTH;

                        getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                                .putString(KEY_URL, u)
                                .putString(KEY_TOKEN, token)
                                .putInt(KEY_WIDTH, lw)
                                .apply();
                        applyViewport();
                        web.loadUrl(getServerUrl());
                    }
                })
                .setNeutralButton("恢复默认", null)
                .setNegativeButton("取消", null)
                .create();

        dialog.setOnShowListener(new DialogInterface.OnShowListener() {
            @Override
            public void onShow(DialogInterface d) {
                dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                                .putString(KEY_URL, DEFAULT_URL)
                                .putString(KEY_TOKEN, DEFAULT_TOKEN)
                                .putInt(KEY_WIDTH, DEFAULT_WIDTH)
                                .apply();
                        urlInput.setText(DEFAULT_URL);
                        tokenInput.setText(DEFAULT_TOKEN);
                        widthInput.setText(String.valueOf(DEFAULT_WIDTH));
                        applyViewport();
                        web.loadUrl(getServerUrl());
                    }
                });
            }
        });
        dialog.show();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER && fileCallback != null) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                result = new Uri[] { data.getData() };
            }
            fileCallback.onReceiveValue(result);
            fileCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastBackPress < 2000L) {
            super.onBackPressed();
            return;
        }
        lastBackPress = now;
        Toast.makeText(this, "再按一次退出", Toast.LENGTH_SHORT).show();
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyViewport();
    }
}
