package com.quizshell.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;

import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.ByteArrayOutputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 离线多音色 TTS：基于 Sherpa-ONNX (VITS/Piper 神经网络)，完全离线合成。
 * <p>
 * 音色模型策略：
 * - gaokao_female（高考标准女声 lessac int8）随 APK 内置，首次使用时从 assets 拷贝到沙盒；
 * - young_female(hfc_female) / gaokao_male(ryan) / uncle_male(danny) 按需从 HF 国内镜像下载（float 模型，约 60MB）；
 * - espeak-ng-data（音标解析数据）三种音色通用，只保留内置女声 assets 中的一份，
 *   下载音色完成后从 assets 拷贝共享，无需随下载包重复获取。
 * <p>
 * 引擎地位：朗读引擎链最优先，未就绪时由网页端回落到系统原生 TTS / Web Speech。
 */
public class SherpaTtsManager {

    // 引擎状态
    private static final int STATE_IDLE = 0;    // 未加载
    private static final int STATE_LOADING = 1; // 模型加载中
    private static final int STATE_READY = 2;   // 可朗读
    private static final int STATE_FAILED = -1; // 加载失败

    private static final String PREFS = "sherpa_tts";
    private static final String KEY_VOICE = "selected_voice";
    private static final String KEY_ASSETS_VER = "assets_ver";
    private static final String ASSETS_VER = "v3"; // 完整模型/音素表/发音字典，旧残缺目录需修复

    // 非内置音色的下载源（HF 国内镜像直链，单文件下载：模型 + tokens）
    private static final String HF_MIRROR = "https://hf-mirror.com/csukuangfj/";

    private static class VoiceInfo {
        final String id;
        final String name;
        final String assetDir;   // 内置音色的 assets 目录（null = 需下载）
        final String hfRepo;     // 镜像仓库名
        final String hfModelFile;
        final long hfModelBytes; // 展示用体积
        VoiceInfo(String id, String name, String assetDir, String hfRepo, String hfModelFile, long hfModelBytes) {
            this.id = id;
            this.name = name;
            this.assetDir = assetDir;
            this.hfRepo = hfRepo;
            this.hfModelFile = hfModelFile;
            this.hfModelBytes = hfModelBytes;
        }
    }

    private static final VoiceInfo[] VOICES = {
        new VoiceInfo("gaokao_female", "高考标准女声", "models/gaokao_female", null, "model.onnx", 18_500_000L),
        new VoiceInfo("young_female", "年轻美音女声", null, "vits-piper-en_US-hfc_female-medium", "en_US-hfc_female-medium.onnx", 63_136_000L),
        new VoiceInfo("gaokao_male", "高考标准男声", null, "vits-piper-en_US-ryan-medium", "en_US-ryan-medium.onnx", 63_201_425L),
        new VoiceInfo("uncle_male", "低沉大叔音", null, "vits-piper-en_US-danny-low", "en_US-danny-low.onnx", 63_046_000L),
    };

    private final Context context;
    private final WeakReference<WebView> webViewRef;
    private final ExecutorService exec = Executors.newSingleThreadExecutor();
    private final ExecutorService audioControlExec = Executors.newSingleThreadExecutor();
    private final ExecutorService downloadExec = Executors.newSingleThreadExecutor();
    private final Object audioLock = new Object();
    private final Object downloadLock = new Object();
    private final Object fileLock = new Object();
    private final AtomicLong speakSeq = new AtomicLong(0);
    private final AtomicLong voiceLoadSeq = new AtomicLong(0);
    private final AtomicInteger pendingSpeakCount = new AtomicInteger(0);
    private JSONObject assetFileManifest;

    private volatile OfflineTts tts = null;
    private volatile AudioTrack track = null;
    private volatile boolean released = false;
    private volatile boolean nativeLibLoaded = false;
    private volatile boolean speakingNow = false;
    private volatile int engineState = STATE_IDLE;
    private volatile String loadedVoice = null;
    private volatile String loadingTarget = null; // 加载中的目标音色，防止重复排队
    private volatile int loadProgress = 0;        // 加载进度 (0-100)
    private volatile boolean loadTickerRun = false;
    private volatile Thread loadTicker = null;
    private final Object loadTickerLock = new Object();
    private volatile String downloadingVoice = null;
    private volatile int downloadProgress = 0;
    private volatile String downloadError = null;
    private volatile String downloadErrorVoice = null; // 最近一次下载失败的音色

    private volatile String engineError = null; // 最近一次引擎初始化失败原因（UI 可见 + logcat）

    private static final long IDLE_TRACK_RELEASE_MS = 20_000L;
    private final Handler idleHandler = new Handler(Looper.getMainLooper());
    private final Runnable releaseIdleTrackTask = new Runnable() {
        @Override
        public void run() {
            if (released) return;
            final long seqAtSchedule = speakSeq.get();
            submitExec(new Runnable() {
                @Override
                public void run() {
                    if (released || speakingNow || seqAtSchedule != speakSeq.get()) return;
                    AudioTrack tr;
                    synchronized (audioLock) {
                        if (released || speakingNow || seqAtSchedule != speakSeq.get()) return;
                        tr = track;
                        track = null;
                    }
                    releaseTrack(tr);
                }
            });
        }
    };

