package com.quizshell.app;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Android 原生安全防护中枢：
 * 1. APK 签名证书 SHA-256 防重打包自检
 * 2. .qsup 热更新包 Ed25519 强制验签
 * 3. 离线激活码 Ed25519 验签与老用户（选项 A）平滑兼容判定
 * 4. 阻止未验签伪造写入离线激活状态
 */
public final class SecurityGuard {

    private static final String PREF_NAME = "quiz_security_prefs";
    private static final String KEY_ACT_STATE = "activation_state";
    private static final String BAK_FILE_NAME = ".quiz_act_state.dat";
    private static final Pattern QZ2_PATTERN = Pattern.compile("QZ2-(?:(\\d{8})-)?([A-Za-z0-9_-]{86})(?![A-Za-z0-9_-])");

    private static volatile Boolean cachedSigValid = null;

    private SecurityGuard() {}

    /** 反射读取 AssetKeyGen 静态字符串字段（兼容未加固普通构建）。 */
    private static String readKeyGenString(String methodName) {
        try {
            Class<?> c = Class.forName("com.quizshell.app.AssetKeyGen");
            Object v = c.getMethod(methodName).invoke(null);
            return v == null ? "" : String.valueOf(v).trim();
        } catch (Throwable t) {
            return "";
        }
    }

    public static String getOfflinePubKeyHex() {
        return readKeyGenString("offlinePubKeyHex").toLowerCase(Locale.US);
    }

    public static String getUpdatePubKeyHex() {
        return readKeyGenString("updatePubKeyHex").toLowerCase(Locale.US);
    }

    public static String getTenantId() {
        return readKeyGenString("tenantId");
    }

    public static String getExpectedCertSha256() {
        return readKeyGenString("certSha256").toLowerCase(Locale.US);
    }

