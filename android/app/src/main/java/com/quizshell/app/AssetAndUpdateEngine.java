package com.quizshell.app;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.WebResourceResponse;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipInputStream;
import javax.crypto.Cipher;
import javax.crypto.CipherInputStream;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Android 端资产解密、.qsup 热更新覆盖与 APK 双轨升级引擎。
 * 负责核心题库与加密静态资源的按需解密、Ed25519 热更新验签、多租户隔离、
 * 崩溃自动回滚以及流式下载与系统安装器拉起。
 */
final class AssetAndUpdateEngine {

    static final long MAX_QSUP_UNZIP_BYTES = 120L * 1024L * 1024L;
    static final long MAX_QSUP_MANIFEST_BYTES = 2L * 1024L * 1024L;

    static final Set<String> ALLOWED_WEB_EXTENSIONS = new HashSet<String>(
        Arrays.asList(
            ".html", ".htm", ".js", ".css", ".json", ".webmanifest",
            ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico",
            ".woff", ".woff2", ".ttf", ".otf", ".txt"
        )
    );

    private final MainActivity host;
    private byte[] cachedDecryptedData = null;
    private volatile byte[] cachedAssetKey = null;

    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean updateDownloadBusy = new AtomicBoolean(false);
    private volatile File activeHotUpdateWwwDir = null;
    private volatile String activeHotUpdateVersion = "";
    private volatile boolean hotUpdateRolledBack = false;
    private volatile File pendingUpdateFile = null;
    private final Object pendingUpdateLock = new Object();
    private volatile String updateProgressJson = "{\"stage\":\"idle\",\"percent\":0}";

    AssetAndUpdateEngine(MainActivity host) {
        this.host = host;
    }

    /** 安全密钥动态重构：防逆向反编译，无明文字符串。 */
    private static byte[] getSecurityKey() {
        byte[] a = new byte[] { (byte)0x24, (byte)0x3d, (byte)0xba, (byte)0x87, (byte)0x30, (byte)0xde, (byte)0x6c, (byte)0xec, (byte)0xb0, (byte)0xba, (byte)0x19, (byte)0xac, (byte)0x80, (byte)0xa6, (byte)0xf3, (byte)0x61 };
        byte[] b = new byte[] { (byte)0xe1, (byte)0x5e, (byte)0x91, (byte)0x94, (byte)0x01, (byte)0x97, (byte)0x82, (byte)0xdc, (byte)0x9c, (byte)0xc2, (byte)0x03, (byte)0x62, (byte)0xb0, (byte)0x3f, (byte)0xc3, (byte)0x29 };
        byte[] key = new byte[16];
        for (int i = 0; i < 16; i++) {
            key[i] = (byte) (a[i] ^ b[i]);
        }
        return key;
    }

    private synchronized byte[] encAssetKey() {
        if (cachedAssetKey != null) return cachedAssetKey;
        try {
            Class<?> c = Class.forName("com.quizshell.app.AssetKeyGen");
            byte[] a = (byte[]) c.getMethod("halfA").invoke(null);
            byte[] b = (byte[]) c.getMethod("halfB").invoke(null);
            if (a == null || b == null || a.length != b.length) return null;
            byte[] k = new byte[a.length];
            for (int i = 0; i < k.length; i++) k[i] = (byte) (a[i] ^ b[i]);
            cachedAssetKey = k;
            return k;
        } catch (Throwable t) {
            return null;
        }
    }

