package com.quizshell.app;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SNIServerName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Android 原生 WebDAV HTTP/HTTPS 请求客户端。
 * 提供 MKCOL / PROPFIND 原始 HTTP/1.1 实现、严格 HTTPS 主机名与 SNI 校验、
 * 全量 DNS 安全检查、防 HTTPS→HTTP 降级重定向与后台异步请求调度。
 */
final class WebDavHttpClient {

    private final ExecutorService webdavExecutor = Executors.newFixedThreadPool(2);

    /**
     * 校验 WebDAV 目标 URL 是否合法（协议、域名、路径穿越及全量 DNS 非回环/链路本地校验）。
     *
     * @return 通过时返回 {@code null}，否则返回具体拦截原因码。
     */
    static String checkWebdavUrlReason(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return "invalid_url";
        try {
            URI uri = new URI(rawUrl.trim());
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.US);
            if (!"http".equals(scheme) && !"https".equals(scheme)) {
                return "scheme_not_allowed";
            }
            String host = uri.getHost();
            if (host == null || host.trim().isEmpty()) {
                return "host_not_allowed";
            }
            String hostLower = host.trim().toLowerCase(Locale.US);
            if ("localhost".equals(hostLower) || "localhost.localdomain".equals(hostLower)
                    || hostLower.endsWith(".localhost") || hostLower.endsWith(".local")) {
                return "host_not_allowed";
            }
            String path = uri.getPath() == null ? "" : uri.getPath();
            if (path.indexOf('\\') >= 0 || path.indexOf('\0') >= 0) {
                return "path_not_allowed";
            }
            for (String seg : path.split("/")) {
                if ("..".equals(seg)) return "path_not_allowed";
            }
            InetAddress[] addrs = InetAddress.getAllByName(hostLower);
            if (addrs == null || addrs.length == 0) {
                return "host_not_allowed";
            }
            for (InetAddress addr : addrs) {
                if (addr.isLoopbackAddress() || addr.isLinkLocalAddress()
                        || addr.isAnyLocalAddress() || addr.isMulticastAddress()) {
                    return "host_not_allowed";
                }
            }
            return null;
        } catch (Throwable err) {
            return "invalid_url";
        }
    }

    private static JSONObject sendRawWebdavHttp1(String method, URL url, Map<String, String> headers, byte[] bodyBytes, int timeoutMs) throws Exception {
        String host = url.getHost();
        boolean isHttps = "https".equalsIgnoreCase(url.getProtocol());
        int port = url.getPort() != -1 ? url.getPort() : (isHttps ? 443 : 80);
        String reqPath = (url.getPath() == null || url.getPath().isEmpty()) ? "/" : url.getPath();
        if (url.getQuery() != null && !url.getQuery().isEmpty()) {
            reqPath += "?" + url.getQuery();
        }
        Socket sock = null;
        try {
            if (isHttps) {
                SSLSocketFactory factory = (SSLSocketFactory) SSLSocketFactory.getDefault();
                SSLSocket ssl = (SSLSocket) factory.createSocket();
                SSLParameters sslParams = ssl.getSSLParameters();
                sslParams.setEndpointIdentificationAlgorithm("HTTPS");
                boolean isLiteralIp = host.matches("^[0-9.]+$") || host.indexOf(':') >= 0;
                if (!isLiteralIp && !host.isEmpty()) {
                    sslParams.setServerNames(Collections.<SNIServerName>singletonList(
                            new javax.net.ssl.SNIHostName(host)));
                }
                ssl.setSSLParameters(sslParams);
                ssl.connect(new InetSocketAddress(host, port), timeoutMs);
                ssl.setSoTimeout(timeoutMs);
                ssl.startHandshake();
                if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, ssl.getSession())) {
                    try { ssl.close(); } catch (Throwable ignored) {}
                    throw new SSLPeerUnverifiedException("HTTPS hostname verification failed for " + host);
                }
                sock = ssl;
            } else {
                sock = new Socket();
                sock.connect(new InetSocketAddress(host, port), timeoutMs);
                sock.setSoTimeout(timeoutMs);
            }
            StringBuilder sb = new StringBuilder();
            sb.append(method).append(' ').append(reqPath).append(" HTTP/1.1\r\n");
            sb.append("Host: ").append(host);
            if (url.getPort() != -1) sb.append(':').append(port);
            sb.append("\r\nConnection: close\r\n");
            boolean hasLen = false;
            for (Map.Entry<String, String> en : headers.entrySet()) {
                String hk = en.getKey();
                if ("connection".equalsIgnoreCase(hk) || "host".equalsIgnoreCase(hk)) continue;
                if ("content-length".equalsIgnoreCase(hk)) hasLen = true;
                String hv = String.valueOf(en.getValue()).replace("\r", "").replace("\n", "");
                sb.append(hk).append(": ").append(hv).append("\r\n");
            }
            if (bodyBytes != null && !hasLen) {
                sb.append("Content-Length: ").append(bodyBytes.length).append("\r\n");
            }
            sb.append("\r\n");
            OutputStream out = sock.getOutputStream();
            out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
            if (bodyBytes != null && bodyBytes.length > 0) {
                out.write(bodyBytes);
            }
            out.flush();

            InputStream in = new BufferedInputStream(sock.getInputStream());
            ByteArrayOutputStream rawResp = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            int maxBytes = 8 * 1024 * 1024 + 65536;
            while ((n = in.read(buf)) != -1) {
                if (rawResp.size() + n > maxBytes) {
                    return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "response_too_large");
                }
                rawResp.write(buf, 0, n);
            }
            byte[] all = rawResp.toByteArray();
            int hdrEnd = -1;
            for (int i = 0; i <= all.length - 4; i++) {
                if (all[i] == '\r' && all[i + 1] == '\n' && all[i + 2] == '\r' && all[i + 3] == '\n') {
                    hdrEnd = i;
                    break;
                }
            }
            if (hdrEnd < 0) {
                return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "invalid_http_response");
            }
            String hdrBlock = new String(all, 0, hdrEnd, StandardCharsets.ISO_8859_1);
            String[] hdrLines = hdrBlock.split("\r\n");
            int statusCode = 0;
            if (hdrLines.length > 0) {
                String[] parts = hdrLines[0].split(" ");
                if (parts.length >= 2) {
                    try { statusCode = Integer.parseInt(parts[1].trim()); } catch (NumberFormatException ignored) {}
                }
            }
            JSONObject respHeaders = new JSONObject();
            boolean isChunked = false;
            String location = null;
            for (int i = 1; i < hdrLines.length; i++) {
                int col = hdrLines[i].indexOf(':');
                if (col <= 0) continue;
                String k = hdrLines[i].substring(0, col).trim().toLowerCase(Locale.US);
                String v = hdrLines[i].substring(col + 1).trim();
                if ("etag".equals(k) || "last-modified".equals(k) || "content-type".equals(k)) {
                    respHeaders.put(k, v);
                } else if ("transfer-encoding".equals(k) && v.toLowerCase(Locale.US).contains("chunked")) {
                    isChunked = true;
                } else if ("location".equals(k)) {
                    location = v;
                }
            }
            byte[] bodyRaw = new byte[Math.max(0, all.length - hdrEnd - 4)];
            System.arraycopy(all, hdrEnd + 4, bodyRaw, 0, bodyRaw.length);
            if (isChunked && bodyRaw.length > 0) {
                ByteArrayOutputStream decoded = new ByteArrayOutputStream();
                int pos = 0;
                while (pos < bodyRaw.length) {
                    int crlf = -1;
                    for (int k = pos; k < bodyRaw.length - 1; k++) {
                        if (bodyRaw[k] == '\r' && bodyRaw[k + 1] == '\n') { crlf = k; break; }
                    }
                    if (crlf < 0) break;
                    String hex = new String(bodyRaw, pos, crlf - pos, StandardCharsets.ISO_8859_1).split(";")[0].trim();
                    int cLen = 0;
                    try { cLen = Integer.parseInt(hex, 16); } catch (NumberFormatException ignored) { break; }
                    pos = crlf + 2;
                    if (cLen <= 0 || pos + cLen > bodyRaw.length) break;
                    decoded.write(bodyRaw, pos, cLen);
                    pos += cLen + 2;
                }
                bodyRaw = decoded.toByteArray();
            }
            JSONObject res = new JSONObject()
                .put("ok", statusCode >= 200 && statusCode < 300)
                .put("status", statusCode)
                .put("text", new String(bodyRaw, StandardCharsets.UTF_8))
                .put("headers", respHeaders);
            if (location != null) res.put("_location", location);
            return res;
        } finally {
            if (sock != null) {
                try { sock.close(); } catch (Exception ignored) {}
            }
        }
    }

    /** 同步执行 WebDAV HTTP 请求并返回 JSON 字符串结果。 */
    String executeWebdavHttpRequest(String method, String urlStr, String headersJson, String bodyText, int timeoutMs) {
        try {
            String m = method == null ? "GET" : method.trim().toUpperCase(Locale.US);
            if (!("GET".equals(m) || "PUT".equals(m) || "HEAD".equals(m) || "MKCOL".equals(m) || "PROPFIND".equals(m) || "DELETE".equals(m) || "OPTIONS".equals(m))) {
                return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "method_not_allowed").toString();
            }
            if (urlStr == null || urlStr.trim().isEmpty()) {
                return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "invalid_url").toString();
            }
            String curUrl;
            try {
                curUrl = encodeHttpUrl(urlStr);
            } catch (Exception encodeErr) {
                return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "invalid_url").toString();
            }
            String errReason = checkWebdavUrlReason(curUrl);
            if (errReason != null) {
                return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", errReason).toString();
            }
            LinkedHashMap<String, String> safeHeaders = new LinkedHashMap<String, String>();
            if (headersJson != null && !headersJson.trim().isEmpty()) {
                try {
                    JSONObject hObj = new JSONObject(headersJson);
                    Iterator<String> it = hObj.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        if (k == null) continue;
                        String kl = k.trim().toLowerCase(Locale.US);
                        if ("authorization".equals(kl) || "content-type".equals(kl) || "accept".equals(kl)
                                || "depth".equals(kl) || "if-match".equals(kl) || "if-none-match".equals(kl)
                                || "content-encoding".equals(kl) || "overwrite".equals(kl) || "user-agent".equals(kl)) {
                            safeHeaders.put(k.trim(), hObj.optString(k, ""));
                        }
                    }
                } catch (Exception ignored) {}
            }
            byte[] dataBytes = null;
            if (bodyText != null && ("PUT".equals(m) || "PROPFIND".equals(m))) {
                dataBytes = bodyText.getBytes(StandardCharsets.UTF_8);
                if (dataBytes.length > 8 * 1024 * 1024) {
                    return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "payload_too_large").toString();
                }
            }
            int safeTimeout = Math.max(1000, Math.min(90000, timeoutMs > 0 ? timeoutMs : 20000));
            for (int hop = 0; hop < 4; hop++) {
                URL u = new URL(curUrl);
                if ("MKCOL".equals(m) || "PROPFIND".equals(m)) {
                    JSONObject rawRes = sendRawWebdavHttp1(m, u, safeHeaders, dataBytes, safeTimeout);
                    int st = rawRes.optInt("status", 0);
                    if ((st == 301 || st == 302 || st == 307 || st == 308) && rawRes.has("_location")) {
                        String nextUrl = encodeHttpUrl(new URL(u, rawRes.optString("_location", "")).toString());
                        String nextErr = checkWebdavUrlReason(nextUrl);
                        if (nextErr != null) {
                            return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "redirect_not_allowed: " + nextErr).toString();
                        }
                        URL nextU = new URL(nextUrl);
                        if ("https".equalsIgnoreCase(u.getProtocol()) && !"https".equalsIgnoreCase(nextU.getProtocol())) {
                            return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "redirect_not_allowed: https_downgrade").toString();
                        }
                        if (!u.getProtocol().equalsIgnoreCase(nextU.getProtocol()) || !u.getAuthority().equalsIgnoreCase(nextU.getAuthority())) {
                            Iterator<String> hkIt = safeHeaders.keySet().iterator();
                            while (hkIt.hasNext()) {
                                if ("authorization".equalsIgnoreCase(hkIt.next())) hkIt.remove();
                            }
                        }
                        curUrl = nextUrl;
                        continue;
                    }
                    rawRes.remove("_location");
                    return rawRes.toString();
                }

                HttpURLConnection conn = (HttpURLConnection) u.openConnection();
                conn.setConnectTimeout(safeTimeout);
                conn.setReadTimeout(safeTimeout);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod(m);
                for (Map.Entry<String, String> en : safeHeaders.entrySet()) {
                    conn.setRequestProperty(en.getKey(), en.getValue());
                }
                if (dataBytes != null) {
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(dataBytes.length);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(dataBytes);
                        os.flush();
                    }
                }
                int code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null || loc.isEmpty()) {
                        return new JSONObject().put("ok", false).put("status", code).put("headers", new JSONObject()).put("error", "HTTP " + code).toString();
                    }
                    String nextUrl = encodeHttpUrl(new URL(u, loc).toString());
                    String nextErr = checkWebdavUrlReason(nextUrl);
                    if (nextErr != null) {
                        return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "redirect_not_allowed: " + nextErr).toString();
                    }
                    URL nextU = new URL(nextUrl);
                    if ("https".equalsIgnoreCase(u.getProtocol()) && !"https".equalsIgnoreCase(nextU.getProtocol())) {
                        return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "redirect_not_allowed: https_downgrade").toString();
                    }
                    if (!u.getProtocol().equalsIgnoreCase(nextU.getProtocol()) || !u.getAuthority().equalsIgnoreCase(nextU.getAuthority())) {
                        Iterator<String> hkIt = safeHeaders.keySet().iterator();
                        while (hkIt.hasNext()) {
                            if ("authorization".equalsIgnoreCase(hkIt.next())) hkIt.remove();
                        }
                    }
                    curUrl = nextUrl;
                    continue;
                }
                JSONObject respHeaders = new JSONObject();
                String etag = conn.getHeaderField("ETag");
                String lastMod = conn.getHeaderField("Last-Modified");
                String ctype = conn.getHeaderField("Content-Type");
                if (etag != null && !etag.trim().isEmpty()) respHeaders.put("etag", etag.trim());
                if (lastMod != null && !lastMod.trim().isEmpty()) respHeaders.put("last-modified", lastMod.trim());
                if (ctype != null && !ctype.trim().isEmpty()) respHeaders.put("content-type", ctype.trim());

                InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String bodyOut = "";
                if (stream != null && !"HEAD".equals(m)) {
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] rbuf = new byte[16384];
                    int rn;
                    int limit = 8 * 1024 * 1024;
                    try (InputStream bis = new BufferedInputStream(stream)) {
                        while ((rn = bis.read(rbuf)) != -1) {
                            if (bos.size() + rn > limit) {
                                conn.disconnect();
                                return new JSONObject().put("ok", false).put("status", 0).put("headers", respHeaders).put("error", "response_too_large").toString();
                            }
                            bos.write(rbuf, 0, rn);
                        }
                    }
                    bodyOut = new String(bos.toByteArray(), StandardCharsets.UTF_8);
                }
                conn.disconnect();
                return new JSONObject()
                    .put("ok", code >= 200 && code < 300)
                    .put("status", code)
                    .put("text", bodyOut)
                    .put("headers", respHeaders)
                    .toString();
            }
            return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", "too_many_redirects").toString();
        } catch (Throwable err) {
            try {
                return new JSONObject().put("ok", false).put("status", 0).put("headers", new JSONObject()).put("error", String.valueOf(err.getMessage())).toString();
            } catch (Exception ignored) {
                return "{\"ok\":false,\"status\":0,\"headers\":{},\"error\":\"webdav_request_failed\"}";
            }
        }
    }

    /** 后台线程异步执行 WebDAV HTTP 请求，完成后通过 __onWebdavHttpDone 回调 WebView。 */
    boolean executeAsync(final MainActivity host, final String reqId, final String method, final String url, final String headersJson, final String bodyText, final int timeoutMs) {
        if (reqId == null || reqId.isEmpty() || host.isDestroyed()) return false;
        try {
            webdavExecutor.execute(new Runnable() {
                @Override
                public void run() {
                    String payload;
                    try {
                        payload = executeWebdavHttpRequest(method, url, headersJson, bodyText, timeoutMs);
                    } catch (Throwable t) {
                        try {
                            payload = new JSONObject()
                                .put("ok", false)
                                .put("status", 0)
                                .put("headers", new JSONObject())
                                .put("error", t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName())
                                .toString();
                        } catch (Exception ignored) {
                            payload = "{\"ok\":false,\"status\":0,\"headers\":{},\"error\":\"webdav_native_error\"}";
                        }
                    }
                    final String finalPayload = payload;
                    host.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                if (host.isDestroyed()) return;
                                host.evaluateJs(
                                    "window.__onWebdavHttpDone && window.__onWebdavHttpDone("
                                        + JSONObject.quote(reqId) + ","
                                        + JSONObject.quote(finalPayload) + ");"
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

    /** 对 HTTP URL 中的中文等非 ASCII 字符及空格做 UTF-8 百分号编码，保留合法结构符。 */
    static String encodeHttpUrl(String rawUrl) throws Exception {
        URL u = new URL(rawUrl.trim());
        String path = encodeUrlComponentKeep(u.getPath(), "/%:@!$&'()*+,;=-._~");
        String query = u.getQuery() == null ? null : encodeUrlComponentKeep(u.getQuery(), "/%:@!$&'()*+,;=?-._~");
        String ref = u.getRef() == null ? null : encodeUrlComponentKeep(u.getRef(), "/%:@!$&'()*+,;=?-._~");
        StringBuilder sb = new StringBuilder();
        sb.append(u.getProtocol()).append("://");
        if (u.getUserInfo() != null && !u.getUserInfo().isEmpty()) {
            sb.append(u.getUserInfo()).append("@");
        }
        sb.append(u.getHost());
        if (u.getPort() != -1) {
            sb.append(":").append(u.getPort());
        }
        sb.append(path);
        if (query != null) sb.append("?").append(query);
        if (ref != null) sb.append("#").append(ref);
        return sb.toString();
    }

    static String encodeUrlComponentKeep(String s, String safeChars) {
        if (s == null || s.isEmpty()) return "";
        StringBuilder out = new StringBuilder(s.length() + 16);
        for (int i = 0; i < s.length(); ) {
            int cp = s.codePointAt(i);
            int charCount = Character.charCount(cp);
            if (cp < 128 && (Character.isLetterOrDigit(cp) || safeChars.indexOf(cp) >= 0)) {
                out.append((char) cp);
            } else {
                byte[] bytes = s.substring(i, i + charCount).getBytes(StandardCharsets.UTF_8);
                for (byte b : bytes) {
                    out.append('%');
                    out.append(String.format(Locale.US, "%02X", b & 0xff));
                }
            }
            i += charCount;
        }
        return out.toString();
    }

    /** 关闭内部请求线程池。 */
    void shutdown() {
        try { webdavExecutor.shutdownNow(); } catch (Exception ignored) {}
    }
}
