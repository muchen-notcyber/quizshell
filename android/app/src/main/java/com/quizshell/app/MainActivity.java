package com.quizshell.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ComponentCallbacks2;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.view.DisplayCutout;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JsResult;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 刷题壳 Android 主 Activity。
 * 负责 WebView 宿主生命周期、沉浸式窗口与 Insets 桥接、系统 TTS、文件选择/SAF 导出及
 * {@code ACTION_VIEW} 导入调度；局域网同步、WebDAV 客户端、热更新/解密引擎及 JS 桥接接口
 * 已拆分为同包下的 {@link LanSyncServer}、{@link WebDavHttpClient}、
 * {@link AssetAndUpdateEngine} 与 {@link AndroidJsBridge}。
 */
public class MainActivity extends Activity {

    private WebView webView;
    private long lastBackPressTime = 0;

    // 离线多音色 TTS（Sherpa-ONNX）：引擎链最优先，未就绪时回落系统原生 TTS / Web Speech
    private SherpaTtsManager sherpaTts = null;

    // 已拆分的同包核心组件
    private AssetAndUpdateEngine assetUpdateEngine = null;
    private LanSyncServer lanSyncServer = null;
    private WebDavHttpClient webDavHttpClient = null;
    private AndroidJsBridge jsBridge = null;

    // 学习记录备份：网页文件选择与原生保存对话框
    private static final int REQ_PICK_FILE = 1001;
    private static final int REQ_SAVE_FILE = 1002;

    // 「点开 .bank 文件唤起本应用」的待导入题库（ACTION_VIEW 传入，流式落盘临时文件防 OOM，单锁原子令牌隔离）
    private static final class PendingImportEntry {
        final long token;
        final File file;
        final long size;
        final String name;
        int activeReads = 0;
        boolean retired = false;

        PendingImportEntry(long token, File file, long size, String name) {
            this.token = token;
            this.file = file;
            this.size = size;
            this.name = name;
        }
    }

    private final Object pendingImportLock = new Object();
    private final AtomicLong pendingImportSeq = new AtomicLong(0);
    private PendingImportEntry pendingImport = null;

    private final ExecutorService ttsControlExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService importExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService saveExecutor = Executors.newSingleThreadExecutor();

    private ValueCallback<Uri[]> filePathCallback = null;
    private Uri pendingCameraPhotoUri = null;
    private File pendingCameraPhotoFile = null;
    private volatile String pendingSaveContent = null;

    private static final boolean FORCE_TABLET_EDITION = false; /* __FORCE_TABLET_FLAG__ */
    private static final String[] ALLOWED_ASSET_PACKAGES = new String[] {
        "com.quizshell.app",
        "com.quizshell.tablet"/* __EXTRA_ALLOWED_PACKAGE__ */
    };

    // 英文发音：Android 原生 TTS（WebView 的语音合成不保证可用，按需懒初始化）
    private volatile TextToSpeech tts = null;
    private volatile int ttsStatus = 0; // 0=未初始化/初始化中 1=就绪 -1=不可用
    private volatile boolean ttsInitRequested = false;
    private final AtomicLong nativeTtsSeq = new AtomicLong(0);
    private volatile String activeNativeUtteranceId = null;
    private final Object pendingTtsLock = new Object();
    private long pendingTtsSeq = 0L;
    private String pendingTtsText = null;
    private List<String> pendingTtsQueue = null;
    private float pendingTtsRate = 0.85f;
    private String pendingTtsUid = null;

    // 功耗与生命周期状态控制
    static final String PREF_NAME = "quizshell_prefs";
    private static final String PREF_LAST_WEB_CACHE_VER = "last_web_cache_ver";
    private boolean windowCutoutConfigured = false;
    private volatile boolean imeVisible = false;

    // 沉浸式安全区与软键盘高度缓存（CSS 独立像素），变化或页面加载后注入前端
    private volatile int lastSafeTopCss = -1;
    private volatile int lastSafeBottomCss = -1;
    private volatile int lastImeBottomCss = -1;

    boolean isTabletEdition() {
        return FORCE_TABLET_EDITION || "com.quizshell.tablet".equals(getPackageName());
    }

    boolean isPackageAllowed(String pkg) {
        if (pkg == null) return false;
        for (String allowedPkg : ALLOWED_ASSET_PACKAGES) {
            if (allowedPkg.equals(pkg)) {
                return true;
            }
        }
        return false;
    }

    void evaluateJs(String script) {
        if (webView != null && !isDestroyed()) {
            webView.evaluateJavascript(script, null);
        }
    }

