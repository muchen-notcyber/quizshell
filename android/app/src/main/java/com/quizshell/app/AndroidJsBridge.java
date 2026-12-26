package com.quizshell.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import javax.crypto.BadPaddingException;
import javax.crypto.Cipher;
import javax.crypto.IllegalBlockSizeException;
import javax.crypto.Mac;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * WebView JavaScript 原生桥接类（同时挂载为 {@code __SecurityEngine} 与 {@code AndroidBridge}）。
 * 聚合安全加解密、剪贴板/文件导入导出、TTS/Sherpa 语音、激活态、局域网同步、
 * 双轨热更新与 WebDAV 请求入口，将具体业务委托给对应引擎类。
 */
final class AndroidJsBridge {

    private final MainActivity host;
    private final AssetAndUpdateEngine assetUpdateEngine;
    private final LanSyncServer lanSyncServer;
    private final WebDavHttpClient webDavHttpClient;
    private final ExecutorService vaultCryptoExecutor = Executors.newSingleThreadExecutor();

    AndroidJsBridge(
            MainActivity host,
            AssetAndUpdateEngine assetUpdateEngine,
            LanSyncServer lanSyncServer,
            WebDavHttpClient webDavHttpClient) {
        this.host = host;
        this.assetUpdateEngine = assetUpdateEngine;
        this.lanSyncServer = lanSyncServer;
        this.webDavHttpClient = webDavHttpClient;
    }

    /** 关闭桥接层内部异步加解密线程池。 */
    void shutdown() {
        try { vaultCryptoExecutor.shutdownNow(); } catch (Exception ignored) {}
    }