    public SherpaTtsManager(Context context, WebView webView) {
        this.context = context.getApplicationContext();
        this.webViewRef = new WeakReference<>(webView);
    }

    /** 按需延迟加载 Sherpa 原生库，避免冷启动时抢占主线程 CPU */
    private synchronized boolean ensureNativeLibLoaded() {
        if (nativeLibLoaded) return true;
        if (engineError != null && engineError.startsWith("loadLibrary:")) return false;
        try {
            System.loadLibrary("sherpa-onnx-jni");
            nativeLibLoaded = true;
            return true;
        } catch (Throwable t) {
            engineError = "loadLibrary: " + t;
            android.util.Log.e(TAG, "loadLibrary failed", t);
            return false;
        }
    }

    private static final String TAG = "SherpaTts";

    // ================= 音色文件管理 =================

    private VoiceInfo findVoice(String id) {
        if (id == null) return null;
        for (VoiceInfo v : VOICES) {
            if (v.id.equals(id)) return v;
        }
        return null;
    }

    private File voiceDir(String id) {
        return new File(context.getFilesDir(), "sherpa/voices/" + id);
    }

    private File espeakDir() {
        return new File(context.getFilesDir(), "sherpa/espeak-ng-data");
    }

    private JSONObject assetFileManifest() throws IOException {
        if (assetFileManifest != null) return assetFileManifest;
        try (InputStream input = context.getAssets().open("models/gaokao_female/manifest.json");
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int n;
            while ((n = input.read(buffer)) != -1) output.write(buffer, 0, n);
            JSONObject manifest = new JSONObject(output.toString("UTF-8"));
            JSONObject files = manifest.getJSONObject("files");
            for (String path : new String[] { "model.onnx", "tokens.txt", "espeak-ng-data/phondata",
                    "espeak-ng-data/phonindex", "espeak-ng-data/phontab", "espeak-ng-data/en_dict",
                    "espeak-ng-data/lang/gmw/en" }) {
                if (!files.has(path)) throw new IOException("内置音色资源不完整，请更新安装包");
            }
            assetFileManifest = files;
            return files;
        } catch (Exception e) {
            throw new IOException("内置音色资源清单缺失或损坏，请更新安装包", e);
        }
    }