    void reloadWebViewWithCacheVersion() {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (webView != null && assetUpdateEngine != null) {
                    String ver = assetUpdateEngine.buildWebCacheVersion();
                    try {
                        getSharedPreferences(PREF_NAME, MODE_PRIVATE)
                            .edit().putString(PREF_LAST_WEB_CACHE_VER, ver).apply();
                    } catch (Throwable ignored) {}
                    webView.clearCache(true);
                    webView.loadUrl("file:///android_asset/www/index.html?v=" + Uri.encode(ver));
                }
            }
        });
    }

    boolean requestSaveFile(final String filename, final String content, final String mimeType) {
        if (content == null) return false;
        pendingSaveContent = content;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType(mimeType != null && mimeType.length() > 0 ? mimeType : "application/octet-stream");
                    intent.putExtra(Intent.EXTRA_TITLE, filename != null ? filename : "backup.json");
                    startActivityForResult(intent, REQ_SAVE_FILE);
                } catch (Exception e) {
                    pendingSaveContent = null;
                    Toast.makeText(MainActivity.this, "无法打开保存界面", Toast.LENGTH_SHORT).show();
                }
            }
        });
        return true;
    }

    String getPendingImportInfoJson() {
        PendingImportEntry entry;
        synchronized (pendingImportLock) {
            entry = pendingImport;
        }
        if (entry == null || entry.file == null || !entry.file.isFile() || entry.size <= 0) return "";
        try {
            JSONObject jo = new JSONObject();
            jo.put("name", entry.name == null ? "题库包" : entry.name);
            jo.put("size", entry.size);
            jo.put("chunk", 262143); // 必须为 3 的倍数，防止分片 Base64 末尾产生 ==
            jo.put("token", entry.token);
            return jo.toString();
        } catch (Exception e) {
            return "";
        }
    }

    String readPendingImportChunk(int offset, int len, long token) {
        if (offset < 0 || len <= 0) return "";
        PendingImportEntry entry;
        synchronized (pendingImportLock) {
            entry = pendingImport;
            if (entry == null || (token > 0 && entry.token != token)) return "";
            entry.activeReads++;
        }
        try {
            File f = entry.file;
            if (f == null || !f.isFile()) return "";
            long fileLen = f.length();
            if (offset >= fileLen) return "";
            int toRead = (int) Math.min((long) len, fileLen - offset);
            if (toRead <= 0) return "";
            byte[] buf = new byte[toRead];
            try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
                raf.seek(offset);
                raf.readFully(buf);
                return Base64.encodeToString(buf, Base64.NO_WRAP);
            }
        } catch (Exception e) {
            return "";
        } finally {
            File toDelete = null;
            synchronized (pendingImportLock) {
                entry.activeReads--;
                if (entry.retired && entry.activeReads <= 0 && entry.file != null) {
                    toDelete = entry.file;
                }
            }
            if (toDelete != null && toDelete.exists()) {
                try { toDelete.delete(); } catch (Exception ignored) {}
            }
        }
    }

    String consumePendingImportEntry(long token) {
        PendingImportEntry old = null;
        boolean deleteNow = false;
        synchronized (pendingImportLock) {
            if (pendingImport == null) return "ok";
            if (token > 0 && pendingImport.token != token) {
                return "stale";
            }
            old = pendingImport;
            pendingImport = null;
            old.retired = true;
            deleteNow = (old.activeReads <= 0);
        }
        if (deleteNow && old != null && old.file != null && old.file.exists()) {
            try { old.file.delete(); } catch (Exception ignored) {}
        }
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    setIntent(new Intent(Intent.ACTION_MAIN));
                } catch (Exception ignored) {}
            }
        });
        return "ok";
    }

    String captureWebViewScreen() {
        try {
            final Object[] result = new Object[1];
            final CountDownLatch latch = new CountDownLatch(1);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (webView == null) return;
                        Bitmap raw = Bitmap.createBitmap(webView.getWidth(), webView.getHeight(), Bitmap.Config.ARGB_8888);
                        webView.draw(new Canvas(raw));
                        Bitmap bmp = raw;
                        int maxSide = Math.max(bmp.getWidth(), bmp.getHeight());
                        if (maxSide > 1600) {
                            float scale = 1600f / maxSide;
                            bmp = Bitmap.createScaledBitmap(raw,
                                    Math.round(raw.getWidth() * scale),
                                    Math.round(raw.getHeight() * scale), true);
                        }
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        bmp.compress(Bitmap.CompressFormat.JPEG, 85, bos);
                        result[0] = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                        if (bmp != raw) bmp.recycle();
                        raw.recycle();
                    } catch (Throwable t) {
                        android.util.Log.e("MainActivity", "captureScreen failed", t);
                    } finally {
                        latch.countDown();
                    }
                }
            });
            latch.await(3, TimeUnit.SECONDS);
            return (String) result[0];
        } catch (Throwable t) {
            return null;
        }
    }

    boolean sherpaSpeak(String text, double rate) {
        if (sherpaTts == null || text == null || text.trim().length() == 0) return false;
        float r = (rate >= 0.3 && rate <= 2.0) ? (float) rate : 0.85f;
        return sherpaTts.speak(text, r);
    }

    boolean sherpaSpeakQueue(String textsJson, double rate) {
        if (sherpaTts == null || textsJson == null || textsJson.length() == 0) return false;
        try {
            org.json.JSONArray arr = new org.json.JSONArray(textsJson);
            if (arr.length() == 0) return false;
            String[] list = new String[arr.length()];
            for (int i = 0; i < arr.length(); i++) list[i] = arr.optString(i, "");
            float r = (rate >= 0.3 && rate <= 2.0) ? (float) rate : 0.85f;
            return sherpaTts.speakQueue(list, r);
        } catch (Exception e) {
            return false;
        }
    }

    void sherpaStop() {
        if (sherpaTts != null) sherpaTts.stop();
    }

    String sherpaStatus() {
        return sherpaTts != null ? sherpaTts.statusJson() : "{}";
    }

    boolean sherpaLoadVoice(String voiceId) {
        return sherpaTts != null && sherpaTts.loadVoice(voiceId);
    }

    boolean sherpaDownloadVoice(String voiceId) {
        return sherpaTts != null && sherpaTts.downloadVoice(voiceId);
    }

    boolean sherpaDeleteVoice(String voiceId) {
        return sherpaTts != null && sherpaTts.deleteVoice(voiceId);
    }

    boolean speakSystemTts(String text, double rate) {
        if (text == null || text.trim().length() == 0) return false;
        ensureSystemTtsInit();
        float r = (rate >= 0.3 && rate <= 2.0) ? (float) rate : 0.85f;
        synchronized (pendingTtsLock) {
            if (ttsStatus == 0) {
                long seq = nativeTtsSeq.incrementAndGet();
                String uid = "quiz_tts_" + seq;
                pendingTtsSeq = seq;
                pendingTtsText = text;
                pendingTtsQueue = null;
                pendingTtsRate = r;
                pendingTtsUid = uid;
                activeNativeUtteranceId = uid;
                return true;
            }
        }
        TextToSpeech t = tts;
        if (t == null || ttsStatus != 1) return false;
        try {
            clearPendingTts();
            t.setSpeechRate(r);
            t.setPitch(1.0f);
            String uid = "quiz_tts_" + nativeTtsSeq.incrementAndGet();
            activeNativeUtteranceId = uid;
            t.speak(text, TextToSpeech.QUEUE_FLUSH, null, uid);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    boolean speakSystemTtsQueue(List<String> valid, double rate) {
        if (valid == null || valid.isEmpty()) return false;
        ensureSystemTtsInit();
        try {
            float r = (rate >= 0.3 && rate <= 2.0) ? (float) rate : 0.85f;
            synchronized (pendingTtsLock) {
                if (ttsStatus == 0) {
                    long batchSeq = nativeTtsSeq.incrementAndGet();
                    String lastId = "quiz_tts_last_" + batchSeq;
                    pendingTtsSeq = batchSeq;
                    pendingTtsText = null;
                    pendingTtsQueue = valid;
                    pendingTtsRate = r;
                    pendingTtsUid = lastId;
                    activeNativeUtteranceId = lastId;
                    return true;
                }
            }
            TextToSpeech t = tts;
            if (t == null || ttsStatus != 1) return false;
            clearPendingTts();
            try { t.stop(); } catch (Exception e) {}
            t.setSpeechRate(r);
            t.setPitch(1.0f);
            long batchSeq = nativeTtsSeq.incrementAndGet();
            String lastId = "quiz_tts_last_" + batchSeq;
            activeNativeUtteranceId = lastId;
            for (int i = 0; i < valid.size(); i++) {
                String id = (i == valid.size() - 1) ? lastId : ("quiz_tts_q_" + batchSeq + "_" + i);
                t.speak(valid.get(i), TextToSpeech.QUEUE_ADD, null, id);
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    void stopSystemTts() {
        stopSystemTtsAsync();
    }

    // Binder 音频服务可能阻塞；生命周期和同步 JS 桥只失效令牌，清理由独立线程执行。
    private void stopSystemTtsAsync() {
        final long stopSeq = nativeTtsSeq.incrementAndGet();
        clearPendingTts();
        final TextToSpeech current = tts;
        if (current == null) return;
        try {
            ttsControlExecutor.execute(() -> {
                if (nativeTtsSeq.get() != stopSeq || tts != current) return;
                try { current.stop(); } catch (Throwable ignored) {}
            });
        } catch (RejectedExecutionException ignored) {}
    }

    private void clearPendingTts() {
        synchronized (pendingTtsLock) {
            pendingTtsSeq = 0L;
            pendingTtsText = null;
            pendingTtsQueue = null;
            pendingTtsUid = null;
        }
    }

    private void dispatchPendingTtsIfReady() {
        final long seq;
        final String text;
        final List<String> queue;
        final float rate;
        final String uid;
        synchronized (pendingTtsLock) {
            seq = pendingTtsSeq;
            text = pendingTtsText;
            queue = pendingTtsQueue;
            rate = pendingTtsRate;
            uid = pendingTtsUid;
            pendingTtsSeq = 0L;
            pendingTtsText = null;
            pendingTtsQueue = null;
            pendingTtsUid = null;
        }
        if ((text == null && (queue == null || queue.isEmpty())) || seq != nativeTtsSeq.get()) {
            return;
        }
        TextToSpeech t = tts;
        if (ttsStatus == 1 && t != null) {
            try {
                t.setSpeechRate(rate);
                t.setPitch(1.0f);
                activeNativeUtteranceId = uid;
                if (queue != null && !queue.isEmpty()) {
                    try { t.stop(); } catch (Exception ignored) {}
                    for (int i = 0; i < queue.size(); i++) {
                        String id = (i == queue.size() - 1) ? uid : ("quiz_tts_q_" + seq + "_" + i);
                        t.speak(queue.get(i), TextToSpeech.QUEUE_ADD, null, id);
                    }
                } else if (text != null) {
                    t.speak(text, TextToSpeech.QUEUE_FLUSH, null, uid);
                }
                return;
            } catch (Exception ignored) {}
        }
        if (uid != null && uid.equals(activeNativeUtteranceId)) {
            notifyTtsFinished();
        }
    }

    /** 按需懒初始化系统 TextToSpeech（避免冷启动时拉起系统 TTS 后台进程）。 */
    private synchronized void ensureSystemTtsInit() {
        if (ttsInitRequested || isDestroyed()) return;
        ttsInitRequested = true;
        try {
            tts = new TextToSpeech(this, new TextToSpeech.OnInitListener() {
                @Override
                public void onInit(int status) {
                    int localStatus = -1;
                    if (status == TextToSpeech.SUCCESS && tts != null) {
                        try {
                            int result = tts.setLanguage(Locale.US);
                            localStatus = (result == TextToSpeech.LANG_MISSING_DATA || result == TextToSpeech.LANG_NOT_SUPPORTED) ? -1 : 1;
                            tts.setPitch(1.0f);
                            // 优选高质量离线美音音色：仅匹配 en-US，排除需要联网的音色，质量分最高者优先
                            if (localStatus == 1) {
                                try {
                                    Set<Voice> voices = tts.getVoices();
                                    Voice best = null;
                                    if (voices != null) {
                                        for (Voice v : voices) {
                                            if (v == null || v.getLocale() == null) continue;
                                            if (!"en".equals(v.getLocale().getLanguage())) continue;
                                            if (!"US".equals(v.getLocale().getCountry())) continue;
                                            Set<String> feats = v.getFeatures();
                                            if (feats != null && feats.contains("networkTts")) continue;
                                            if (best == null || v.getQuality() > best.getQuality()) best = v;
                                        }
                                    }
                                    if (best != null) tts.setVoice(best);
                                } catch (Exception e) {}
                                // 先注册 UtteranceProgressListener 再向外部公开 ttsStatus = 1，防止首句回调丢失
                                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                                    @Override
                                    public void onStart(String utteranceId) {}

                                    @Override
                                    public void onDone(String utteranceId) {
                                        if (utteranceId != null && utteranceId.equals(activeNativeUtteranceId)) {
                                            notifyTtsFinished();
                                        }
                                    }

                                    @SuppressWarnings("deprecation")
                                    @Override
                                    public void onError(String utteranceId) {
                                        if (utteranceId != null && utteranceId.equals(activeNativeUtteranceId)) {
                                            notifyTtsFinished();
                                        }
                                    }

                                    @Override
                                    public void onError(String utteranceId, int errorCode) {
                                        if (utteranceId != null && utteranceId.equals(activeNativeUtteranceId)) {
                                            notifyTtsFinished();
                                        }
                                    }
                                });
                            }
                        } catch (Exception e) {
                            localStatus = -1;
                        }
                    }
                    synchronized (pendingTtsLock) {
                        ttsStatus = localStatus;
                    }
                    dispatchPendingTtsIfReady();
                }
            });
        } catch (Throwable t) {
            synchronized (pendingTtsLock) {
                ttsStatus = -1;
            }
            dispatchPendingTtsIfReady();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // 初始化核心子组件
        assetUpdateEngine = new AssetAndUpdateEngine(this);
        lanSyncServer = new LanSyncServer(this);
        webDavHttpClient = new WebDavHttpClient();
        jsBridge = new AndroidJsBridge(this, assetUpdateEngine, lanSyncServer, webDavHttpClient);

        // 恢复平板横竖屏锁定设置（手持防晃）
        restoreSavedOrientation();

        // 初始化热更新覆盖层状态（含自动防变砖回滚校验）
        assetUpdateEngine.initHotUpdateState();

        // 沉浸式透明状态栏、导航栏与刘海/挖孔穿透（微信级完全沉浸）
        if (Build.VERSION.SDK_INT >= 21) {
            Window win = getWindow();
            win.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
            win.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            win.setStatusBarColor(Color.TRANSPARENT);
            win.setNavigationBarColor(Color.TRANSPARENT);
        }
        applyImmersiveFullscreen();

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#F5F8FD"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }
        setContentView(webView);
        setupInsetsBridge();

        // 创建离线 TTS 管理器（改为按需首次朗读或打开音色设置时延迟初始化，避免冷启动抢占 CPU）
        sherpaTts = new SherpaTtsManager(this, webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(true);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);

        // 版本感知的 WebView 缓存策略：常规冷启动复用 V8 字节码缓存降功耗，版本或热更新变动时自动清缓存
        String cacheVer = assetUpdateEngine.buildWebCacheVersion();
        try {
            SharedPreferences sp = getSharedPreferences(PREF_NAME, MODE_PRIVATE);
            String prevCacheVer = sp.getString(PREF_LAST_WEB_CACHE_VER, "");
            if (!cacheVer.equals(prevCacheVer)) {
                webView.clearCache(true);
                sp.edit().putString(PREF_LAST_WEB_CACHE_VER, cacheVer).apply();
            }
        } catch (Throwable ignored) {}
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setBlockNetworkImage(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);

        // 平板手写与全览优化：禁用原生过度滚动震荡，隐藏原生粗滚动条
        webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);

        // 锁定文字缩放为 100%，防止不同手机系统的字体大小设置导致界面布局变形
        settings.setTextZoom(100);

        // 禁用 Android 10+ 系统级强制深色模式反色
        if (Build.VERSION.SDK_INT >= 29) {
            settings.setForceDark(WebSettings.FORCE_DARK_OFF);
        }

        // Release/加固包强制禁用远程调试，仅在 Debuggable 构建允许 USB DevTools 调试
        if (Build.VERSION.SDK_INT >= 19) {
            boolean isDebuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            WebView.setWebContentsDebuggingEnabled(isDebuggable);
        }

        // 设置动态资源拦截与解密引擎：使得 APK 内部完全不存储任何明文题库文件
        webView.setWebViewClient(new WebViewClient() {
            private boolean isExactQuestionsAssetUrl(String rawUrl) {
                if (rawUrl == null) return false;
                String clean = rawUrl.split("\\?", 2)[0].split("#", 2)[0];
                return "file:///android_asset/www/questions.js".equals(clean);
            }

            private boolean handleNavUrl(String urlStr) {
                if (urlStr == null || urlStr.isEmpty()) return true;
                if (urlStr.startsWith("file:///android_asset/www/")) return false;
                if (urlStr.startsWith("http://") || urlStr.startsWith("https://")) {
                    try {
                        Intent ext = new Intent(Intent.ACTION_VIEW, Uri.parse(urlStr));
                        startActivity(ext);
                    } catch (Throwable ignored) {}
                }
                return true;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request == null || request.getUrl() == null) return true;
                return handleNavUrl(request.getUrl().toString());
            }

            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleNavUrl(url);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                if (request != null && request.getUrl() != null) {
                    String url = request.getUrl().toString();
                    if (isExactQuestionsAssetUrl(url)) {
                        byte[] data = assetUpdateEngine.getDecryptedEngineData();
                        return new WebResourceResponse("application/javascript", "UTF-8", new ByteArrayInputStream(data));
                    }
                    WebResourceResponse hot = assetUpdateEngine.serveHotUpdatedAsset(url);
                    if (hot != null) return hot;
                    WebResourceResponse enc = assetUpdateEngine.serveEncryptedAsset(url);
                    if (enc != null) return enc;
                }
                return super.shouldInterceptRequest(view, request);
            }

            @SuppressWarnings("deprecation")
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                if (isExactQuestionsAssetUrl(url)) {
                    byte[] data = assetUpdateEngine.getDecryptedEngineData();
                    return new WebResourceResponse("application/javascript", "UTF-8", new ByteArrayInputStream(data));
                }
                WebResourceResponse hot = assetUpdateEngine.serveHotUpdatedAsset(url);
                if (hot != null) return hot;
                WebResourceResponse enc = assetUpdateEngine.serveEncryptedAsset(url);
                if (enc != null) return enc;
                return super.shouldInterceptRequest(view, url);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                try {
                    if (view != null) {
                        ViewParent parent = view.getParent();
                        if (parent instanceof ViewGroup) {
                            ((ViewGroup) parent).removeView(view);
                        }
                        view.destroy();
                    }
                } catch (Throwable ignored) {}
                if (webView == view) {
                    webView = null;
                }
                if (!isFinishing() && !isDestroyed()) {
                    recreate();
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (FORCE_TABLET_EDITION || "com.quizshell.tablet".equals(getPackageName())) {
                    view.evaluateJavascript(
                        "document.body.classList.add('is-tablet-edition');document.body.setAttribute('data-platform','tablet');",
                        null
                    );
                }
                injectInsetsToWebView(true);
                // 首次朗读时才加载模型，首屏和返回前台不安排抢占 CPU 的自动预热。
            }
        });

        // 注册原生加密传输与设备交互接口（独立桥接类 AndroidJsBridge）
        webView.addJavascriptInterface(jsBridge, "__SecurityEngine");
        webView.addJavascriptInterface(jsBridge, "AndroidBridge");

        // 设置 WebChromeClient，支持原生 Alert/Confirm 弹窗作为兜底保障
        webView.setWebChromeClient(new WebChromeClient() {
            // 调试：网页 console 全量转发 logcat（排查音色面板交互问题）
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                android.util.Log.i("WebConsole", cm.message() + " @" + cm.sourceId() + ":" + cm.lineNumber());
                return true;
            }

            // 关键：让网页里的 <input type="file"> 真正拉起系统文件/图片/相机选择器
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                clearPendingCameraPhoto();

                boolean captureOnly = params != null && params.isCaptureEnabled();
                boolean wantsImage = captureOnly;
                if (!wantsImage && params != null && params.getAcceptTypes() != null) {
                    for (String t : params.getAcceptTypes()) {
                        if (t != null && t.toLowerCase(Locale.US).startsWith("image")) {
                            wantsImage = true;
                            break;
                        }
                    }
                }

                try {
                    if (wantsImage) {
                        cleanupStaleCameraCache();
                        Intent takePhoto = null;
                        try {
                            File camDir = new File(getCacheDir(), "camera");
                            if (!camDir.exists()) camDir.mkdirs();
                            String fileName = "capture_" + System.currentTimeMillis() + ".jpg";
                            File photoFile = new File(camDir, fileName);
                            Uri photoUri = Uri.parse("content://" + getPackageName() + ".fileprovider/" + fileName);

                            Intent camIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                            if (camIntent.resolveActivity(getPackageManager()) != null) {
                                camIntent.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
                                camIntent.setClipData(ClipData.newRawUri("photo", photoUri));
                                camIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                                pendingCameraPhotoFile = photoFile;
                                pendingCameraPhotoUri = photoUri;
                                takePhoto = camIntent;
                            }
                        } catch (Exception ignored) {
                            clearPendingCameraPhoto();
                        }

                        if (captureOnly && takePhoto != null) {
                            startActivityForResult(takePhoto, REQ_PICK_FILE);
                            return true;
                        }

                        Intent pickIntent = new Intent(Intent.ACTION_GET_CONTENT);
                        pickIntent.addCategory(Intent.CATEGORY_OPENABLE);
                        pickIntent.setType("image/*");

                        Intent chooser = Intent.createChooser(pickIntent, "拍照或选择图片");
                        if (takePhoto != null) {
                            chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { takePhoto });
                        }
                        startActivityForResult(chooser, REQ_PICK_FILE);
                        return true;
                    }

                    // 非图片场景用 */* 打开可浏览任意文件，避免部分机型把 .json/.bank 识别为未知类型而隐藏
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_PICK_FILE);
                    return true;
                } catch (Exception e) {
                    clearPendingCameraPhoto();
                    if (filePathCallback != null) {
                        try { filePathCallback.onReceiveValue(null); } catch (Throwable ignored) {}
                        filePathCallback = null;
                    }
                    Toast.makeText(MainActivity.this, "未找到可用的文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                if (isFinishing() || isDestroyed()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle("提示")
                    .setMessage(message)
                    .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            result.confirm();
                        }
                    })
                    .setOnCancelListener(new DialogInterface.OnCancelListener() {
                        @Override
                        public void onCancel(DialogInterface dialog) {
                            result.cancel();
                        }
                    })
                    .setCancelable(false)
                    .create()
                    .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                if (isFinishing() || isDestroyed()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle("确认")
                    .setMessage(message)
                    .setPositiveButton("确定", new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            result.confirm();
                        }
                    })
                    .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                        @Override
                        public void onClick(DialogInterface dialog, int which) {
                            result.cancel();
                        }
                    })
                    .setOnCancelListener(new DialogInterface.OnCancelListener() {
                        @Override
                        public void onCancel(DialogInterface dialog) {
                            result.cancel();
                        }
                    })
                    .setCancelable(false)
                    .create()
                    .show();
                return true;
            }
        });

        // 加载本地 assets 中的网页应用（绑定版本与热更新号，常态复用 V8 缓存，升级/热更立即刷新）
        webView.loadUrl("file:///android_asset/www/index.html?v=" + Uri.encode(cacheVer));

        // 冷启动：若由「打开题库文件」唤起，读取文件并待网页取用
        handleViewIntent(getIntent());
    }

    @Override
    protected void onStart() {
        super.onStart();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            // 请求现有页面重绘，不 reload，不清空输入或题目状态。
            webView.postInvalidateOnAnimation();
        }
        applyImmersiveFullscreen();
    }

    @Override
    protected void onPause() {
        stopSystemTtsAsync();
        try { if (sherpaTts != null) sherpaTts.stop(); } catch (Throwable ignored) {}
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onStop() {
        try {
            if (sherpaTts != null) {
                sherpaTts.onBackground();
            }
        } catch (Throwable ignored) {}
        super.onStop();
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN && assetUpdateEngine != null) {
            // 题库解密数据已载入 WebView JS 堆，界面隐藏后释放 Java 层双份缓存
            assetUpdateEngine.clearDecryptedDataCache();
        }
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW
                || level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
            try {
                if (sherpaTts != null) {
                    sherpaTts.trimMemory();
                }
            } catch (Throwable ignored) {}
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveFullscreen();
        }
    }

    /**
     * 启用微信级完全沉浸全屏：隐藏状态栏与导航栏，边缘滑动临时呼出透明浮层并自动收起，
     * Android 9+ 允许内容延伸至刘海/打孔屏短边区域，彻底消灭上下黑边。
     */
    public void applyImmersiveFullscreen() {
        try {
            Window window = getWindow();
            if (window == null) return;
            if (!windowCutoutConfigured) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    WindowManager.LayoutParams lp = window.getAttributes();
                    lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                    window.setAttributes(lp);
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    window.setDecorFitsSystemWindows(false);
                }
                windowCutoutConfigured = true;
            }
            if (imeVisible) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController controller = window.getInsetsController();
                if (controller != null) {
                    controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                }
            } else {
                View decorView = window.getDecorView();
                if (decorView != null) {
                    @SuppressWarnings("deprecation")
                    int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
                    decorView.setSystemUiVisibility(flags);
                }
            }
        } catch (Throwable ignored) {}
    }

    /**
     * 监听系统 WindowInsets，实时采集真实刘海安全区与软键盘高度（IME），
     * 转换为 CSS 独立像素后注入前端，实现全屏沉浸同时避让挖孔且防止软键盘遮挡输入框。
     */
    private void setupInsetsBridge() {
        try {
            final View rootView = getWindow().getDecorView();
            if (rootView == null) return;
            rootView.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    if (insets != null) {
                        float density = getResources().getDisplayMetrics().density;
                        if (density <= 0f) density = 1f;
                        int topPx = 0;
                        int bottomPx = 0;
                        int imePx = 0;

                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            Insets cutout = insets.getInsets(WindowInsets.Type.displayCutout());
                            Insets ime = insets.getInsets(WindowInsets.Type.ime());
                            topPx = cutout.top;
                            bottomPx = cutout.bottom;
                            imePx = ime.bottom;
                        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            DisplayCutout dc = insets.getDisplayCutout();
                            if (dc != null) {
                                topPx = dc.getSafeInsetTop();
                                bottomPx = dc.getSafeInsetBottom();
                            }
                            @SuppressWarnings("deprecation")
                            int sysBottom = insets.getSystemWindowInsetBottom();
                            if (sysBottom > Math.round(100 * density)) {
                                imePx = sysBottom;
                            }
                        } else {
                            @SuppressWarnings("deprecation")
                            int sysBottom = insets.getSystemWindowInsetBottom();
                            if (sysBottom > Math.round(100 * density)) {
                                imePx = sysBottom;
                            }
                        }

                        int topCss = Math.max(0, Math.round(topPx / density));
                        int bottomCss = Math.max(0, Math.round(bottomPx / density));
                        int imeCss = Math.max(0, Math.round(imePx / density));
                        imeVisible = imeCss > 0;

                        if (topCss != lastSafeTopCss || bottomCss != lastSafeBottomCss || imeCss != lastImeBottomCss) {
                            lastSafeTopCss = topCss;
                            lastSafeBottomCss = bottomCss;
                            lastImeBottomCss = imeCss;
                            injectInsetsToWebView(false);
                        }
                    }
                    return v.onApplyWindowInsets(insets);
                }
            });
            rootView.requestApplyInsets();
        } catch (Throwable ignored) {}
    }

    private void injectInsetsToWebView(final boolean force) {
        final int top = Math.max(0, lastSafeTopCss);
        final int bottom = Math.max(0, lastSafeBottomCss);
        final int ime = Math.max(0, lastImeBottomCss);
        if (!force && lastSafeTopCss < 0) return;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (webView == null) return;
                    String js = "(function(){var r=document.documentElement;if(!r||!r.style)return;"
                            + "r.style.setProperty('--safe-top','" + top + "px');"
                            + "r.style.setProperty('--safe-bottom','" + bottom + "px');"
                            + "r.style.setProperty('--keyboard-inset-bottom','" + ime + "px');"
                            + "document.body&&document.body.classList.toggle('ime-open'," + (ime > 80 ? "true" : "false") + ");"
                            + "})();";
                    webView.evaluateJavascript(js, null);
                } catch (Throwable ignored) {}
            }
        });
    }

    String buildDeviceDisplayName() {
        try {
            String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER.trim() : "";
            String model = Build.MODEL != null ? Build.MODEL.trim() : "";
            if (model.isEmpty()) return manufacturer.isEmpty() ? "Android 设备" : manufacturer;
            if (!manufacturer.isEmpty() && !model.toLowerCase(Locale.US).startsWith(manufacturer.toLowerCase(Locale.US))) {
                return manufacturer + " " + model;
            }
            return model;
        } catch (Throwable t) {
            return "Android 设备";
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // 热启动：应用已在后台，再点一个题库文件时走这里
        handleViewIntent(intent);
    }

    private void clearPendingCameraPhoto() {
        if (pendingCameraPhotoFile != null && pendingCameraPhotoFile.exists() && pendingCameraPhotoFile.length() == 0) {
            try { pendingCameraPhotoFile.delete(); } catch (Exception ignored) {}
        }
        pendingCameraPhotoFile = null;
        pendingCameraPhotoUri = null;
    }

    private void cleanupStaleCameraCache() {
        try {
            File camDir = new File(getCacheDir(), "camera");
            if (!camDir.isDirectory()) return;
            File[] files = camDir.listFiles();
            if (files == null) return;
            long cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L;
            for (File f : files) {
                if (f == null || !f.isFile()) continue;
                if (pendingCameraPhotoFile != null && f.equals(pendingCameraPhotoFile)) continue;
                if (f.lastModified() < cutoff || f.length() == 0) {
                    try { f.delete(); } catch (Exception ignored) {}
                }
            }
        } catch (Exception ignored) {}
    }

    // 后台流式落盘 ACTION_VIEW 指向的题库文件，避免主线程 OOM/ANR 并及时释放流
    private void handleViewIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return;
        if (!Intent.ACTION_VIEW.equals(intent.getAction())) return;
        if (isDestroyed() || importExecutor.isShutdown()) return;
        final Uri dataUri = intent.getData();
        android.util.Log.i("ShellViewImport", "VIEW intent: " + dataUri);

        try {
            importExecutor.execute(() -> {
                if ("file".equalsIgnoreCase(dataUri.getScheme())) {
                    String rawP = dataUri.getPath();
                    if (rawP == null) return;
                    try {
                        String canonP = new File(rawP).getCanonicalPath();
                        String appDataCanon = new File(getApplicationInfo().dataDir).getCanonicalPath();
                        if (canonP.startsWith("/dev/") || canonP.startsWith("/proc/") || canonP.startsWith("/sys/")
                                || canonP.equals(appDataCanon) || canonP.startsWith(appDataCanon + File.separator)) {
                            runOnUiThread(() -> Toast.makeText(this, "拒绝读取受限系统或应用私有路径", Toast.LENGTH_LONG).show());
                            return;
                        }
                    } catch (Exception e) {
                        return;
                    }
                }
                InputStream openStream = null;
                try {
                    openStream = getContentResolver().openInputStream(dataUri);
                } catch (Exception e) {
                    android.util.Log.e("ShellViewImport", "openInputStream failed: " + e, e);
                    runOnUiThread(() -> Toast.makeText(this, "题库文件打开失败: " + e.getMessage(), Toast.LENGTH_LONG).show());
                    return;
                }
                if (openStream == null) {
                    runOnUiThread(() -> Toast.makeText(this, "题库文件无法打开，请重新选择", Toast.LENGTH_LONG).show());
                    return;
                }
                final String displayName = queryDisplayName(dataUri);
                final boolean isQsupFile = displayName != null && displayName.toLowerCase(Locale.US).endsWith(".qsup");
                final long maxBytes = isQsupFile ? (80L * 1024L * 1024L) : (256L * 1024L * 1024L);
                File tmpFile = null;
                long total = 0L;
                try (InputStream is = openStream) {
                    // 连续打开可能落在同一毫秒。每次独立创建，失败时不能截断仍待导入的文件。
                    tmpFile = File.createTempFile(isQsupFile ? "pending_update_" : "pending_import_",
                            isQsupFile ? ".qsup" : ".bank", getCacheDir());
                    try (OutputStream os = new FileOutputStream(tmpFile)) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = is.read(buf)) > 0) {
                            if (importExecutor.isShutdown()) throw new InterruptedException();
                            total += n;
                            if (total > maxBytes) throw new Exception("文件超过安全大小上限");
                            os.write(buf, 0, n);
                        }
                        if (total == 0) throw new Exception("文件为空，请重新选择");
                    }
                } catch (Exception e) {
                    if (tmpFile != null) tmpFile.delete();
                    if (importExecutor.isShutdown()) return;
                    android.util.Log.e("ShellViewImport", "stream copy failed: " + e, e);
                    runOnUiThread(() -> Toast.makeText(this, "文件读取失败: " + e.getMessage(), Toast.LENGTH_LONG).show());
                    return;
                }

                if (isQsupFile) {
                    if (assetUpdateEngine == null || importExecutor.isShutdown()) {
                        tmpFile.delete();
                        return;
                    }
                    assetUpdateEngine.setPendingUpdateFile(tmpFile);
                    runOnUiThread(() -> {
                        if (importExecutor.isShutdown()) return;
                        try {
                            evaluateJs("window.__onPendingUpdateFile && window.__onPendingUpdateFile()");
                        } catch (Exception ignored) {}
                    });
                    return;
                }

                long newToken = pendingImportSeq.incrementAndGet();
                PendingImportEntry newEntry = new PendingImportEntry(newToken, tmpFile, total, displayName);
                PendingImportEntry oldEntry = null;
                boolean deleteOldNow = false;
                synchronized (pendingImportLock) {
                    if (importExecutor.isShutdown()) {
                        tmpFile.delete();
                        return;
                    }
                    oldEntry = pendingImport;
                    pendingImport = newEntry;
                    if (oldEntry != null) {
                        oldEntry.retired = true;
                        deleteOldNow = (oldEntry.activeReads <= 0);
                    }
                }
                if (deleteOldNow && oldEntry != null && oldEntry.file != null && !oldEntry.file.equals(tmpFile) && oldEntry.file.exists()) {
                    try { oldEntry.file.delete(); } catch (Exception ignored) {}
                }

                runOnUiThread(() -> {
                    try {
                        if (importExecutor.isShutdown()) return;
                        evaluateJs("window.__shellNotifyViewFile && window.__shellNotifyViewFile()");
                    } catch (Exception ignored) {}
                });
            });
        } catch (RejectedExecutionException ignored) {}
    }

    private String queryDisplayName(Uri uri) {
        try {
            Cursor c = getContentResolver().query(uri, null, null, null, null);
            if (c != null) {
                try {
                    int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (i >= 0 && c.moveToFirst() && c.getString(i) != null) return c.getString(i);
                } finally {
                    c.close();
                }
            }
            String last = uri.getLastPathSegment();
            return last != null ? last : "题库包";
        } catch (Exception e) {
            return "题库包";
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

        // 文件选择结果：把 Uri（含相机拍照或图库选择）回传给网页的 <input type="file">
        if (requestCode == REQ_PICK_FILE) {
            Uri[] results = null;
            if (resultCode == RESULT_OK) {
                if (data != null && data.getData() != null) {
                    results = new Uri[] { data.getData() };
                } else if (data != null && data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (pendingCameraPhotoFile != null && pendingCameraPhotoFile.isFile() && pendingCameraPhotoFile.length() > 0 && pendingCameraPhotoUri != null) {
                    results = new Uri[] { pendingCameraPhotoUri };
                }
            }
            if (results == null) {
                clearPendingCameraPhoto();
            } else {
                pendingCameraPhotoFile = null;
                pendingCameraPhotoUri = null;
            }
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }

        // 保存备份文件结果：后台线程编码并通过 "wt" 截断模式写入用户选定的文档位置
        if (requestCode == REQ_SAVE_FILE) {
            final String contentToSave = pendingSaveContent;
            pendingSaveContent = null;
            final Uri targetUri = (resultCode == RESULT_OK && data != null) ? data.getData() : null;
            if (targetUri != null && contentToSave != null && !isDestroyed() && !saveExecutor.isShutdown()) {
                try {
                    saveExecutor.execute(() -> {
                        final byte[] outBytes;
                        if (contentToSave.startsWith("data:") && contentToSave.contains(";base64,")) {
                            int commaIdx = contentToSave.indexOf(";base64,");
                            outBytes = Base64.decode(contentToSave.substring(commaIdx + 8), Base64.DEFAULT);
                        } else {
                            outBytes = contentToSave.getBytes(StandardCharsets.UTF_8);
                        }
                        writeBytesToSafUri(targetUri, outBytes);
                    });
                } catch (RejectedExecutionException ignored) {}
            } else {
                Toast.makeText(this, "已取消保存", Toast.LENGTH_SHORT).show();
            }
        }
    }

    private void writeBytesToSafUri(Uri targetUri, byte[] outBytes) {
        OutputStream os = null;
        try {
            try {
                os = getContentResolver().openOutputStream(targetUri, "wt");
            } catch (FileNotFoundException | IllegalArgumentException | UnsupportedOperationException wtErr) {
                try {
                    os = getContentResolver().openOutputStream(targetUri, "rwt");
                } catch (FileNotFoundException | IllegalArgumentException | UnsupportedOperationException rwtErr) {
                    os = getContentResolver().openOutputStream(targetUri, "w");
                }
            }
            if (os != null) {
                os.write(outBytes);
                os.flush();
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "文件已保存", Toast.LENGTH_SHORT).show());
            } else {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "保存失败：无法写入文件", Toast.LENGTH_LONG).show());
            }
        } catch (Exception e) {
            final String msg = e.getMessage();
            runOnUiThread(() -> Toast.makeText(MainActivity.this, "保存失败：" + msg, Toast.LENGTH_LONG).show());
        } finally {
            try { if (os != null) os.close(); } catch (Exception ignored) {}
        }
    }

    // 原生 TTS 朗读结束/出错时通知网页端收尾（回调可能来自非 UI 线程）
    private void notifyTtsFinished() {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    evaluateJs("window.__nativeTtsDone && window.__nativeTtsDone();");
                } catch (Exception e) {}
            }
        });
    }

    @Override
    protected void onDestroy() {
        importExecutor.shutdownNow();
        nativeTtsSeq.incrementAndGet();
        clearPendingTts();
        try {
            if (lanSyncServer != null) {
                lanSyncServer.shutdown();
            }
        } catch (Exception e) {}
        try {
            if (webDavHttpClient != null) {
                webDavHttpClient.shutdown();
            }
        } catch (Exception e) {}
        try {
            if (jsBridge != null) {
                jsBridge.shutdown();
            }
        } catch (Exception e) {}
        try {
            if (assetUpdateEngine != null) {
                assetUpdateEngine.shutdown();
            }
        } catch (Exception e) {}
        try {
            if (sherpaTts != null) {
                sherpaTts.stop();
                sherpaTts.release();
                sherpaTts = null;
            }
        } catch (Exception e) {}
        try {
            if (tts != null) {
                tts.stop();
                tts.shutdown();
                tts = null;
            }
        } catch (Exception e) {}
        try {
            ttsControlExecutor.shutdownNow();
            saveExecutor.shutdownNow();
            PendingImportEntry curEntry = null;
            synchronized (pendingImportLock) {
                curEntry = pendingImport;
                pendingImport = null;
                if (curEntry != null) curEntry.retired = true;
            }
            if (curEntry != null && curEntry.file != null && curEntry.file.exists()) {
                curEntry.file.delete();
            }
            clearPendingCameraPhoto();
        } catch (Exception e) {}
        try {
            if (webView != null) {
                webView.removeJavascriptInterface("__SecurityEngine");
                webView.removeJavascriptInterface("AndroidBridge");
                webView.stopLoading();
                ViewParent p = webView.getParent();
                if (p instanceof ViewGroup) {
                    ((ViewGroup) p).removeView(webView);
                }
                webView.destroy();
                webView = null;
            }
        } catch (Exception e) {}
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null) {
            // 先询问网页端是否存在可关闭的弹窗、抽屉、答题卡或子模式
            webView.evaluateJavascript(
                "(function(){ try { if (window.handleAndroidBack) { return !!window.handleAndroidBack(); } } catch(e){} return false; })()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        boolean handled = "true".equalsIgnoreCase(value);
                        if (!handled) {
                            runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    handleDoubleBackToExit();
                                }
                            });
                        }
                    }
                }
            );
        } else {
            handleDoubleBackToExit();
        }
    }

    private void handleDoubleBackToExit() {
        long currentTime = System.currentTimeMillis();
        if (currentTime - lastBackPressTime < 2000) {
            finish();
        } else {
            Toast.makeText(this, "再划一次返回退出程序", Toast.LENGTH_SHORT).show();
            lastBackPressTime = currentTime;
        }
    }

    // 平板屏幕横竖屏固定与防晃控制
    void applyScreenOrientation(String mode) {
        try {
            if ("landscape".equalsIgnoreCase(mode)) {
                // 固定横屏（传感器双向横屏，防晃动误切竖屏，兼容两侧插线充电）
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            } else if ("portrait".equalsIgnoreCase(mode)) {
                // 固定竖屏（传感器双向竖屏，防晃动误切横屏，兼容正反手持）
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);
            } else {
                // 跟随系统设置（尊重用户系统通知栏的自动旋转锁定设置）
                setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            }
        } catch (Throwable t) {
            android.util.Log.e("SecurityEngine", "Failed to apply orientation: " + mode, t);
        }
    }

    private void restoreSavedOrientation() {
        try {
            SharedPreferences sp = getSharedPreferences(PREF_NAME, MODE_PRIVATE);
            String saved = sp.getString("screen_orientation", null);
            if (saved != null && !saved.isEmpty()) {
                applyScreenOrientation(saved);
            }
        } catch (Throwable t) {
            // ignore
        }
    }
}