    static String assetMime(String name) {
        String n = name.toLowerCase(Locale.US);
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".js")) return "application/javascript";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".json")) return "application/json";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".gif")) return "image/gif";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".webp")) return "image/webp";
        if (n.endsWith(".woff2")) return "font/woff2";
        if (n.endsWith(".woff")) return "font/woff";
        return "application/octet-stream";
    }

    String getApkVersionName() {
        try {
            return host.getPackageManager().getPackageInfo(host.getPackageName(), 0).versionName;
        } catch (Throwable t) {
            return "1.0.22";
        }
    }

    long getApkVersionCode() {
        try {
            PackageInfo pi = host.getPackageManager().getPackageInfo(host.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                return pi.getLongVersionCode();
            }
            @SuppressWarnings("deprecation")
            int vc = pi.versionCode;
            return vc;
        } catch (Throwable t) {
            return 1L;
        }
    }

    static int compareSemver(String v1, String v2) {
        String[] p1 = (v1 == null ? "" : v1.replaceAll("^[^0-9]+", "")).split("[^0-9]+");
        String[] p2 = (v2 == null ? "" : v2.replaceAll("^[^0-9]+", "")).split("[^0-9]+");
        int len = Math.max(3, Math.max(p1.length, p2.length));
        for (int i = 0; i < len; i++) {
            int n1 = (i < p1.length && p1[i].length() > 0) ? Integer.parseInt(p1[i]) : 0;
            int n2 = (i < p2.length && p2[i].length() > 0) ? Integer.parseInt(p2[i]) : 0;
            if (n1 > n2) return 1;
            if (n1 < n2) return -1;
        }
        return 0;
    }

    /** 初始化热更新覆盖层状态（含自动防变砖回滚校验）。 */
    void initHotUpdateState() {
        try {
            File metaFile = new File(new File(host.getFilesDir(), "hot_updates"), "active.json");
            if (!metaFile.isFile()) return;
            String raw = readSmallFileUtf8(metaFile);
            if (raw == null || raw.isEmpty()) return;
            JSONObject obj = new JSONObject(raw);
            String hotVer = obj.optString("version", "").trim();
            String dirPath = obj.optString("wwwDir", "").trim();
            boolean forcePatch = obj.optBoolean("forcePatch", false);
            String builtinVer = getApkVersionName();
            int cmp = compareSemver(hotVer, builtinVer);
            if (cmp < 0 || (cmp == 0 && !forcePatch)) {
                metaFile.delete();
                return;
            }
            File wwwDir = new File(dirPath);
            if (!wwwDir.isDirectory() || !new File(wwwDir, "index.html").isFile() || !new File(wwwDir, "app.js").isFile()) {
                return;
            }
            boolean verified = obj.optBoolean("verified", false);
            int unverifiedBoots = obj.optInt("unverifiedBoots", 0);
            if (!verified && unverifiedBoots >= 2) {
                metaFile.delete();
                hotUpdateRolledBack = true;
                return;
            }
            if (!verified) {
                obj.put("unverifiedBoots", unverifiedBoots + 1);
                writeFileAtomic(metaFile, obj.toString().getBytes(StandardCharsets.UTF_8));
            }
            activeHotUpdateWwwDir = wwwDir;
            activeHotUpdateVersion = hotVer;
        } catch (Throwable ignored) {}
    }

    String buildWebCacheVersion() {
        return getApkVersionCode() + "_" + (activeHotUpdateVersion == null ? "" : activeHotUpdateVersion);
    }

    void clearDecryptedDataCache() {
        cachedDecryptedData = null;
    }

    WebResourceResponse serveHotUpdatedAsset(String url) {
        try {
            File wwwDir = activeHotUpdateWwwDir;
            if (wwwDir == null || url == null) return null;
            int cut = url.indexOf('?');
            if (cut >= 0) url = url.substring(0, cut);
            cut = url.indexOf('#');
            if (cut >= 0) url = url.substring(0, cut);
            if (!url.startsWith("file:///android_asset/www/")) return null;
            String rel = url.substring("file:///android_asset/www/".length());
            if (rel.length() == 0) rel = "index.html";
            if (rel.contains("..") || rel.contains("%") || rel.contains("\\")) return null;
            String low = rel.toLowerCase(Locale.US);
            // 强制保护内置离线激活密钥、密码学核心与品牌配置不被热更新覆盖
            if ("activation.js".equals(low) || "security_crypto.js".equals(low) || "brand.config.json".equals(low)) return null;
            File target = new File(wwwDir, rel);
            if (!target.isFile()) return null;
            String baseCanon = wwwDir.getCanonicalPath() + File.separator;
            if (!target.getCanonicalPath().startsWith(baseCanon)) return null;
            String mime = assetMime(rel);
            String encName = (mime.startsWith("text/") || mime.equals("application/javascript")
                    || mime.equals("application/json")) ? "UTF-8" : null;
            // 平板版热更新 index.html 在流返回前直接注入平板标识，确保早于 onPageFinished 的脚本立即生效
            if (host.isTabletEdition() && "index.html".equals(low)) {
                String html = readSmallFileUtf8(target);
                String injected = injectTabletBodyAttributes(html);
                return new WebResourceResponse(mime, "UTF-8", new ByteArrayInputStream(injected.getBytes(StandardCharsets.UTF_8)));
            }
            return new WebResourceResponse(mime, encName, new FileInputStream(target));
        } catch (Throwable t) {
            return null;
        }
    }

    /** 为平板版 HTML 注入 class="is-tablet-edition" 与 data-platform="tablet"。 */
    static String injectTabletBodyAttributes(String html) {
        if (html == null || html.isEmpty()) return html;
        if (html.contains("data-platform=\"tablet\"") && html.contains("is-tablet-edition")) return html;
        Matcher m = Pattern
            .compile("<body([^>]*)>", Pattern.CASE_INSENSITIVE)
            .matcher(html);
        if (!m.find()) return html;
        String attrs = m.group(1) == null ? "" : m.group(1);
        String newAttrs = attrs;
        if (!newAttrs.contains("data-platform=")) {
            newAttrs += " data-platform=\"tablet\"";
        }
        if (!newAttrs.contains("is-tablet-edition")) {
            Matcher cm = Pattern
                .compile("class\\s*=\\s*\"([^\"]*)\"", Pattern.CASE_INSENSITIVE)
                .matcher(newAttrs);
            if (cm.find()) {
                String mergedCls = cm.group(1).trim();
                mergedCls = mergedCls.isEmpty() ? "is-tablet-edition" : (mergedCls + " is-tablet-edition");
                newAttrs = cm.replaceFirst("class=\"" + Matcher.quoteReplacement(mergedCls) + "\"");
            } else {
                newAttrs += " class=\"is-tablet-edition\"";
            }
        }
        return html.substring(0, m.start()) + "<body" + newAttrs + ">" + html.substring(m.end());
    }

    WebResourceResponse serveEncryptedAsset(String url) {
        try {
            if (url == null) return null;
            int cut = url.indexOf('?');
            if (cut >= 0) url = url.substring(0, cut);
            cut = url.indexOf('#');
            if (cut >= 0) url = url.substring(0, cut);
            if (!url.startsWith("file:///android_asset/www/")) return null;
            String rel = url.substring("file:///android_asset/www/".length());
            if (rel.length() == 0) rel = "index.html";
            if (rel.contains("..") || rel.contains("%")) return null;
            if (!SecurityGuard.isAppSignatureValid(host)) return null;
            byte[] key = encAssetKey();
            if (key == null) return null;
            InputStream raw = null;
            try {
                raw = host.getAssets().open("www/" + rel + ".enc");
            } catch (Exception e) {
                return null; // 没有对应密文（明文构建/未加密文件）→ 走默认加载
            }
            try {
                byte[] head = new byte[20];
                DataInputStream din = new DataInputStream(raw);
                din.readFully(head);
                if (head[0] != 'Q' || head[1] != 'Z' || head[2] != 'E' || (head[3] != '1' && head[3] != '2')) {
                    try { din.close(); } catch (Exception ignored) {}
                    return null;
                }
                IvParameterSpec iv = new IvParameterSpec(Arrays.copyOfRange(head, 4, 20));
                Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
                cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), iv);
                InputStream dec = new CipherInputStream(din, cipher);
                if (head[3] == '2') {
                    dec = new GZIPInputStream(dec);
                }
                String mime = assetMime(rel);
                String encName = (mime.startsWith("text/") || mime.equals("application/javascript")
                        || mime.equals("application/json")) ? "UTF-8" : null;
                return new WebResourceResponse(mime, encName, dec);
            } catch (Throwable inner) {
                try { if (raw != null) raw.close(); } catch (Exception ignored) {}
                return null;
            }
        } catch (Throwable t) {
            return null;
        }
    }

    synchronized byte[] getDecryptedEngineData() {
        if (cachedDecryptedData != null && cachedDecryptedData.length > 0) {
            return cachedDecryptedData;
        }
        try {
            // 包名安全指纹校验，防止重打包二次分发（白牌定制版允许通过 ALLOWED_ASSET_PACKAGES 注入包名）
            if (!host.isPackageAllowed(host.getPackageName())) {
                return new byte[0];
            }

            byte[] cipherText;
            byte[] iv = new byte[16];
            try (InputStream is = host.getAssets().open("core_engine.dat")) {
                int ivRead = 0;
                while (ivRead < 16) {
                    int r = is.read(iv, ivRead, 16 - ivRead);
                    if (r == -1) break;
                    ivRead += r;
                }

                ByteArrayOutputStream cipherBos = new ByteArrayOutputStream();
                byte[] buf = new byte[32768];
                int n;
                while ((n = is.read(buf)) != -1) {
                    cipherBos.write(buf, 0, n);
                }
                cipherText = cipherBos.toByteArray();
            }

            Cipher cipher = Cipher.getInstance("AES/CBC/PKCS5Padding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(getSecurityKey(), "AES"), new IvParameterSpec(iv));
            byte[] decrypted = cipher.doFinal(cipherText);

            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InflaterInputStream iis = new InflaterInputStream(new ByteArrayInputStream(decrypted))) {
                byte[] decBuf = new byte[65536];
                int count;
                while ((count = iis.read(decBuf)) != -1) {
                    out.write(decBuf, 0, count);
                }
            }
            cachedDecryptedData = out.toByteArray();
            return cachedDecryptedData;
        } catch (Exception e) {
            android.util.Log.e("SecurityEngine", "Decryption failed", e);
            return new byte[0];
        }
    }

    String getAppUpdateInfo() {
        try {
            String builtinVer = getApkVersionName();
            boolean isHot = activeHotUpdateWwwDir != null && activeHotUpdateVersion != null && !activeHotUpdateVersion.isEmpty();
            boolean isTab = host.isTabletEdition();
            return new JSONObject()
                .put("ok", true)
                .put("platform", isTab ? "android_tablet" : "android")
                .put("packageName", host.getPackageName())
                .put("versionCode", getApkVersionCode())
                .put("builtinVersion", builtinVer)
                .put("activeVersion", isHot ? activeHotUpdateVersion : builtinVer)
                .put("isHotPatched", isHot)
                .put("rolledBack", hotUpdateRolledBack)
                .put("canHotPatch", true)
                .put("canApkInstall", true)
                .put("canRelaunch", true)
                .toString();
        } catch (Throwable t) {
            return "{\"ok\":false}";
        }
    }

    String applyQsupBytesBase64(String b64, String fileName) {
        File tmp = null;
        try {
            byte[] raw = Base64.decode(b64 == null ? "" : b64, Base64.DEFAULT);
            File dlDir = new File(host.getCacheDir(), "updates");
            if (!dlDir.exists()) dlDir.mkdirs();
            tmp = new File(dlDir, "import_" + System.currentTimeMillis() + ".qsup");
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(raw);
                fos.flush();
            }
            return applyQsupArchiveFile(tmp);
        } catch (Throwable err) {
            try {
                return new JSONObject()
                    .put("ok", false)
                    .put("error", err.getMessage() != null ? err.getMessage() : "更新包解析失败")
                    .toString();
            } catch (Exception jsonErr) {
                return "{\"ok\":false,\"error\":\"更新包解析失败\"}";
            }
        } finally {
            if (tmp != null && tmp.exists()) {
                try { tmp.delete(); } catch (Exception ignored) {}
            }
        }
    }

    String downloadAndApplyUpdate(final String urlStr, final String expectedSha256, final String kind) {
        if (urlStr == null || (!urlStr.startsWith("http://") && !urlStr.startsWith("https://"))) {
            return "{\"ok\":false,\"error\":\"非法更新下载地址\"}";
        }
        if (!updateDownloadBusy.compareAndSet(false, true)) {
            return "{\"ok\":false,\"error\":\"已有更新任务正在进行中\"}";
        }
        final String safeKind = "apk".equalsIgnoreCase(kind) ? "apk" : "qsup";
        // 同步重置进度快照，消除前端轮询读取到上一次残留误差态的竞态
        updateProgressJson = "{\"stage\":\"downloading\",\"percent\":0,\"message\":\"正在连接更新服务器...\"}";
        try {
            updateExecutor.execute(new Runnable() {
                @Override
                public void run() {
                    File partFile = null;
                    HttpURLConnection conn = null;
                    try {
                        JSONObject s0 = new JSONObject().put("stage", "downloading").put("percent", 2).put("message", "正在连接更新服务器...");
                        emitAndroidUpdateProgress(s0);

                        File dlDir = new File(host.getCacheDir(), "updates");
                        if (!dlDir.exists()) dlDir.mkdirs();
                        String ext = "apk".equals(safeKind) ? ".apk" : ".qsup";
                        long stamp = System.currentTimeMillis();
                        partFile = new File(dlDir, "quizshell_update_" + stamp + ext + ".part");

                        // 最多跟随 5 跳 301/302/303/307/308 重定向（支持 HTTP -> HTTPS 跨协议重定向及中文路径编码）
                        String curUrl = WebDavHttpClient.encodeHttpUrl(urlStr);
                        int code = 0;
                        for (int hop = 0; hop < 6; hop++) {
                            URL u = new URL(curUrl);
                            conn = (HttpURLConnection) u.openConnection();
                            conn.setConnectTimeout(15000);
                            conn.setReadTimeout(30000);
                            conn.setInstanceFollowRedirects(false);
                            conn.setRequestProperty("Cache-Control", "no-cache");
                            code = conn.getResponseCode();
                            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                                String loc = conn.getHeaderField("Location");
                                conn.disconnect();
                                conn = null;
                                if (loc == null || loc.isEmpty()) {
                                    throw new Exception("更新地址重定向缺少 Location (HTTP " + code + ")");
                                }
                                curUrl = WebDavHttpClient.encodeHttpUrl(new URL(u, loc).toString());
                                continue;
                            }
                            break;
                        }
                        if (conn == null || code < 200 || code >= 300) {
                            throw new Exception("服务器返回 HTTP " + code);
                        }
                        final long maxDownloadBytes = "apk".equals(safeKind) ? (256L * 1024L * 1024L) : (80L * 1024L * 1024L);
                        long total = conn.getContentLengthLong();
                        if (total > maxDownloadBytes) {
                            throw new Exception("更新包体积超过安全上限（" + (maxDownloadBytes / (1024L * 1024L)) + " MB）");
                        }
                        long received = 0L;
                        long lastEmit = 0L;
                        MessageDigest md = MessageDigest.getInstance("SHA-256");

                        try (InputStream is = new BufferedInputStream(conn.getInputStream());
                             FileOutputStream fos = new FileOutputStream(partFile)) {
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = is.read(buf)) > 0) {
                                received += n;
                                if (received > maxDownloadBytes) {
                                    throw new Exception("更新包下载体积超过安全上限（" + (maxDownloadBytes / (1024L * 1024L)) + " MB）");
                                }
                                fos.write(buf, 0, n);
                                md.update(buf, 0, n);
                                long now = System.currentTimeMillis();
                                if (now - lastEmit >= 150) {
                                    lastEmit = now;
                                    int pct = total > 0 ? (int) Math.min(99, (received * 100L) / total) : 30;
                                    JSONObject sp = new JSONObject()
                                        .put("stage", "downloading")
                                        .put("percent", pct)
                                        .put("message", String.format(Locale.US, "正在下载更新 %.1f MB...", received / 1048576.0));
                                    emitAndroidUpdateProgress(sp);
                                }
                            }
                            fos.flush();
                        }

                        if (total > 0 && received != total) {
                            throw new Exception("下载不完整（预期 " + total + " 字节，实际 " + received + " 字节）");
                        }

                        String actualSha = bytesToHex(md.digest());
                        if (expectedSha256 != null && !expectedSha256.trim().isEmpty()
                                && !expectedSha256.trim().equalsIgnoreCase(actualSha)) {
                            throw new Exception("更新包 SHA-256 校验失败，请重试");
                        }

                        File finalFile = new File(dlDir, "quizshell_update_" + stamp + ext);
                        if (!partFile.renameTo(finalFile)) {
                            // 绝不将 .part 传给 FileProvider（会触发 .apk 后缀拦截崩溃），失败时回退为流拷贝
                            try (InputStream in = new FileInputStream(partFile);
                                 OutputStream out = new FileOutputStream(finalFile)) {
                                byte[] cpBuf = new byte[65536];
                                int cpLen;
                                while ((cpLen = in.read(cpBuf)) > 0) {
                                    out.write(cpBuf, 0, cpLen);
                                }
                                out.flush();
                            }
                            try { partFile.delete(); } catch (Exception ignored) {}
                        }
                        partFile = null;

                        if ("apk".equals(safeKind)) {
                            // 清理旧的缓存 APK 与残留 .part 文件
                            File[] oldFiles = dlDir.listFiles();
                            if (oldFiles != null) {
                                String keepAbs = finalFile.getAbsolutePath();
                                for (File oldF : oldFiles) {
                                    if (!oldF.isFile() || oldF.getAbsolutePath().equals(keepAbs)) continue;
                                    String on = oldF.getName().toLowerCase(Locale.US);
                                    if (on.endsWith(".apk") || on.endsWith(".part")) {
                                        try { oldF.delete(); } catch (Exception ignored) {}
                                    }
                                }
                            }
                            if (Build.VERSION.SDK_INT >= 26 && !host.getPackageManager().canRequestPackageInstalls()) {
                                host.runOnUiThread(new Runnable() {
                                    @Override
                                    public void run() {
                                        try {
                                            Intent permIntent = new Intent(
                                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                                Uri.parse("package:" + host.getPackageName())
                                            );
                                            permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                                            host.startActivity(permIntent);
                                        } catch (Throwable ignored) {}
                                    }
                                });
                                throw new Exception("请先在系统设置中开启「允许安装未知来源应用」，授权后再次点击安装");
                            }
                            launchApkInstaller(finalFile);
                            emitAndroidUpdateProgress(new JSONObject()
                                .put("stage", "apk_installer_launched")
                                .put("percent", 100)
                                .put("message", "已拉起系统安装器，请点击安装完成升级"));
                        } else {
                            emitAndroidUpdateProgress(new JSONObject()
                                .put("stage", "applying")
                                .put("percent", 100)
                                .put("message", "正在校验并解析热更新包..."));
                            String resJson = applyQsupArchiveFile(finalFile);
                            try { finalFile.delete(); } catch (Exception ignored) {}
                            JSONObject resObj = new JSONObject(resJson);
                            if (!resObj.optBoolean("ok", false)) {
                                throw new Exception(resObj.optString("error", "热更新解析失败"));
                            }
                            emitAndroidUpdateProgress(new JSONObject()
                                .put("stage", "ready")
                                .put("percent", 100)
                                .put("version", resObj.optString("version", ""))
                                .put("needsRelaunch", true)
                                .put("message", "热更新已就绪（v" + resObj.optString("version", "") + "），点击「立即重启生效」！"));
                        }
                    } catch (Throwable err) {
                        try {
                            emitAndroidUpdateProgress(new JSONObject()
                                .put("stage", "error")
                                .put("error", err.getMessage() != null ? err.getMessage() : "更新失败")
                                .put("message", "更新失败：" + (err.getMessage() != null ? err.getMessage() : "网络异常")));
                        } catch (Exception ignored) {}
                    } finally {
                        updateDownloadBusy.set(false);
                        if (conn != null) { try { conn.disconnect(); } catch (Exception ignored) {} }
                        if (partFile != null && partFile.exists()) { try { partFile.delete(); } catch (Exception ignored) {} }
                    }
                }
            });
            return "{\"ok\":true,\"started\":true}";
        } catch (Throwable err) {
            updateDownloadBusy.set(false);
            return "{\"ok\":false,\"error\":\"启动更新任务失败\"}";
        }
    }

    String getUpdateProgress() {
        return updateProgressJson != null ? updateProgressJson : "{\"stage\":\"idle\"}";
    }

    String confirmUpdateHealthy() {
        try {
            File metaFile = new File(new File(host.getFilesDir(), "hot_updates"), "active.json");
            if (metaFile.isFile()) {
                JSONObject obj = new JSONObject(readSmallFileUtf8(metaFile));
                obj.put("verified", true);
                obj.put("unverifiedBoots", 0);
                writeFileAtomic(metaFile, obj.toString().getBytes(StandardCharsets.UTF_8));
            }
            return "{\"ok\":true}";
        } catch (Throwable t) {
            return "{\"ok\":false}";
        }
    }

    String rollbackHotUpdate() {
        try {
            File metaFile = new File(new File(host.getFilesDir(), "hot_updates"), "active.json");
            if (metaFile.exists()) metaFile.delete();
            activeHotUpdateWwwDir = null;
            activeHotUpdateVersion = "";
            return "{\"ok\":true}";
        } catch (Throwable t) {
            return "{\"ok\":false}";
        }
    }

    void setPendingUpdateFile(File tmpFile) {
        File oldPending;
        synchronized (pendingUpdateLock) {
            // ACTION_VIEW 复制完成时引擎可能已关闭，避免在清理后重新挂入旧文件。
            if (updateExecutor.isShutdown()) {
                if (tmpFile != null) tmpFile.delete();
                return;
            }
            oldPending = pendingUpdateFile;
            pendingUpdateFile = tmpFile;
        }
        if (oldPending != null && !oldPending.equals(tmpFile) && oldPending.exists()) {
            try { oldPending.delete(); } catch (Exception ignored) {}
        }
        cleanupStalePendingUpdateFiles(tmpFile);
    }

    String consumePendingUpdateFile() {
        File f;
        synchronized (pendingUpdateLock) {
            f = pendingUpdateFile;
            pendingUpdateFile = null;
        }
        return (f != null && f.isFile()) ? f.getAbsolutePath() : "";
    }

    boolean isInsideAppCacheDir(File f) {
        try {
            String cacheCanon = host.getCacheDir().getCanonicalPath() + File.separator;
            return f.getCanonicalPath().startsWith(cacheCanon);
        } catch (Exception e) {
            return false;
        }
    }

    String inspectUpdateFile(String filePath) {
        if (filePath == null || filePath.isEmpty()) return "{\"ok\":false,\"error\":\"路径为空\"}";
        File f = new File(filePath);
        if (!f.isFile() || !isInsideAppCacheDir(f)) return "{\"ok\":false,\"error\":\"更新文件不存在或路径越界\"}";
        try (ZipFile zf = new ZipFile(f)) {
            ZipEntry entry = zf.getEntry("update_manifest.json");
            if (entry == null) {
                return "{\"ok\":false,\"error\":\"不是有效的刷题壳热更新包（缺少 update_manifest.json）\"}";
            }
            if (entry.getSize() > MAX_QSUP_MANIFEST_BYTES) {
                return "{\"ok\":false,\"error\":\"热更新包清单体积超过安全上限\"}";
            }
            String manifestStr;
            try (InputStream is = zf.getInputStream(entry)) {
                byte[] buf = new byte[8192];
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                int n;
                while ((n = is.read(buf)) != -1) {
                    if (bos.size() + n > MAX_QSUP_MANIFEST_BYTES) {
                        return "{\"ok\":false,\"error\":\"热更新包清单体积超过安全上限\"}";
                    }
                    bos.write(buf, 0, n);
                }
                manifestStr = new String(bos.toByteArray(), StandardCharsets.UTF_8);
            }
            JSONObject manifest = new JSONObject(manifestStr);
            if (!"quizshell-update-v1".equals(manifest.optString("format", ""))) {
                return "{\"ok\":false,\"error\":\"热更新包格式版本不兼容\"}";
            }
            String ver = manifest.optString("version", "").trim();
            if (ver.isEmpty()) {
                return "{\"ok\":false,\"error\":\"热更新包缺少 version 版本号\"}";
            }
            JSONObject filesObj = manifest.optJSONObject("files");
            int fileCount = filesObj != null ? filesObj.length() : 0;
            boolean forcePatch = manifest.optBoolean("forcePatch", false);
            String curVer = (activeHotUpdateWwwDir != null && !activeHotUpdateVersion.isEmpty())
                ? activeHotUpdateVersion
                : getApkVersionName();
            boolean isNewer = compareSemver(ver, curVer) > 0 || forcePatch;
            return new JSONObject()
                .put("ok", true)
                .put("kind", "qsup")
                .put("path", f.getAbsolutePath())
                .put("fileName", f.getName())
                .put("size", f.length())
                .put("version", ver)
                .put("versionCode", manifest.optInt("versionCode", 0))
                .put("fileCount", fileCount)
                .put("forcePatch", forcePatch)
                .put("isNewer", isNewer)
                .put("releaseNotes", manifest.optString("releaseNotes", "Android 端热更新包：点击下方按钮立即校验并解析覆盖，题库与激活状态保留。"))
                .toString();
        } catch (Throwable e) {
            if (f.getName().startsWith("pending_update_")) {
                try { f.delete(); } catch (Exception ignored) {}
            }
            return "{\"ok\":false,\"error\":\"热更新包解析失败\"}";
        }
    }

    String applyLocalUpdateFile(String filePath) {
        if (filePath == null || filePath.isEmpty()) return "{\"ok\":false,\"error\":\"路径为空\"}";
        File f = new File(filePath);
        if (!f.isFile() || !isInsideAppCacheDir(f)) return "{\"ok\":false,\"error\":\"更新文件不存在或路径越界\"}";
        boolean isPendingTemp = f.getName().startsWith("pending_update_");
        try {
            String res = applyQsupArchiveFile(f);
            try {
                JSONObject obj = new JSONObject(res);
                if (obj.optBoolean("ok", false)) {
                    f.delete();
                }
            } catch (Exception ignored) {}
            return res;
        } finally {
            if (isPendingTemp && f.exists()) {
                try { f.delete(); } catch (Exception ignored) {}
            }
        }
    }

    String applyQsupArchiveFile(File qsupFile) {
        File root = new File(host.getFilesDir(), "hot_updates");
        File stage = new File(root, "_stage_" + System.currentTimeMillis());
        File stageWww = new File(stage, "www");
        try {
            if (!stageWww.mkdirs()) throw new Exception("无法创建热更新暂存目录");
            byte[] manifestRawBytes = null;
            String manifestSigText = null;
            String manifestStr = null;
            HashMap<String, String> extractedSha = new HashMap<String, String>();
            HashSet<String> seenLowerPaths = new HashSet<String>();
            String stageCanon = stageWww.getCanonicalPath() + File.separator;
            long totalExtractedBytes = 0L;

            try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(qsupFile)))) {
                ZipEntry entry;
                byte[] buf = new byte[32768];
                while ((entry = zis.getNextEntry()) != null) {
                    if (entry.isDirectory()) continue;
                    String rawName = entry.getName().replace('\\', '/');
                    if (rawName.contains("..") || rawName.startsWith("/") || rawName.contains(":") || rawName.indexOf('\0') >= 0) {
                        throw new Exception("更新包包含非法路径: " + rawName);
                    }
                    if ("update_manifest.json".equals(rawName)) {
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        int n;
                        while ((n = zis.read(buf)) > 0) {
                            totalExtractedBytes += n;
                            if (bos.size() + n > MAX_QSUP_MANIFEST_BYTES || totalExtractedBytes > MAX_QSUP_UNZIP_BYTES) {
                                throw new Exception("热更新包清单体积超过安全上限");
                            }
                            bos.write(buf, 0, n);
                        }
                        manifestRawBytes = bos.toByteArray();
                        manifestStr = new String(manifestRawBytes, StandardCharsets.UTF_8);
                        continue;
                    }
                    if ("update_manifest.sig".equals(rawName)) {
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        int n;
                        while ((n = zis.read(buf)) > 0) {
                            if (bos.size() + n > 4096) {
                                throw new Exception("更新包签名文件体积异常");
                            }
                            bos.write(buf, 0, n);
                        }
                        manifestSigText = new String(bos.toByteArray(), StandardCharsets.UTF_8).trim();
                        continue;
                    }
                    if (!rawName.startsWith("www/")) {
                        throw new Exception("更新包包含未在签名清单声明的文件: " + rawName);
                    }
                    String rel = rawName.substring(4);
                    if (rel.isEmpty() || rel.startsWith("/") || rel.contains("//")) {
                        throw new Exception("更新包包含非规范路径: " + rawName);
                    }
                    String[] segs = rel.split("/", -1);
                    for (String seg : segs) {
                        if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg) || seg.startsWith(".")) {
                            throw new Exception("更新包包含路径穿越或隐藏段: " + rawName);
                        }
                    }
                    String low = rel.toLowerCase(Locale.US);
                    if ("activation.js".equals(low) || "security_crypto.js".equals(low) || "brand.config.json".equals(low)) continue;
                    if (!isAllowedWebExtension(rel)) {
                        throw new Exception("更新包包含不被允许的文件类型: " + rawName);
                    }
                    if (!seenLowerPaths.add(low)) {
                        throw new Exception("更新包包含重复或大小写冲突文件: " + rel);
                    }
                    File outF = new File(stageWww, rel);
                    if (!outF.getCanonicalPath().startsWith(stageCanon)) {
                        throw new Exception("更新包路径越界: " + rawName);
                    }
                    File pDir = outF.getParentFile();
                    if (pDir != null && !pDir.exists()) pDir.mkdirs();
                    MessageDigest md = MessageDigest.getInstance("SHA-256");
                    try (FileOutputStream fos = new FileOutputStream(outF)) {
                        int n;
                        while ((n = zis.read(buf)) > 0) {
                            totalExtractedBytes += n;
                            if (totalExtractedBytes > MAX_QSUP_UNZIP_BYTES) {
                                throw new Exception("热更新包解压体积超过 120MB 安全上限");
                            }
                            fos.write(buf, 0, n);
                            md.update(buf, 0, n);
                        }
                    }
                    extractedSha.put(low, bytesToHex(md.digest()));
                }
            }

            if (manifestStr == null || manifestStr.isEmpty() || manifestRawBytes == null) {
                throw new Exception("不是有效的热更新包（缺少 update_manifest.json）");
            }
            if (!SecurityGuard.verifyUpdateManifest(manifestRawBytes, manifestSigText)) {
                throw new Exception("热更新包数字签名校验失败（非官方签发或文件已被篡改）");
            }
            JSONObject manifest = new JSONObject(manifestStr);
            if (!"quizshell-update-v1".equals(manifest.optString("format", ""))) {
                throw new Exception("热更新包格式版本不兼容");
            }
            String version = manifest.optString("version", "").trim();
            if (version.isEmpty()) throw new Exception("热更新包缺少版本号");

            // 严格多租户隔离校验：定制租户仅接受同租户热更新包，公版仅接受公版包
            String localTid = readLocalTenantId();
            String pkgTid = manifest.optString("tenantId", "").trim();
            if (!pkgTid.equals(localTid)) {
                if (!localTid.isEmpty() && pkgTid.isEmpty()) {
                    throw new Exception("当前为定制租户版本（" + localTid + "），拒绝安装公版热更新包");
                }
                if (localTid.isEmpty() && !pkgTid.isEmpty()) {
                    throw new Exception("该更新包属于定制租户（" + pkgTid + "），无法安装到公版客户端");
                }
                throw new Exception("该更新包属于其他定制租户（" + pkgTid + "），无法安装到当前版本");
            }

            JSONObject filesObj = manifest.optJSONObject("files");
            if (filesObj == null || filesObj.length() == 0) {
                throw new Exception("热更新包签名清单 files 为空");
            }
            HashMap<String, String> manifestExpectedSha = new HashMap<String, String>();
            Iterator<String> keys = filesObj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                String normK = k.replace('\\', '/').replaceAll("^/+", "");
                if (normK.isEmpty() || normK.contains("//") || normK.contains(":") || normK.indexOf('\0') >= 0) {
                    throw new Exception("热更新包清单包含非法路径: " + k);
                }
                for (String seg : normK.split("/", -1)) {
                    if (seg.isEmpty() || ".".equals(seg) || "..".equals(seg) || seg.startsWith(".")) {
                        throw new Exception("热更新包清单包含非法路径段: " + k);
                    }
                }
                String low = normK.toLowerCase(Locale.US);
                if ("activation.js".equals(low) || "security_crypto.js".equals(low) || "brand.config.json".equals(low)) continue;
                if (manifestExpectedSha.containsKey(low)) {
                    throw new Exception("热更新包清单存在大小写冲突条目: " + k);
                }
                JSONObject fMeta = filesObj.optJSONObject(k);
                String expSha = fMeta != null ? fMeta.optString("sha256", "").trim().toLowerCase(Locale.US) : "";
                if (!expSha.matches("[0-9a-f]{64}")) {
                    throw new Exception("热更新包清单缺少有效校验码: " + k);
                }
                manifestExpectedSha.put(low, expSha);
            }
            if (manifestExpectedSha.isEmpty()) {
                throw new Exception("热更新包未包含任何可验证的前端更新文件");
            }
            for (String extraRel : extractedSha.keySet()) {
                if (!manifestExpectedSha.containsKey(extraRel)) {
                    throw new Exception("更新包包含未在签名清单声明的文件: " + extraRel);
                }
            }
            for (Map.Entry<String, String> reqEntry : manifestExpectedSha.entrySet()) {
                String actSha = extractedSha.get(reqEntry.getKey());
                if (!reqEntry.getValue().equals(actSha)) {
                    throw new Exception("文件完整性校验失败: " + reqEntry.getKey());
                }
            }
            if (!new File(stageWww, "index.html").isFile() || !new File(stageWww, "app.js").isFile()) {
                throw new Exception("热更新包缺少核心入口文件");
            }

            File prevReleaseDir = activeHotUpdateWwwDir != null ? activeHotUpdateWwwDir.getParentFile() : null;
            File releasesDir = new File(root, "releases");
            if (!releasesDir.exists()) releasesDir.mkdirs();
            File finalRelease = new File(releasesDir, "v" + version + "_" + System.currentTimeMillis());
            if (!stage.renameTo(finalRelease)) {
                throw new Exception("提交热更新目录失败");
            }
            File finalWww = new File(finalRelease, "www");
            JSONObject activeObj = new JSONObject();
            activeObj.put("version", version);
            activeObj.put("wwwDir", finalWww.getAbsolutePath());
            activeObj.put("forcePatch", manifest.optBoolean("forcePatch", false));
            activeObj.put("verified", false);
            activeObj.put("unverifiedBoots", 0);
            activeObj.put("installedAt", System.currentTimeMillis());
            writeFileAtomic(new File(root, "active.json"), activeObj.toString().getBytes(StandardCharsets.UTF_8));

            activeHotUpdateWwwDir = finalWww;
            activeHotUpdateVersion = version;
            cleanupOldHotUpdateReleases(releasesDir, finalRelease, prevReleaseDir);

            return new JSONObject()
                .put("ok", true)
                .put("kind", "qsup")
                .put("version", version)
                .put("needsRelaunch", true)
                .toString();
        } catch (Throwable err) {
            deleteRecursive(stage);
            try {
                return new JSONObject()
                    .put("ok", false)
                    .put("error", err.getMessage() != null ? err.getMessage() : "热更新解析失败")
                    .toString();
            } catch (Exception ignored) {
                return "{\"ok\":false,\"error\":\"热更新解析失败\"}";
            }
        }
    }

    /** 清理缓存目录中残留的待导入热更新临时包（取消或异常退出时防止磁盘空间泄漏）。 */
    void cleanupStalePendingUpdateFiles(File keepFile) {
        try {
            File cacheDir = host.getCacheDir();
            if (cacheDir == null || !cacheDir.isDirectory()) return;
            String keepPath = keepFile != null ? keepFile.getAbsolutePath() : "";
            File[] files = cacheDir.listFiles();
            if (files == null) return;
            for (File f : files) {
                if (f == null || !f.isFile()) continue;
                String name = f.getName();
                if (!name.startsWith("pending_update_") || !name.endsWith(".qsup")) continue;
                if (!keepPath.isEmpty() && keepPath.equals(f.getAbsolutePath())) continue;
                try { f.delete(); } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
    }

    private void emitAndroidUpdateProgress(final JSONObject snap) {
        updateProgressJson = snap.toString();
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    host.evaluateJs("window.__onAppUpdateProgress && window.__onAppUpdateProgress(" + updateProgressJson + ");");
                } catch (Throwable ignored) {}
            }
        });
    }

    private void launchApkInstaller(final File apkFile) {
        host.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Uri apkUri = Uri.parse("content://" + host.getPackageName() + ".fileprovider/updates/" + apkFile.getName());
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(apkUri, "application/vnd.android.package-archive");
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    host.startActivity(intent);
                } catch (Throwable t) {
                    Toast.makeText(host, "拉起系统安装器失败，请检查「允许安装未知来源应用」权限", Toast.LENGTH_LONG).show();
                }
            }
        });
    }

    /** 释放更新线程池与残留的临时更新包文件。 */
    void shutdown() {
        try { updateExecutor.shutdownNow(); } catch (Exception ignored) {}
        File curPendingUpd;
        synchronized (pendingUpdateLock) {
            curPendingUpd = pendingUpdateFile;
            pendingUpdateFile = null;
        }
        if (curPendingUpd != null && curPendingUpd.exists()) {
            try { curPendingUpd.delete(); } catch (Exception ignored) {}
        }
        cleanupStalePendingUpdateFiles(null);
    }

    private static String readSmallFileUtf8(File f) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (InputStream is = new FileInputStream(f)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        }
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    private static void writeFileAtomic(File dest, byte[] data) throws Exception {
        File parent = dest.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        File tmp = new File(dest.getAbsolutePath() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(data);
            fos.flush();
        }
        if (dest.exists()) dest.delete();
        if (!tmp.renameTo(dest)) {
            try (FileOutputStream fos = new FileOutputStream(dest)) {
                fos.write(data);
                fos.flush();
            }
            tmp.delete();
        }
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        try { f.delete(); } catch (Exception ignored) {}
    }

    private static String bytesToHex(byte[] hash) {
        StringBuilder sb = new StringBuilder(hash.length * 2);
        for (byte b : hash) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static boolean isAllowedWebExtension(String relPath) {
        if (relPath == null) return false;
        int dot = relPath.lastIndexOf('.');
        if (dot < 0) return false;
        return ALLOWED_WEB_EXTENSIONS.contains(relPath.substring(dot).toLowerCase(Locale.US));
    }

    private static String readStreamUtf8(InputStream is) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    /** 读取本地内置租户标识（优先 brand.config.json，其次 AssetKeyGen）。 */
    private String readLocalTenantId() {
        try {
            WebResourceResponse encResp = serveEncryptedAsset("file:///android_asset/www/brand.config.json");
            if (encResp != null && encResp.getData() != null) {
                try (InputStream is = encResp.getData()) {
                    JSONObject obj = new JSONObject(readStreamUtf8(is));
                    String tid = obj.optString("tenantId", "").trim();
                    if (!tid.isEmpty()) return tid;
                }
            }
        } catch (Throwable ignored) {}
        try (InputStream is = host.getAssets().open("www/brand.config.json")) {
            JSONObject obj = new JSONObject(readStreamUtf8(is));
            String tid = obj.optString("tenantId", "").trim();
            if (!tid.isEmpty()) return tid;
        } catch (Throwable ignored) {}
        try {
            Class<?> c = Class.forName("com.quizshell.app.AssetKeyGen");
            String tid = (String) c.getMethod("tenantId").invoke(null);
            if (tid != null && !tid.trim().isEmpty()) return tid.trim();
        } catch (Throwable ignored) {}
        return "";
    }

    /** 清理历史热更新释放目录，仅保留当前版本与上一稳定版本。 */
    private static void cleanupOldHotUpdateReleases(File releasesDir, File keepCurrent, File keepPrev) {
        if (releasesDir == null || !releasesDir.isDirectory()) return;
        File[] list = releasesDir.listFiles();
        if (list == null || list.length <= 2) return;
        String curPath = keepCurrent != null ? keepCurrent.getAbsolutePath() : "";
        String prevPath = keepPrev != null ? keepPrev.getAbsolutePath() : "";
        Arrays.sort(list, new Comparator<File>() {
            @Override
            public int compare(File a, File b) {
                return Long.compare(b.lastModified(), a.lastModified());
            }
        });
        int keptExtra = 0;
        for (File dir : list) {
            if (!dir.isDirectory()) continue;
            String p = dir.getAbsolutePath();
            if (p.equals(curPath) || (!prevPath.isEmpty() && p.equals(prevPath))) {
                continue;
            }
            if (keptExtra < 1) {
                keptExtra++;
                continue;
            }
            deleteRecursive(dir);
        }
    }
}