    /**
     * 校验当前运行中 APK 的签名证书 SHA-256 指纹是否与构建期注入值一致，防止二次打包。
     */
    @SuppressWarnings("deprecation")
    public static boolean isAppSignatureValid(Context ctx) {
        Boolean cached = cachedSigValid;
        if (cached != null) return cached;
        String expected = getExpectedCertSha256();
        if (expected.isEmpty()) {
            cachedSigValid = Boolean.TRUE;
            return true;
        }
        if (ctx == null) return false;
        try {
            PackageManager pm = ctx.getPackageManager();
            String pkg = ctx.getPackageName();
            Signature[] sigs = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                SigningInfo si = pi.signingInfo;
                if (si != null) {
                    sigs = si.hasMultipleSigners() ? si.getApkContentsSigners() : si.getSigningCertificateHistory();
                }
            } else {
                PackageInfo pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
                sigs = pi.signatures;
            }
            if (sigs == null || sigs.length == 0) {
                cachedSigValid = Boolean.FALSE;
                return false;
            }
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            for (Signature s : sigs) {
                if (s == null) continue;
                byte[] digest = md.digest(s.toByteArray());
                String hex = toLowerHex(digest);
                if (constantTimeEquals(hex, expected)) {
                    cachedSigValid = Boolean.TRUE;
                    return true;
                }
            }
        } catch (Throwable ignored) {}
        cachedSigValid = Boolean.FALSE;
        return false;
    }

    /**
     * 校验 .qsup 热更新包的 update_manifest.json 签名。
     * 当客户端内置了 updatePubKeyHex 时，必须提供有效 Ed25519 签名；未内置公钥（纯调试包）时放行。
     */
    public static boolean verifyUpdateManifest(byte[] manifestBytes, String sigText) {
        String pubHex = getUpdatePubKeyHex();
        if (pubHex.isEmpty()) return true;
        if (manifestBytes == null || manifestBytes.length == 0) return false;
        if (sigText == null || sigText.trim().isEmpty()) return false;
        return Ed25519Verifier.verifyHex(pubHex, manifestBytes, sigText.trim());
    }

    /** 规范化设备码为短码（与前端 shortDev 逐字符一致）。 */
    public static String normalizeShortDevice(String dev) {
        if (dev == null) return "";
        String clean = dev.trim().replaceFirst("(?i)^(AND:|DEV:)", "");
        return clean.toUpperCase(Locale.US).replaceAll("[^A-Z0-9]", "");
    }

    private static String shortDev16(String dev) {
        String s = normalizeShortDevice(dev);
        return s.length() > 16 ? s.substring(0, 16) : s;
    }

    private static boolean sameDevice(String a, String b) {
        if (a == null || b == null) return false;
        String sa = a.trim().toUpperCase(Locale.US);
        String sb = b.trim().toUpperCase(Locale.US);
        if (sa.isEmpty() || sb.isEmpty()) return false;
        if (sa.equals(sb)) return true;
        String da = shortDev16(sa);
        String db = shortDev16(sb);
        return !da.isEmpty() && da.equals(db);
    }

    public static String buildActivationMessage(String deviceId, String tenantId, String expStr) {
        String dev = shortDev16(deviceId);
        String tid = tenantId == null ? "" : tenantId.trim();
        String exp = (expStr == null || expStr.trim().isEmpty()) ? "0" : expStr.trim();
        return "QZACT2|" + dev + "|" + tid + "|" + exp;
    }

    public static boolean isExpValid(String expStr) {
        String exp = expStr == null ? "0" : expStr.trim();
        if (exp.isEmpty() || "0".equals(exp)) return true;
        if (!exp.matches("\\d{8}")) return false;
        String today = new SimpleDateFormat("yyyyMMdd", Locale.US).format(new Date());
        return today.compareTo(exp) <= 0;
    }

    /** 从原生私有存储读取持久化激活状态字符串。 */
    public static String readStoredActivationState(Context ctx) {
        if (ctx == null) return "";
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREF_NAME, Activity.MODE_PRIVATE);
            String state = sp.getString(KEY_ACT_STATE, null);
            if (state != null && !state.isEmpty()) return state;
            File bakFile = new File(ctx.getFilesDir(), BAK_FILE_NAME);
            if (bakFile.isFile()) {
                try (FileInputStream fis = new FileInputStream(bakFile)) {
                    byte[] buf = new byte[(int) bakFile.length()];
                    int read = 0;
                    while (read < buf.length) {
                        int r = fis.read(buf, read, buf.length - read);
                        if (r == -1) break;
                        read += r;
                    }
                    String bakStr = new String(buf, 0, read, StandardCharsets.UTF_8);
                    if (!bakStr.isEmpty()) {
                        sp.edit().putString(KEY_ACT_STATE, bakStr).apply();
                        return bakStr;
                    }
                }
            }
        } catch (Throwable ignored) {}
        return "";
    }

    /** 将已校验通过的激活状态持久化写入原生双份存储。 */
    public static void writeStoredActivationState(Context ctx, String stateJson) {
        if (ctx == null) return;
        String val = stateJson == null ? "" : stateJson;
        try {
            SharedPreferences sp = ctx.getSharedPreferences(PREF_NAME, Activity.MODE_PRIVATE);
            if (val.isEmpty()) sp.edit().remove(KEY_ACT_STATE).apply();
            else sp.edit().putString(KEY_ACT_STATE, val).apply();
        } catch (Throwable ignored) {}
        try {
            File bakFile = new File(ctx.getFilesDir(), BAK_FILE_NAME);
            if (val.isEmpty()) {
                if (bakFile.exists()) bakFile.delete();
            } else {
                try (FileOutputStream fos = new FileOutputStream(bakFile)) {
                    fos.write(val.getBytes(StandardCharsets.UTF_8));
                    fos.flush();
                }
            }
        } catch (Throwable ignored) {}
    }

    /**
     * 判定当前设备是否已通过原生激活校验：
     * - 未启用离线公钥且未传强制门禁时返回 true；
     * - 支持新版 m == "ed25519" 严格非对称验签；
     * - 选项 A 平滑兼容：信任升级前已写入原生私有存储的 m == "offline" 老用户记录。
     */
    public static boolean isActivated(Context ctx, String deviceId) {
        if (!isAppSignatureValid(ctx)) return false;
        String pubHex = getOfflinePubKeyHex();
        if (pubHex.isEmpty()) return true; // 免激活公开版或在线模式未配置离线公钥
        String raw = readStoredActivationState(ctx);
        if (raw == null || raw.isEmpty()) return false;
        try {
            JSONObject obj = new JSONObject(raw);
            String mode = obj.optString("m", "");
            String savedDev = obj.optString("d", "");
            if (!sameDevice(savedDev, deviceId)) return false;

            if ("ed25519".equals(mode)) {
                String sig = obj.optString("sig", "").trim();
                String exp = obj.optString("exp", "0").trim();
                if (sig.isEmpty() || !isExpValid(exp)) return false;
                String msg = buildActivationMessage(deviceId, getTenantId(), exp);
                return Ed25519Verifier.verifyUtf8(pubHex, msg, sig);
            }

            // 选项 A：仅信任升级前已存在于原生私有存储的老记录（h 为 64 位 SHA256/HMAC hex）
            if ("offline".equals(mode)) {
                String h = obj.optString("h", "").trim();
                long ts = obj.optLong("t", 0L);
                return h.matches("[0-9a-fA-F]{64}") && ts > 0L;
            }
            return false;
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * 校验用户输入的 QZ2-... 离线激活码并在验证通过后原子落盘。
     */
    public static JSONObject verifyAndSaveOfflineActivation(Context ctx, String deviceId, String rawInput) {
        JSONObject res = new JSONObject();
        try {
            if (!isAppSignatureValid(ctx)) {
                return res.put("ok", false).put("error", "应用签名校验异常，拒绝激活");
            }
            String pubHex = getOfflinePubKeyHex();
            if (pubHex.isEmpty()) {
                return res.put("ok", false).put("error", "当前版本未启用离线门禁");
            }
            Matcher m = QZ2_PATTERN.matcher(rawInput == null ? "" : rawInput.trim());
            if (!m.find()) {
                return res.put("ok", false).put("error", "激活码格式不正确，请完整复制 QZ2- 开头的激活码");
            }
            String exp = m.group(1) != null ? m.group(1) : "0";
            String sigB64u = m.group(2);
            if (!isExpValid(exp)) {
                return res.put("ok", false).put("error", "该激活码已过有效期（" + exp + "），请联系出题方续期");
            }
            String msg = buildActivationMessage(deviceId, getTenantId(), exp);
            if (!Ed25519Verifier.verifyUtf8(pubHex, msg, sigB64u)) {
                return res.put("ok", false).put("error", "激活码无效或与本机设备码不匹配，请核对后重试");
            }
            String normCode = "0".equals(exp) ? ("QZ2-" + sigB64u) : ("QZ2-" + exp + "-" + sigB64u);
            String codeSha = sha256Hex(normCode);
            JSONObject stateObj = new JSONObject()
                    .put("m", "ed25519")
                    .put("d", "AND:" + normalizeShortDevice(deviceId))
                    .put("sig", sigB64u)
                    .put("exp", exp)
                    .put("h", codeSha)
                    .put("t", System.currentTimeMillis());
            writeStoredActivationState(ctx, stateObj.toString());
            return res.put("ok", true).put("state", stateObj);
        } catch (Throwable t) {
            try { return res.put("ok", false).put("error", "激活校验失败"); } catch (Exception ignored) { return res; }
        }
    }

    /**
     * 拦截 JS 桥写入激活状态：严禁新写入未经过 Ed25519 验签的 m=="offline" 伪造记录。
     */
    public static boolean canPersistActivationState(Context ctx, String deviceId, String jsonStr) {
        if (jsonStr == null || jsonStr.trim().isEmpty()) return true;
        try {
            JSONObject obj = new JSONObject(jsonStr);
            String mode = obj.optString("m", "");
            if ("offline".equals(mode)) {
                return false; // 严禁从 JS 桥新写入旧版对称 offline 记录
            }
            if ("ed25519".equals(mode)) {
                String pubHex = getOfflinePubKeyHex();
                if (pubHex.isEmpty()) return false;
                String savedDev = obj.optString("d", "");
                String sig = obj.optString("sig", "").trim();
                String exp = obj.optString("exp", "0").trim();
                if (!sameDevice(savedDev, deviceId) || !isExpValid(exp)) return false;
                String msg = buildActivationMessage(deviceId, getTenantId(), exp);
                return Ed25519Verifier.verifyUtf8(pubHex, msg, sig);
            }
            // 在线服务器模式（无 m=='offline'）允许写入
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    private static String sha256Hex(String text) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        return toLowerHex(md.digest(text.getBytes(StandardCharsets.UTF_8)));
    }

    private static String toLowerHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.US, "%02x", b & 0xff));
        return sb.toString();
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null || a.length() != b.length()) return false;
        int diff = 0;
        for (int i = 0; i < a.length(); i++) diff |= (a.charAt(i) ^ b.charAt(i));
        return diff == 0;
    }
}