    private boolean matchesAssetFile(File file, String assetPath) throws IOException {
        try {
            JSONObject expected = assetFileManifest().getJSONObject(assetPath);
            if (!file.isFile() || file.length() != expected.getLong("size")) return false;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream input = new java.io.FileInputStream(file)) {
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = input.read(buffer)) != -1) digest.update(buffer, 0, n);
            }
            StringBuilder hex = new StringBuilder();
            for (byte b : digest.digest()) hex.append(String.format(java.util.Locale.ROOT, "%02x", b & 0xff));
            return expected.getString("sha256").equals(hex.toString());
        } catch (IOException e) {
            return false;
        } catch (Exception e) {
            throw new IOException("音色资源校验失败", e);
        }
    }

    /** eSpeak can call exit(1) for missing dictionaries; never enter JNI with partial data. */
    private boolean isEspeakDataComplete(File dir) throws IOException {
        Iterator<String> paths = assetFileManifest().keys();
        int count = 0;
        while (paths.hasNext()) {
            String path = paths.next();
            if (!path.startsWith("espeak-ng-data/")) continue;
            count++;
            if (!matchesAssetFile(new File(dir, path.substring("espeak-ng-data/".length())), path)) return false;
        }
        return count >= 5;
    }

    /** 音色模型是否已在本地（内置音色视为始终可用，可下载音色需校验 model.onnx 与 tokens.txt 均非空） */
    private boolean isVoiceInstalled(VoiceInfo v) {
        if (v == null) return false;
        if (v.assetDir != null) return true;
        File f = new File(voiceDir(v.id), "model.onnx");
        File t = new File(voiceDir(v.id), "tokens.txt");
        return f.isFile() && f.length() > 1_000_000 && t.isFile() && t.length() > 0;
    }

    /** 确保音色模型文件与共享 espeak 数据就绪（在工作线程调用，全局文件锁保护并发） */
    private void ensureVoiceFiles(VoiceInfo v) throws IOException {
        synchronized (fileLock) {
            // 1) 共享 espeak-ng-data：首次从内置 assets 拷贝（各音色通用），带版本号及目录完整性校验
            SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            File espeak = espeakDir();
            if (!ASSETS_VER.equals(sp.getString(KEY_ASSETS_VER, null))
                    || !isEspeakDataComplete(espeak)) {
                // Read/validate the packaged manifest before removing an old cache.
                assetFileManifest();
                if (espeak.exists()) deleteRecursive(espeak);
                copyAssetDir("models/gaokao_female/espeak-ng-data", espeak);
                if (!isEspeakDataComplete(espeak)) throw new IOException("离线发音字典不完整，无法切换音色");
                sp.edit().putString(KEY_ASSETS_VER, ASSETS_VER).apply();
            }

            // 2) 音色模型目录
            File dir = voiceDir(v.id);
            if (v.assetDir != null) {
                // 内置音色：从 assets 拷贝（带版本号及核心文件完整性校验，缺失损坏时自动修复）
                String marker = KEY_ASSETS_VER + "_" + v.id;
                File mFile = new File(dir, "model.onnx");
                File tFile = new File(dir, "tokens.txt");
                if (!ASSETS_VER.equals(sp.getString(marker, null))
                        || !matchesAssetFile(mFile, "model.onnx")
                        || !matchesAssetFile(tFile, "tokens.txt")) {
                    if (dir.exists()) deleteRecursive(dir);
                    if (!dir.mkdirs() && !dir.isDirectory()) throw new IOException("无法创建音色缓存目录");
                    copyAssetDir(v.assetDir + "/model.onnx", mFile);
                    copyAssetDir(v.assetDir + "/tokens.txt", tFile);
                    if (!matchesAssetFile(mFile, "model.onnx") || !matchesAssetFile(tFile, "tokens.txt")) {
                        throw new IOException("内置音色模型损坏，请更新安装包");
                    }
                    sp.edit().putString(marker, ASSETS_VER).apply();
                }
            }
            File modelFile = new File(dir, "model.onnx");
            File tokensFile = new File(dir, "tokens.txt");
            if (!modelFile.isFile() || modelFile.length() <= 1_000_000L) {
                throw new IOException("model.onnx missing or empty");
            }
            if (!tokensFile.isFile() || tokensFile.length() <= 0) {
                throw new IOException("tokens.txt missing or empty");
            }
        }
    }

    /** 递归拷贝 assets 目录到沙盒 */
    private void copyAssetDir(String assetPath, File target) throws IOException {
        String[] list = context.getAssets().list(assetPath);
        if (list != null && list.length > 0) {
            // 目录：先建目录再递归（绝不能对文件目标 mkdirs，否则 FileOutputStream 报 EISDIR）
            if (!target.exists() && !target.mkdirs()) throw new IOException("mkdirs failed: " + target);
            for (String name : list) {
                copyAssetDir(assetPath + "/" + name, new File(target, name));
            }
            return;
        }
        // 无子项：要么是文件（拷贝内容），要么是空目录（只建目录）
        InputStream is = null;
        try {
            is = context.getAssets().open(assetPath);
        } catch (IOException e) {
            throw new IOException("缺少离线音色资源：" + assetPath, e);
        }
        try {
            OutputStream os = new FileOutputStream(target);
            copyStream(is, os);
        } finally {
            try { is.close(); } catch (Exception ignored) {}
        }
    }

    private static void copyStream(InputStream is, OutputStream os) throws IOException {
        byte[] buf = new byte[64 * 1024];
        try {
            int n;
            while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
        } finally {
            try { is.close(); } catch (Exception e) {}
            try { os.close(); } catch (Exception e) {}
        }
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        File[] children = f.listFiles();
        if (children != null) {
            for (File c : children) deleteRecursive(c);
        }
        f.delete();
    }

    // ================= 引擎加载 =================

    /** 应用启动或首次需要离线语音时调用：异步加载用户上次选择的音色（若已卸载则自动自愈回落内置女声） */
    public void initDefault() {
        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String voice = sp.getString(KEY_VOICE, "gaokao_female");
        VoiceInfo vi = findVoice(voice);
        if (vi == null || !isVoiceInstalled(vi)) {
            voice = "gaokao_female";
            sp.edit().putString(KEY_VOICE, voice).apply();
        }
        loadVoice(voice);
    }

    /** 按需后台预热默认离线音色（若尚未加载且未处于加载中/失败态） */
    public void ensureInitAsync() {
        if (released || tts != null || engineState == STATE_LOADING || engineState == STATE_FAILED) {
            return;
        }
        initDefault();
    }

    private boolean submitExec(Runnable task) {
        if (released || exec.isShutdown()) return false;
        try {
            exec.execute(task);
            return true;
        } catch (java.util.concurrent.RejectedExecutionException ignored) {
            return false;
        }
    }

    /** 切换/加载音色（异步）。返回 false 表示音色不存在或模型未下载 */
    public synchronized boolean loadVoice(final String voiceId) {
        if (released) return false;
        final VoiceInfo v = findVoice(voiceId);
        if (v == null || !isVoiceInstalled(v)) return false;
        if (voiceId.equals(loadedVoice) && tts != null && loadingTarget == null) return true;
        if (voiceId.equals(loadingTarget) && STATE_LOADING == engineState) return true;

        final int prevState = engineState;
        final long requestSeq = voiceLoadSeq.incrementAndGet();
        loadingTarget = voiceId;
        engineState = STATE_LOADING;
        loadProgress = 0;
        boolean submitted = submitExec(new Runnable() {
            @Override
            public void run() {
                try { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND); } catch (Throwable ignored) {}
                if (released || requestSeq != voiceLoadSeq.get()) return;
                if (!ensureNativeLibLoaded()) {
                    // 原生库加载失败：不必再尝试初始化引擎
                    engineState = STATE_FAILED;
                    loadingTarget = null;
                    stopLoadTicker();
                    notifyJs("window.__sherpaEngineState && window.__sherpaEngineState('failed','" + v.id + "');");
                    return;
                }
                // 进度估算：引擎初始化耗时与模型体积近似成正比 (~120ms/MB)，就绪瞬间跳 100%
                startLoadTicker(v.id, v.hfModelBytes / 1048576L * 120L + 1500L);
                try {
                    ensureVoiceFiles(v);
                    if (released || requestSeq != voiceLoadSeq.get()) return;
                    File dir = voiceDir(v.id);
                    OfflineTtsVitsModelConfig vits = new OfflineTtsVitsModelConfig();
                    vits.setModel(new File(dir, "model.onnx").getAbsolutePath());
                    vits.setTokens(new File(dir, "tokens.txt").getAbsolutePath());
                    vits.setDataDir(espeakDir().getAbsolutePath());
                    OfflineTtsModelConfig modelCfg = new OfflineTtsModelConfig();
                    modelCfg.setVits(vits);
                    modelCfg.setNumThreads(2);
                    modelCfg.setDebug(false);
                    OfflineTtsConfig cfg = new OfflineTtsConfig();
                    cfg.setModel(modelCfg);

                    OfflineTts newTts = new OfflineTts(null, cfg);

                    OfflineTts oldTts;
                    AudioTrack oldTrack;
                    synchronized (audioLock) {
                        if (released || requestSeq != voiceLoadSeq.get()) {
                            newTts.release();
                            return;
                        }
                        oldTts = tts;
                        oldTrack = track;
                        tts = newTts;
                        // AudioTrack 改为首次朗读时按需创建，避免未朗读时长期占用音频 DSP 通道
                        track = null;
                        loadedVoice = v.id;
                        engineState = STATE_READY;
                        if (v.id.equals(loadingTarget)) loadingTarget = null;
                    }
                    releaseTrack(oldTrack);
                    if (oldTts != null) oldTts.release();

                    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                        .edit().putString(KEY_VOICE, v.id).apply();
                    engineError = null;
                    android.util.Log.i(TAG, "voice ready: " + v.id + " sampleRate=" + newTts.sampleRate());
                    notifyJs("window.__sherpaEngineState && window.__sherpaEngineState('ready','" + v.id + "');");
                } catch (Throwable t) {
                    if (released || requestSeq != voiceLoadSeq.get()) return;
                    engineError = t.toString();
                    android.util.Log.e(TAG, "voice init failed: " + v.id, t);
                    // 新音色加载失败：若旧引擎仍存活则继续用旧音色，否则置为失败
                    if (tts != null) {
                        engineState = STATE_READY;
                    } else {
                        engineState = STATE_FAILED;
                    }
                    notifyJs("window.__sherpaEngineState && window.__sherpaEngineState('failed','" + v.id + "');");
                    if (v != null && v.id.equals(loadingTarget)) loadingTarget = null;
                } finally {
                    stopLoadTicker();
                }
            }
        });
        if (!submitted) {
            engineState = (tts != null) ? STATE_READY : (prevState == STATE_FAILED ? STATE_FAILED : STATE_IDLE);
            if (voiceId.equals(loadingTarget)) loadingTarget = null;
            return false;
        }
        return true;
    }

    // ================= 加载进度估算 =================

    /**
     * 引擎初始化是无回调的黑盒（JNI 同步加载模型），无法取到真实进度。
     * 按模型体积估算耗时，用渐近曲线逼近：前快后慢、封顶 95%，就绪时由加载线程跳 100%。
     * 手机上实测 VITS 中型模型约 120ms/MB，再加文件拷贝的基础开销。
     */
    private void startLoadTicker(final String voiceId, final long estMs) {
        if (released) return;
        synchronized (loadTickerLock) {
            stopLoadTicker();
            if (released) return;
            loadProgress = 0;
            loadTickerRun = true;
            final long start = System.currentTimeMillis();
            final long safeEst = Math.max(estMs, 2000L);
            Thread t = new Thread(new Runnable() {
                @Override
                public void run() {
                    int last = -1;
                    while (loadTickerRun && !released && !Thread.currentThread().isInterrupted()) {
                        long elapsed = System.currentTimeMillis() - start;
                        // 1 - exp(-4t/T)：起步快、接近预估时间时放缓到 95% 附近
                        int pct = (int) Math.min(95, Math.round(100 * (1 - Math.exp(-4.0 * elapsed / safeEst))));
                        if (last < 0 || pct - last >= 5 || (pct >= 95 && pct != last)) {
                            if (released || !loadTickerRun) break;
                            last = pct;
                            loadProgress = pct;
                            notifyJs("window.__sherpaLoadProgress && window.__sherpaLoadProgress('" + voiceId + "'," + pct + ");");
                        }
                        try { Thread.sleep(800); } catch (InterruptedException e) { return; }
                    }
                }
            }, "sherpa-load-ticker");
            t.setDaemon(true);
            loadTicker = t;
            t.start();
        }
    }

    private void stopLoadTicker() {
        synchronized (loadTickerLock) {
            loadTickerRun = false;
            Thread t = loadTicker;
            loadTicker = null;
            if (t != null) {
                t.interrupt();
            }
        }
    }

    private AudioTrack createTrack(int sampleRate) throws IOException {
        int minBuf = AudioTrack.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (minBuf <= 0) {
            throw new IOException("AudioTrack.getMinBufferSize failed: " + minBuf);
        }
        AudioTrack.Builder b = new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build())
            .setAudioFormat(new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sampleRate)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build())
            .setBufferSizeInBytes(Math.max(minBuf, sampleRate * 2)); // ≥1 秒缓冲
        AudioTrack tr = b.build();
        if (tr.getState() != AudioTrack.STATE_INITIALIZED) {
            try { tr.release(); } catch (Throwable ignored) {}
            throw new IOException("AudioTrack not initialized: state=" + tr.getState());
        }
        return tr;
    }

    // ================= 朗读 =================

    /** 是否可立即朗读：切换加载期间旧引擎仍存活，AudioTrack 在实际朗读时按需创建 */
    public boolean isReady() {
        return !released && tts != null;
    }

    /** 安排朗读结束后的闲置 AudioTrack 自动释放，避免长时间占据音频 DSP */
    private void scheduleIdleTrackRelease() {
        if (released) return;
        idleHandler.removeCallbacks(releaseIdleTrackTask);
        idleHandler.postDelayed(releaseIdleTrackTask, IDLE_TRACK_RELEASE_MS);
    }

    /** 单条朗读（流式：生成即播）。冷启动或内存中重载期间自动异步排队衔接，仅在引擎明确失败时返回 false 回落系统音 */
    public boolean speak(String text, float speed) {
        if (released || text == null || text.trim().length() == 0) return false;
        if (!isReady()) {
            if (engineState == STATE_FAILED) return false;
            ensureInitAsync();
            if (!isReady() && engineState != STATE_LOADING) {
                return false;
            }
        }
        startSpeak(new String[] { text }, speed, false);
        return true;
    }

    /** 队列朗读：按顺序连读，词间自然停顿。冷启动未就绪时自动排在模型加载任务之后无缝播报 */
    public boolean speakQueue(String[] texts, float speed) {
        if (released || texts == null || texts.length == 0) return false;
        if (!isReady()) {
            if (engineState == STATE_FAILED) return false;
            ensureInitAsync();
            if (!isReady() && engineState != STATE_LOADING) {
                return false;
            }
        }
        startSpeak(texts, speed, true);
        return true;
    }

    private void startSpeak(final String[] texts, final float speed, final boolean queue) {
        // 每次朗读分配单调递增序号；旧任务或 stop() 推进序号后，即使在排队中的任务也会被跳过
        idleHandler.removeCallbacks(releaseIdleTrackTask);
        final long mySeq = speakSeq.incrementAndGet();
        pendingSpeakCount.incrementAndGet();
        boolean submitted = submitExec(new Runnable() {
            @Override
            public void run() {
                try {
                    if (released || mySeq != speakSeq.get()) return;
                    speakingNow = true;
                    final OfflineTts t;
                    AudioTrack tr;
                    boolean needNotifyFalse = false;
                    synchronized (audioLock) {
                        if (released || mySeq != speakSeq.get()) {
                            speakingNow = false;
                            return;
                        }
                        if (tts == null) {
                            speakingNow = false;
                            needNotifyFalse = true;
                            t = null;
                            tr = null;
                        } else {
                            if (track == null) {
                                try {
                                    track = createTrack(tts.sampleRate());
                                } catch (Throwable recreateErr) {
                                    speakingNow = false;
                                    android.util.Log.e(TAG, "recreate AudioTrack failed", recreateErr);
                                    notifyJs("window.__sherpaTtsDone && window.__sherpaTtsDone(false);");
                                    return;
                                }
                            }
                            t = tts;
                            tr = track;
                        }
                    }
                    if (needNotifyFalse) {
                        notifyJs("window.__sherpaTtsDone && window.__sherpaTtsDone(false);");
                        return;
                    }
                    boolean finishedAll = true;
                    try {
                        tr.pause();
                        tr.flush();
                        tr.play();
                        for (int i = 0; i < texts.length; i++) {
                            final String text = texts[i];
                            if (text == null || text.trim().length() == 0) continue;
                            if (released || mySeq != speakSeq.get()) { finishedAll = false; break; }
                            t.generateWithCallback(text, 0, speed, new kotlin.jvm.functions.Function1<float[], Integer>() {
                                @Override
                                public Integer invoke(float[] chunk) {
                                    if (released || mySeq != speakSeq.get()) return 0; // 0 = 停止生成
                                    try {
                                        writePcm(tr, chunk);
                                        return 1; // 继续生成
                                    } catch (IOException writeErr) {
                                        throw new RuntimeException(writeErr);
                                    }
                                }
                            });
                            if (queue && i < texts.length - 1 && !released && mySeq == speakSeq.get()) {
                                writeSilence(tr, 0.22f); // 词间自然停顿
                            }
                        }
                        if (!released && mySeq == speakSeq.get()) writeSilence(tr, 0.1f); // 尾部缓冲，避免结尾被截断
                    } catch (Throwable e) {
                        finishedAll = false;
                        android.util.Log.w(TAG, "startSpeak interrupted or failed: " + e);
                    } finally {
                        speakingNow = false;
                        try { tr.stop(); } catch (Throwable ignored) {}
                        scheduleIdleTrackRelease();
                    }
                    if (!released && mySeq == speakSeq.get()) {
                        notifyJs("window.__sherpaTtsDone && window.__sherpaTtsDone(" + (finishedAll ? "true" : "false") + ");");
                    }
                } finally {
                    pendingSpeakCount.decrementAndGet();
                }
            }
        });
        if (!submitted) {
            pendingSpeakCount.decrementAndGet();
            if (!released && mySeq == speakSeq.get()) {
                notifyJs("window.__sherpaTtsDone && window.__sherpaTtsDone(false);");
            }
        }
    }

    private void handleDeadOrErrorTrack(AudioTrack badTrack, int writeRet) throws IOException {
        synchronized (audioLock) {
            if (track == badTrack) {
                track = null;
                if (!released && tts != null) {
                    try {
                        track = createTrack(tts.sampleRate());
                    } catch (Throwable ignored) {}
                }
            }
        }
        releaseTrack(badTrack);
        throw new IOException("AudioTrack write failed: code=" + writeRet);
    }

    /** float PCM → 16bit 写入 AudioTrack（阻塞写入，天然节流生成速度） */
    private void writePcm(AudioTrack tr, float[] samples) throws IOException {
        if (samples == null || samples.length == 0) return;
        short[] pcm = new short[samples.length];
        for (int i = 0; i < samples.length; i++) {
            float s = samples[i];
            if (s > 1f) s = 1f;
            if (s < -1f) s = -1f;
            pcm[i] = (short) (s * 32767f);
        }
        int ret;
        try {
            if (Build.VERSION.SDK_INT >= 23) {
                ret = tr.write(pcm, 0, pcm.length, AudioTrack.WRITE_BLOCKING);
            } else {
                ret = tr.write(pcm, 0, pcm.length);
            }
        } catch (IllegalStateException e) {
            throw new IOException("AudioTrack IllegalState", e);
        }
        if (ret < 0) {
            handleDeadOrErrorTrack(tr, ret);
        }
    }

    private void writeSilence(AudioTrack tr, float seconds) throws IOException {
        int rate = 22050;
        try {
            OfflineTts t = tts;
            if (t != null) rate = t.sampleRate();
        } catch (Exception e) {}
        int n = (int) (rate * seconds);
        if (n <= 0) return;
        short[] silence = new short[n];
        int ret;
        try {
            if (Build.VERSION.SDK_INT >= 23) {
                ret = tr.write(silence, 0, n, AudioTrack.WRITE_BLOCKING);
            } else {
                ret = tr.write(silence, 0, n);
            }
        } catch (IllegalStateException e) {
            throw new IOException("AudioTrack IllegalState", e);
        }
        if (ret < 0) {
            handleDeadOrErrorTrack(tr, ret);
        }
    }

    /** 只同步失效令牌；停止 AudioTrack 不能阻塞 Activity 或 WebView 的桥线程。 */
    public void stop() {
        final long stopSeq = speakSeq.incrementAndGet();
        idleHandler.removeCallbacks(releaseIdleTrackTask);
        if (released || track == null) return;
        try {
            audioControlExec.execute(new Runnable() {
                @Override
                public void run() {
                    synchronized (audioLock) {
                        // 排队期间如果开始了新朗读，旧停止任务不能中断新音频。
                        if (released || stopSeq != speakSeq.get()) return;
                        final AudioTrack tr = track;
                        if (tr != null) {
                            try { tr.pause(); } catch (Throwable ignored) {}
                            try { tr.flush(); } catch (Throwable ignored) {}
                            try { tr.stop(); } catch (Throwable ignored) {}
                        }
                    }
                    if (stopSeq == speakSeq.get()) scheduleIdleTrackRelease();
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) {}
    }

    /** 后台释放也留在工作线程，且不能释放后来开始的新朗读通道。 */
    public void onBackground() {
        if (released) return;
        stop();
        final long backgroundSeq = speakSeq.get();
        idleHandler.removeCallbacks(releaseIdleTrackTask);
        submitExec(new Runnable() {
            @Override
            public void run() {
                AudioTrack tr;
                synchronized (audioLock) {
                    if (released || speakingNow || pendingSpeakCount.get() > 0 || backgroundSeq != speakSeq.get()) return;
                    tr = track;
                    track = null;
                }
                releaseTrack(tr);
            }
        });
    }

    /** 系统内存吃紧且引擎空闲时，释放离线模型以降低常驻内存，下次朗读自动按需重载 */
    public void trimMemory() {
        if (released || engineState == STATE_LOADING || speakingNow || pendingSpeakCount.get() > 0) return;
        idleHandler.removeCallbacks(releaseIdleTrackTask);
        submitExec(new Runnable() {
            @Override
            public void run() {
                if (released || engineState == STATE_LOADING || speakingNow || pendingSpeakCount.get() > 0) return;
                OfflineTts t;
                AudioTrack tr;
                synchronized (audioLock) {
                    if (released || engineState == STATE_LOADING || speakingNow || pendingSpeakCount.get() > 0 || tts == null) return;
                    t = tts;
                    tr = track;
                    tts = null;
                    track = null;
                    loadedVoice = null;
                    engineState = STATE_IDLE;
                }
                releaseTrack(tr);
                if (t != null) {
                    try { t.release(); } catch (Throwable ignored) {}
                }
                notifyJs("window.__sherpaEngineState && window.__sherpaEngineState('idle','');");
            }
        });
    }

    // ================= 模型下载 =================

    /** 下载音色（异步，独立下载线程池，绝不阻塞朗读队列）。已安装或已有任务下载中返回 false */
    public boolean downloadVoice(final String voiceId) {
        if (released || downloadExec.isShutdown()) return false;
        final VoiceInfo v = findVoice(voiceId);
        if (v == null || v.assetDir != null || isVoiceInstalled(v)) return false;
        synchronized (downloadLock) {
            if (downloadingVoice != null) return false;
            downloadingVoice = voiceId;
            downloadProgress = 0;
            downloadError = null;
            downloadErrorVoice = null;
        }
        try {
            downloadExec.execute(new Runnable() {
                @Override
                public void run() {
                    File dir = voiceDir(v.id);
                    File tmp = new File(dir, "model.onnx.part");
                    File tokensTmp = new File(dir, "tokens.txt.part");
                    try {
                        if (!dir.exists() && !dir.mkdirs()) throw new IOException("mkdirs failed");
                        // 1) 模型大文件与 tokens.txt 均先下载到 .part 校验通过后再原子提交，防止 tokens 失败残留残缺 model.onnx
                        String url = HF_MIRROR + v.hfRepo + "/resolve/main/" + v.hfModelFile;
                        downloadToFile(url, tmp, v.id);
                        if (tmp.length() <= 1_000_000L) {
                            throw new IOException("model.onnx too small: " + tmp.length());
                        }
                        String tUrl = HF_MIRROR + v.hfRepo + "/resolve/main/tokens.txt";
                        downloadToFile(tUrl, tokensTmp, v.id);
                        if (tokensTmp.length() <= 0) {
                            throw new IOException("tokens.txt empty");
                        }
                        synchronized (fileLock) {
                            File model = new File(dir, "model.onnx");
                            if (model.exists()) model.delete();
                            if (!tmp.renameTo(model)) {
                                try (java.io.FileInputStream fis = new java.io.FileInputStream(tmp);
                                     FileOutputStream fos = new FileOutputStream(model)) {
                                    copyStream(fis, fos);
                                }
                                tmp.delete();
                            }
                            File tokensFinal = new File(dir, "tokens.txt");
                            if (tokensFinal.exists()) tokensFinal.delete();
                            if (!tokensTmp.renameTo(tokensFinal)) {
                                try (java.io.FileInputStream fis = new java.io.FileInputStream(tokensTmp);
                                     FileOutputStream fos = new FileOutputStream(tokensFinal)) {
                                    copyStream(fis, fos);
                                }
                                tokensTmp.delete();
                            }
                        }
                        // Shared dictionaries are checked/repaired on the serialized engine queue,
                        // so a download cannot replace files while the old engine is synthesizing.
                        downloadingVoice = null;
                        notifyJs("window.__sherpaDownloadDone && window.__sherpaDownloadDone('" + v.id + "', true);");
                        // 下载完成即切换到新音色
                        loadVoice(v.id);
                    } catch (Throwable e) {
                        downloadingVoice = null;
                        downloadError = e.getMessage();
                        downloadErrorVoice = v.id;
                        android.util.Log.e(TAG, "voice download failed: " + v.id, e);
                        deleteRecursive(tmp);
                        deleteRecursive(tokensTmp);
                        notifyJs("window.__sherpaDownloadDone && window.__sherpaDownloadDone('" + v.id + "', false);");
                    }
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            downloadingVoice = null;
            return false;
        }
        return true;
    }

    private int indexOf(VoiceInfo v) {
        for (int i = 0; i < VOICES.length; i++) {
            if (VOICES[i] == v) return i;
        }
        return -1;
    }

    /** 删除已下载的音色（内置音色不可删）。若正在使用则释放引擎并自愈回落内置女声；正在加载或下载该音色时拒绝删除 */
    public boolean deleteVoice(final String voiceId) {
        final VoiceInfo v = findVoice(voiceId);
        if (v == null || v.assetDir != null) return false;
        synchronized (downloadLock) {
            if (voiceId.equals(downloadingVoice)) return false;
        }
        if (voiceId.equals(loadingTarget)) return false;

        SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (voiceId.equals(sp.getString(KEY_VOICE, null))) {
            sp.edit().remove(KEY_VOICE).apply();
        }

        if (voiceId.equals(loadedVoice)) {
            stop();
            engineState = STATE_IDLE;
            submitExec(new Runnable() {
                @Override
                public void run() {
                    OfflineTts t;
                    AudioTrack tr;
                    synchronized (audioLock) {
                        t = tts;
                        tr = track;
                        tts = null;
                        track = null;
                        loadedVoice = null;
                    }
                    releaseTrack(tr);
                    if (t != null) t.release();
                    synchronized (fileLock) {
                        synchronized (downloadLock) {
                            if (voiceId.equals(downloadingVoice)) return;
                        }
                        deleteRecursive(voiceDir(voiceId));
                    }
                    if (!released) {
                        loadVoice("gaokao_female");
                    }
                }
            });
        } else {
            submitExec(new Runnable() {
                @Override
                public void run() {
                    synchronized (fileLock) {
                        synchronized (downloadLock) {
                            if (voiceId.equals(downloadingVoice)) return;
                        }
                        deleteRecursive(voiceDir(voiceId));
                    }
                }
            });
        }
        return true;
    }

    private void downloadToFile(String urlStr, File target, final String voiceId) throws IOException {
        HttpURLConnection conn = null;
        InputStream is = null;
        OutputStream os = null;
        try {
            String curUrl = urlStr;
            int code = 0;
            for (int hop = 0; hop < 6; hop++) {
                if (released) throw new IOException("Engine released");
                URL url = new URL(curUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setInstanceFollowRedirects(false);
                code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || loc.isEmpty()) throw new IOException("Redirect without Location: HTTP " + code);
                    curUrl = new URL(url, loc).toString();
                    continue;
                }
                break;
            }
            if (conn == null || code != 200) throw new IOException("HTTP " + code);
            long total = conn.getContentLengthLong();
            is = conn.getInputStream();
            os = new FileOutputStream(target);
            byte[] buf = new byte[64 * 1024];
            long done = 0;
            int lastPct = -1;
            int n;
            while ((n = is.read(buf)) > 0) {
                if (released) throw new IOException("Engine released");
                os.write(buf, 0, n);
                done += n;
                if (total > 0) {
                    int pct = (int) (done * 100 / total);
                    if (pct != lastPct) {
                        lastPct = pct;
                        downloadProgress = pct;
                        notifyJs("window.__sherpaDownloadProgress && window.__sherpaDownloadProgress('" + voiceId + "'," + pct + ");");
                    }
                }
            }
            os.flush();
            if (done <= 0) {
                throw new IOException("Empty download response");
            }
            if (total > 0 && done != total) {
                throw new IOException("Incomplete download: " + done + "/" + total);
            }
        } finally {
            try { if (is != null) is.close(); } catch (Exception e) {}
            try { if (os != null) os.close(); } catch (Exception e) {}
            if (conn != null) conn.disconnect();
        }
    }

    // ================= 状态查询 =================

    /** JSON 概览：引擎状态 + 各音色安装/下载状态，供网页端渲染音色设置 */
    public String statusJson() {
        try {
            JSONObject root = new JSONObject();
            root.put("ready", engineState == STATE_READY);
            root.put("loading", engineState == STATE_LOADING);
            root.put("voice", loadedVoice == null ? "" : loadedVoice);
            root.put("loadingVoice", loadingTarget == null ? "" : loadingTarget);
            root.put("loadProgress", engineState == STATE_LOADING ? loadProgress : 0);
            root.put("engineError", engineError == null ? "" : engineError);
            JSONArray arr = new JSONArray();
            for (VoiceInfo v : VOICES) {
                boolean dl = v.id.equals(downloadingVoice);
                JSONObject item = new JSONObject();
                item.put("id", v.id);
                item.put("name", v.name);
                item.put("builtin", v.assetDir != null);
                item.put("installed", isVoiceInstalled(v));
                item.put("sizeMB", Math.round(v.hfModelBytes / 1048576.0));
                item.put("downloading", dl);
                item.put("progress", dl ? downloadProgress : 0);
                item.put("error", (v.id.equals(downloadErrorVoice) && downloadError != null) ? downloadError : "");
                arr.put(item);
            }
            root.put("voices", arr);
            return root.toString();
        } catch (Throwable t) {
            return "{\"ready\":false,\"loading\":false,\"voice\":\"\",\"voices\":[]}";
        }
    }

    private void releaseTrack(AudioTrack tr) {
        if (tr == null) return;
        try { tr.stop(); } catch (IllegalStateException ignored) {}
        try { tr.release(); } catch (Exception ignored) {}
    }

    private void notifyJs(final String js) {
        final WebView wv = webViewRef.get();
        if (wv == null) return;
        wv.post(new Runnable() {
            @Override
            public void run() {
                try {
                    wv.evaluateJavascript(js, null);
                } catch (Exception e) {}
            }
        });
    }

    /** 退出应用时释放全部资源 */
    public void release() {
        released = true;
        speakSeq.incrementAndGet();
        idleHandler.removeCallbacksAndMessages(null);
        stopLoadTicker();
        audioControlExec.shutdownNow();
        downloadExec.shutdownNow();
        if (exec.isShutdown()) return;
        try {
            exec.execute(new Runnable() {
                @Override
                public void run() {
                    OfflineTts t;
                    AudioTrack tr;
                    synchronized (audioLock) {
                        t = tts;
                        tr = track;
                        track = null;
                        tts = null;
                        engineState = STATE_IDLE;
                    }
                    releaseTrack(tr);
                    if (t != null) t.release();
                    exec.shutdown();
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException ignored) {}
    }
}