    @JavascriptInterface
    public String getSecurityPayload() {
        try {
            byte[] data = assetUpdateEngine.getDecryptedEngineData();
            return new String(data, "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    @JavascriptInterface
    public void exitApp() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                host.finish();
            }
        });
    }

    // 原生保存对话框 (SAF)：把学习记录备份写入用户选择的位置，无需存储权限
    @JavascriptInterface
    public boolean saveFile(final String filename, final String content, final String mimeType) {
        return host.requestSaveFile(filename, content, mimeType);
    }

    // 原生剪贴板：在 UI 主线程访问 ClipboardManager，避免部分定制 ROM 后台桥线程异常
    @JavascriptInterface
    public boolean copyToClipboard(final String text) {
        if (text == null) return false;
        final boolean[] ok = new boolean[1];
        final CountDownLatch latch = new CountDownLatch(1);
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    ClipboardManager cm = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) {
                        cm.setPrimaryClip(ClipData.newPlainText("刷题壳", text));
                        ok[0] = true;
                    }
                } catch (Exception ignored) {
                } finally {
                    latch.countDown();
                }
            }
        });
        try { latch.await(1500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        return ok[0];
    }

    @JavascriptInterface
    public String readClipboard() {
        final String[] out = new String[] { "" };
        final CountDownLatch latch = new CountDownLatch(1);
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    ClipboardManager cm = (ClipboardManager) host.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
                        CharSequence text = cm.getPrimaryClip().getItemAt(0).coerceToText(host);
                        out[0] = text != null ? text.toString() : "";
                    }
                } catch (Exception ignored) {
                } finally {
                    latch.countDown();
                }
            }
        });
        try { latch.await(1500, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        return out[0];
    }

    // 「点开文件导入」：题库包可能达百 MB，流式落盘后按 3 的倍数字节分片 Base64 取用（杜绝中间 == 填充撕裂与 OOM）
    @JavascriptInterface
    public String pendingImportInfo() {
        return host.getPendingImportInfoJson();
    }

    @JavascriptInterface
    public String pendingImportChunk(int offset, int len) {
        return pendingImportChunk(offset, len, -1L);
    }

    @JavascriptInterface
    public String pendingImportChunk(int offset, int len, long token) {
        return host.readPendingImportChunk(offset, len, token);
    }

    @JavascriptInterface
    public String consumePendingImport() {
        return consumePendingImport(-1L);
    }

    @JavascriptInterface
    public String consumePendingImport(long token) {
        return host.consumePendingImportEntry(token);
    }

    // 英文发音：调用系统 TTS 朗读（首次调用时懒初始化并排队首句，避免首次点击静音）
    @JavascriptInterface
    public boolean speak(String text) {
        return host.speakSystemTts(text, 0.85);
    }

    // 英文发音：按网页端设置的三档语速朗读 (0.65 精听 / 0.85 高考听力 / 1.0 强化)
    @JavascriptInterface
    public boolean speakWithRate(String text, double rate) {
        return host.speakSystemTts(text, rate);
    }

    // 勾选单词/词组批量朗读：按 JSON 数组顺序依次连读，词间自然停顿
    @JavascriptInterface
    public boolean speakQueue(final String textsJson, final double rate) {
        if (textsJson == null || textsJson.length() == 0) return false;
        try {
            JSONArray arr = new JSONArray(textsJson);
            List<String> valid = new ArrayList<>();
            for (int i = 0; i < arr.length(); i++) {
                String text = arr.optString(i, "");
                if (text != null && text.trim().length() > 0) {
                    valid.add(text);
                }
            }
            if (valid.isEmpty()) return false;
            return host.speakSystemTtsQueue(valid, rate);
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public void stopSpeaking() {
        host.stopSystemTts();
    }

    // T10 多租户题库密钥派生（仅匹配构建时注入的 TENANT_ID 时返回 32 位 hex 派生密钥，绝不出明文主密钥）
    @JavascriptInterface
    public String deriveBankKeyV4(String tenantId) {
        if (tenantId == null || tenantId.trim().isEmpty()) return "";
        if (!SecurityGuard.isAppSignatureValid(host)) return "DENIED";
        String aid = "";
        try { aid = Settings.Secure.getString(host.getContentResolver(), Settings.Secure.ANDROID_ID); } catch (Throwable ignored) {}
        if (!SecurityGuard.isActivated(host, aid)) return "DENIED";
        String tid = tenantId.trim();
        try {
            Class<?> c = Class.forName("com.quizshell.app.AssetKeyGen");
            String expectedTenant = (String) c.getMethod("tenantId").invoke(null);
            if (expectedTenant == null || expectedTenant.trim().isEmpty()) return "";
            if (!expectedTenant.trim().equals(tid)) return "DENIED";
            byte[] a = (byte[]) c.getMethod("tenantHalfA").invoke(null);
            byte[] b = (byte[]) c.getMethod("tenantHalfB").invoke(null);
            if (a == null || b == null || a.length == 0 || a.length != b.length) return "";
            byte[] master = new byte[a.length];
            try {
                for (int i = 0; i < master.length; i++) master[i] = (byte) (a[i] ^ b[i]);
                Mac mac = Mac.getInstance("HmacSHA256");
                mac.init(new SecretKeySpec(master, "HmacSHA256"));
                byte[] digest = mac.doFinal(("QZBK_V4_KEY|" + tid).getBytes(StandardCharsets.UTF_8));
                StringBuilder hex = new StringBuilder(32);
                for (int i = 0; i < 16 && i < digest.length; i++) {
                    hex.append(String.format(Locale.US, "%02x", digest[i] & 0xFF));
                }
                return hex.toString();
            } finally {
                Arrays.fill(master, (byte) 0);
            }
        } catch (Throwable ignored) {
            return "";
        }
    }

    // ================= 离线多音色 TTS (Sherpa-ONNX) =================

    @JavascriptInterface
    public boolean sherpaSpeak(String text, double rate) {
        return host.sherpaSpeak(text, rate);
    }

    @JavascriptInterface
    public boolean sherpaSpeakQueue(String textsJson, double rate) {
        return host.sherpaSpeakQueue(textsJson, rate);
    }

    @JavascriptInterface
    public void sherpaStop() {
        host.sherpaStop();
    }

    @JavascriptInterface
    public String sherpaStatus() {
        return host.sherpaStatus();
    }

    @JavascriptInterface
    public boolean sherpaLoadVoice(String voiceId) {
        return host.sherpaLoadVoice(voiceId);
    }

    @JavascriptInterface
    public boolean sherpaDownloadVoice(String voiceId) {
        return host.sherpaDownloadVoice(voiceId);
    }

    @JavascriptInterface
    public boolean sherpaDeleteVoice(String voiceId) {
        return host.sherpaDeleteVoice(voiceId);
    }

    // AI 识屏：截当前 WebView 画面（L1 兜底）。长边压到 1600px、JPEG q85，Base64 返回。
    @JavascriptInterface
    public String captureScreen() {
        return host.captureWebViewScreen();
    }

    // 本地数据包：App 专属外部目录 import/ 下的 JSON 直接可读
    private File importDir() {
        File d = new File(host.getExternalFilesDir(null), "import");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    @JavascriptInterface
    public String getImportDir() {
        try { return importDir().getAbsolutePath(); } catch (Throwable t) { return ""; }
    }

    @JavascriptInterface
    public String listImportFiles() {
        try {
            File[] files = importDir().listFiles();
            JSONArray arr = new JSONArray();
            if (files != null) {
                for (File f : files) {
                    if (!f.isFile() || !f.getName().toLowerCase(Locale.US).endsWith(".json")) continue;
                    JSONObject obj = new JSONObject();
                    obj.put("name", f.getName());
                    obj.put("size", f.length());
                    arr.put(obj);
                }
            }
            return arr.toString();
        } catch (Throwable t) {
            return "[]";
        }
    }

    @JavascriptInterface
    public String readImportFile(final String name) {
        try {
            if (name == null || name.length() == 0
                    || name.contains("/") || name.contains("\\") || name.contains("..")) {
                return "";
            }
            File f = new File(importDir(), name);
            if (!f.isFile() || f.length() > 8L * 1024 * 1024) return "";
            byte[] buf = new byte[(int) f.length()];
            FileInputStream in = new FileInputStream(f);
            try {
                int off = 0, n;
                while (off < buf.length && (n = in.read(buf, off, buf.length - off)) > 0) off += n;
            } finally {
                in.close();
            }
            return new String(buf, "UTF-8");
        } catch (Throwable t) {
            return "";
        }
    }

    // ================== 激活码服务：设备标识与凭据原生层持久化 ==================

    @JavascriptInterface
    public String getAndroidId() {
        try {
            return Settings.Secure.getString(host.getContentResolver(), Settings.Secure.ANDROID_ID);
        } catch (Throwable t) {
            return null;
        }
    }

    @JavascriptInterface
    public String getActivationState() {
        String s = SecurityGuard.readStoredActivationState(host);
        return (s != null && !s.isEmpty()) ? s : null;
    }

    @JavascriptInterface
    public boolean isNativeActivated() {
        String aid = getAndroidId();
        return SecurityGuard.isActivated(host, aid);
    }

    @JavascriptInterface
    public String verifyOfflineActivation(String codeInput) {
        String aid = getAndroidId();
        return SecurityGuard.verifyAndSaveOfflineActivation(host, aid, codeInput).toString();
    }

    @JavascriptInterface
    public void setActivationState(String state) {
        try {
            String aid = getAndroidId();
            if (!SecurityGuard.canPersistActivationState(host, aid, state)) {
                return;
            }
            SecurityGuard.writeStoredActivationState(host, state);
        } catch (Throwable t) {}
    }

    @JavascriptInterface
    public void saveActivationState(String state) {
        setActivationState(state);
    }

    // 华为平板原生笔记联动：一键唤起华为笔记或华为备忘录
    @JavascriptInterface
    public boolean openHuaweiNotes() {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent intent = host.getPackageManager().getLaunchIntentForPackage("com.huawei.notes");
                    if (intent != null) {
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        host.startActivity(intent);
                        return;
                    }
                    intent = host.getPackageManager().getLaunchIntentForPackage("com.huawei.notepad");
                    if (intent != null) {
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        host.startActivity(intent);
                        return;
                    }
                    Intent noteIntent = new Intent(Intent.ACTION_CREATE_NOTE);
                    noteIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if (noteIntent.resolveActivity(host.getPackageManager()) != null) {
                        host.startActivity(noteIntent);
                        return;
                    }
                    Intent shareIntent = new Intent(Intent.ACTION_SEND);
                    shareIntent.setType("text/plain");
                    shareIntent.putExtra(Intent.EXTRA_TEXT, "【刷题草稿笔记】");
                    shareIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    host.startActivity(Intent.createChooser(shareIntent, "打开笔记/记录"));
                } catch (Exception e) {
                    Toast.makeText(host, "未能呼出外部笔记：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            }
        });
        return true;
    }

    @JavascriptInterface
    public boolean hasHuaweiNotes() {
        try {
            return host.getPackageManager().getLaunchIntentForPackage("com.huawei.notes") != null
                    || host.getPackageManager().getLaunchIntentForPackage("com.huawei.notepad") != null;
        } catch (Exception e) {
            return false;
        }
    }

    // ================== 局域网 / 手机热点双向同步桥 ==================

    @JavascriptInterface
    public String lanServerHint() {
        return lanSyncServer.getLanServerHintJson();
    }

    @JavascriptInterface
    public String getDeviceName() {
        return host.buildDeviceDisplayName();
    }

    @JavascriptInterface
    public String lanSyncStart(final String payloadJson) {
        return lanSyncServer.start(payloadJson, false);
    }

    @JavascriptInterface
    public String lanSyncStartQuick(final String payloadJson) {
        return lanSyncServer.start(payloadJson, true);
    }

    @JavascriptInterface
    public String lanSyncPollRequest() {
        return lanSyncServer.pollRequest();
    }

    @JavascriptInterface
    public boolean lanSyncRespondRequest(final String reqId, final boolean allow) {
        return lanSyncServer.respondRequest(reqId, allow);
    }

    @JavascriptInterface
    public String lanSyncPoll() {
        return lanSyncServer.pollReceivedPayload();
    }

    @JavascriptInterface
    public void lanSyncStop() {
        lanSyncServer.stop();
    }

    // 平板屏幕方向控制接口（支持锁定横屏、锁定竖屏、自动旋转）
    @JavascriptInterface
    public void setScreenOrientation(final String mode) {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    host.applyScreenOrientation(mode);
                    host.getSharedPreferences(MainActivity.PREF_NAME, Context.MODE_PRIVATE)
                            .edit()
                            .putString("screen_orientation", mode)
                            .apply();
                } catch (Throwable t) {
                    android.util.Log.e("SecurityEngine", "Failed to set orientation: " + mode, t);
                }
            }
        });
    }

    @JavascriptInterface
    public String getScreenOrientation() {
        try {
            // 未持久化过偏好时必须返回空串，确保平板默认锁横屏与手机 Manifest 竖屏不被 "auto" 提前覆盖
            return host.getSharedPreferences(MainActivity.PREF_NAME, Context.MODE_PRIVATE)
                    .getString("screen_orientation", "");
        } catch (Throwable t) {
            return "";
        }
    }

    // ==================== 软件双轨更新原生桥（热更新 .qsup + APK 安装） ====================

    @JavascriptInterface
    public String getAppUpdateInfo() {
        return assetUpdateEngine.getAppUpdateInfo();
    }

    @JavascriptInterface
    public String applyQsupBytesBase64(final String b64, final String fileName) {
        return assetUpdateEngine.applyQsupBytesBase64(b64, fileName);
    }

    @JavascriptInterface
    public String downloadAndApplyUpdate(final String urlStr, final String expectedSha256, final String kind) {
        return assetUpdateEngine.downloadAndApplyUpdate(urlStr, expectedSha256, kind);
    }

    @JavascriptInterface
    public String getUpdateProgress() {
        return assetUpdateEngine.getUpdateProgress();
    }

    @JavascriptInterface
    public String confirmUpdateHealthy() {
        return assetUpdateEngine.confirmUpdateHealthy();
    }

    @JavascriptInterface
    public String rollbackHotUpdate() {
        return assetUpdateEngine.rollbackHotUpdate();
    }

    @JavascriptInterface
    public void reloadWebView() {
        host.reloadWebViewWithCacheVersion();
    }

    @JavascriptInterface
    public boolean openExternalUrl(final String urlStr) {
        if (urlStr == null || (!urlStr.startsWith("http://") && !urlStr.startsWith("https://"))) return false;
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(urlStr));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    host.startActivity(intent);
                } catch (Throwable ignored) {}
            }
        });
        return true;
    }

    @JavascriptInterface
    public String consumePendingUpdateFile() {
        return assetUpdateEngine.consumePendingUpdateFile();
    }

    @JavascriptInterface
    public String inspectUpdateFile(final String filePath) {
        return assetUpdateEngine.inspectUpdateFile(filePath);
    }

    @JavascriptInterface
    public String applyLocalUpdateFile(final String filePath) {
        return assetUpdateEngine.applyLocalUpdateFile(filePath);
    }

    // ==================== WebDAV 与硬件加速加解密桥 ====================

    @JavascriptInterface
    public String webdavHttpRequest(final String method, final String url, final String headersJson, final String bodyText, final int timeoutMs) {
        return webDavHttpClient.executeWebdavHttpRequest(method, url, headersJson, bodyText, timeoutMs);
    }

    /** 异步执行 WebDAV HTTP 请求：立即返回不阻塞 WebView JS 线程，完成后通过 __onWebdavHttpDone 回调结果。 */
    @JavascriptInterface
    public boolean webdavHttpRequestAsync(final String reqId, final String method, final String url, final String headersJson, final String bodyText, final int timeoutMs) {
        return webDavHttpClient.executeAsync(host, reqId, method, url, headersJson, bodyText, timeoutMs);
    }

    /** 后台线程执行 AES-128-CBC 硬件加速加解密（用于 file:// 下替代纯 JS 同步加解密）。 */
    @JavascriptInterface
    public boolean vaultAesCbcAsync(final String reqId, final String mode, final String dataB64, final String keyHex, final String ivHex) {
        if (reqId == null || reqId.isEmpty() || dataB64 == null || keyHex == null || ivHex == null || host.isDestroyed()) {
            return false;
        }
        final boolean isEnc = "encrypt".equals(mode);
        final boolean isDec = "decrypt".equals(mode);
        if ((!isEnc && !isDec) || keyHex.length() != 32 || ivHex.length() != 32) {
            return false;
        }
        try {
            vaultCryptoExecutor.execute(new Runnable() {
                @Override
                public void run() {
                    boolean ok = false;
                    String outStr;
                    try {
                        byte[] keyBytes = new byte[16];
                        byte[] ivBytes = new byte[16];
                        for (int i = 0; i < 16; i++) {
                            keyBytes[i] = (byte) Integer.parseInt(keyHex.substring(i * 2, i * 2 + 2), 16);
                            ivBytes[i] = (byte) Integer.parseInt(ivHex.substring(i * 2, i * 2 + 2), 16);
                        }
                        byte[] inBytes = Base64.decode(dataB64, Base64.DEFAULT);
                        Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
                        cipher.init(
                            isEnc ? Cipher.ENCRYPT_MODE : Cipher.DECRYPT_MODE,
                            new SecretKeySpec(keyBytes, "AES"),
                            new IvParameterSpec(ivBytes)
                        );
                        byte[] outBytes = cipher.doFinal(inBytes);
                        outStr = Base64.encodeToString(outBytes, Base64.NO_WRAP);
                        ok = true;
                    } catch (BadPaddingException | IllegalBlockSizeException padErr) {
                        outStr = "BAD_PADDING";
                    } catch (Throwable t) {
                        outStr = t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName();
                    }
                    final boolean finalOk = ok;
                    final String finalOut = outStr;
                    host.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                if (host.isDestroyed()) return;
                                host.evaluateJs(
                                    "window.__onVaultCryptoDone && window.__onVaultCryptoDone("
                                        + JSONObject.quote(reqId) + ","
                                        + (finalOk ? "true" : "false") + ","
                                        + JSONObject.quote(finalOut) + ");"
                                );
                            } catch (Throwable ignored) {}
                        }
                    });
                }
            });
            return true;
        } catch (RejectedExecutionException ignored) {
            return false;
        }
    }
}
