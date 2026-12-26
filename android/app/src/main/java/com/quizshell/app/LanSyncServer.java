package com.quizshell.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/**
 * 局域网 / 手机热点免流量双向学习记录同步服务端。
 * 支持手动 4 位配对码模式与快速握手（双向设备确认）模式，内置 gzip 压缩与 PIN 暴力尝试锁定。
 */
final class LanSyncServer {

    static final int LAN_SYNC_MAX_BYTES = 50 * 1024 * 1024;

    private final MainActivity host;
    private final Object lanSyncOpLock = new Object();
    private final Object lanSyncLock = new Object();
    private final Object lanSyncAskLock = new Object();
    private final ExecutorService lanSyncExecutor = Executors.newFixedThreadPool(4);

    private volatile ServerSocket lanSyncSocket = null;
    private volatile Thread lanSyncThread = null;
    private volatile String lanSyncPin = null;
    private volatile boolean lanSyncQuickMode = false;
    private volatile String lanSyncToken = null;
    private volatile String lanSyncLocalPayload = null;
    private volatile String lanSyncReceivedPayload = null;
    private volatile long lanSyncExpireAt = 0L;
    private volatile String lanSyncPendingAskId = null;
    private volatile String lanSyncPendingAskDevice = null;
    private volatile int lanSyncPendingAskDecision = 0; // 0=等待 1=允许 -1=拒绝
    private int lanSyncPinFailCount = 0;
    private long lanSyncPinLockedUntil = 0L;

    LanSyncServer(MainActivity host) {
        this.host = host;
    }

    /** 枚举本机可用的私网 IPv4 地址（热点与 Wi-Fi 网卡优先）。 */
    List<String> collectLanIps() {
        List<String> priorityIps = new ArrayList<String>();
        List<String> otherIps = new ArrayList<String>();
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                try {
                    if (!ni.isUp() || ni.isLoopback() || ni.isVirtual()) continue;
                } catch (Exception e) {
                    continue;
                }
                String ifName = ni.getName() != null ? ni.getName().toLowerCase(Locale.US) : "";
                boolean isWifiOrHotspot = ifName.startsWith("ap") || ifName.startsWith("softap")
                        || ifName.startsWith("swlan") || ifName.startsWith("wlan")
                        || ifName.startsWith("rndis");
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress()) continue;
                    if (!a.isSiteLocalAddress()) continue;
                    String addrHost = a.getHostAddress();
                    if (isWifiOrHotspot || addrHost.startsWith("192.168.")) {
                        if (!priorityIps.contains(addrHost)) priorityIps.add(addrHost);
                    } else {
                        if (!otherIps.contains(addrHost)) otherIps.add(addrHost);
                    }
                }
            }
        } catch (Throwable t) {}
        priorityIps.addAll(otherIps);
        return priorityIps;
    }

    /** 返回局域网题库分发站探测线索（JSON）。 */
    String getLanServerHintJson() {
        try {
            List<String> list = collectLanIps();
            if (list.isEmpty()) return "";
            JSONArray ips = new JSONArray();
            for (String ip : list) ips.put(ip);
            return new JSONObject().put("ip", list.get(0)).put("ips", ips).toString();
        } catch (Throwable t) {
            return "";
        }
    }

    /** 启动局域网 / 手机热点双向同步服务端。 */
    String start(String payloadJson, boolean quickMode) {
        synchronized (lanSyncOpLock) {
            stop();
            if (host.isDestroyed() || lanSyncExecutor.isShutdown()) {
                return "{\"ok\":false,\"error\":\"activity_destroyed\"}";
            }
            try {
                if (payloadJson == null || payloadJson.isEmpty()) payloadJson = "{}";
                ServerSocket srv = null;
                for (int p = 28795; p <= 28805; p++) {
                    try {
                        srv = new ServerSocket(p);
                        break;
                    } catch (Exception ignored) {}
                }
                if (srv == null) srv = new ServerSocket(0);

                SecureRandom rng = new SecureRandom();
                String pin = quickMode
                        ? String.format(Locale.US, "%08x%08x", rng.nextInt(), rng.nextInt())
                        : String.valueOf(1000 + rng.nextInt(9000));
                String sessionToken = String.format(Locale.US, "%08x%08x", rng.nextInt(), rng.nextInt());
                long ttlMs = quickMode ? (2 * 60 * 1000L) : (10 * 60 * 1000L);
                final ServerSocket serverRef = srv;
                synchronized (lanSyncLock) {
                    lanSyncSocket = serverRef;
                    lanSyncPin = pin;
                    lanSyncQuickMode = quickMode;
                    lanSyncToken = sessionToken;
                    lanSyncLocalPayload = payloadJson;
                    lanSyncReceivedPayload = null;
                    lanSyncExpireAt = System.currentTimeMillis() + ttlMs;
                    lanSyncPinFailCount = 0;
                    lanSyncPinLockedUntil = 0L;
                }
                synchronized (lanSyncAskLock) {
                    lanSyncPendingAskId = null;
                    lanSyncPendingAskDevice = null;
                    lanSyncPendingAskDecision = 0;
                }

                Thread acceptThread = new Thread(new Runnable() {
                    @Override
                    public void run() {
                        while (!serverRef.isClosed()) {
                            try {
                                final Socket client = serverRef.accept();
                                try {
                                    lanSyncExecutor.execute(new Runnable() {
                                        @Override
                                        public void run() {
                                            handleLanSyncClient(client, serverRef);
                                        }
                                    });
                                } catch (RejectedExecutionException rej) {
                                    try { client.close(); } catch (Exception ignored) {}
                                }
                            } catch (Exception e) {
                                break;
                            }
                        }
                    }
                });
                acceptThread.setDaemon(true);
                acceptThread.start();
                synchronized (lanSyncLock) {
                    lanSyncThread = acceptThread;
                }

                List<String> ips = collectLanIps();
                JSONArray ipArr = new JSONArray();
                for (String ip : ips) ipArr.put(ip);
                String primaryIp = ips.isEmpty() ? "127.0.0.1" : ips.get(0);
                int port = serverRef.getLocalPort();
                return new JSONObject()
                        .put("ok", true)
                        .put("quick", quickMode)
                        .put("device", host.buildDeviceDisplayName())
                        .put("token", sessionToken)
                        .put("pin", pin)
                        .put("port", port)
                        .put("ip", primaryIp)
                        .put("ips", ipArr)
                        .put("url", "http://" + primaryIp + ":" + port)
                        .toString();
            } catch (Throwable t) {
                stop();
                try {
                    return new JSONObject()
                            .put("ok", false)
                            .put("error", t.getMessage() != null ? t.getMessage() : "启动同步服务失败")
                            .toString();
                } catch (Exception ignored) {
                    return "{\"ok\":false}";
                }
            }
        }
    }

    /** 停止当前同步监听并唤醒等待中的确认请求。 */
    void stop() {
        synchronized (lanSyncOpLock) {
            ServerSocket toClose;
            synchronized (lanSyncLock) {
                toClose = lanSyncSocket;
                lanSyncSocket = null;
                lanSyncThread = null;
                lanSyncPin = null;
                lanSyncQuickMode = false;
                lanSyncToken = null;
                lanSyncLocalPayload = null;
                lanSyncReceivedPayload = null;
                lanSyncExpireAt = 0L;
            }
            synchronized (lanSyncAskLock) {
                lanSyncPendingAskId = null;
                lanSyncPendingAskDevice = null;
                lanSyncPendingAskDecision = -1;
                lanSyncAskLock.notifyAll();
            }
            if (toClose != null) {
                try { toClose.close(); } catch (Exception ignored) {}
            }
        }
    }

    /** 轮询待确认的局域网一键同步连接申请。 */
    String pollRequest() {
        synchronized (lanSyncAskLock) {
            if (lanSyncPendingAskId == null || lanSyncPendingAskDecision != 0) return "";
            try {
                return new JSONObject()
                        .put("id", lanSyncPendingAskId)
                        .put("device", lanSyncPendingAskDevice != null ? lanSyncPendingAskDevice : "未知设备")
                        .toString();
            } catch (Exception e) {
                return "";
            }
        }
    }

    /** 响应对端的一键同步申请（允许或拒绝）。 */
    boolean respondRequest(String reqId, boolean allow) {
        synchronized (lanSyncAskLock) {
            if (lanSyncPendingAskId == null) return false;
            if (reqId != null && !reqId.isEmpty() && !reqId.equals(lanSyncPendingAskId)) return false;
            lanSyncPendingAskDecision = allow ? 1 : -1;
            lanSyncAskLock.notifyAll();
            return true;
        }
    }

    /** 轮询并原子取走对方推送过来的备份载荷。 */
    String pollReceivedPayload() {
        synchronized (lanSyncLock) {
            if (lanSyncReceivedPayload == null) return "";
            String data = lanSyncReceivedPayload;
            lanSyncReceivedPayload = null;
            return data;
        }
    }

    /** 停止同步服务并关闭内部线程池。 */
    void shutdown() {
        try { stop(); } catch (Exception ignored) {}
        try { lanSyncExecutor.shutdownNow(); } catch (Exception ignored) {}
    }

    /** 仅允许本应用本地壳与常见局域网私网 Origin 访问同步端点。 */
    static boolean isAllowedLanOrigin(String origin) {
        if (origin == null || origin.isEmpty()) return false;
        return origin.matches("(?i)^(https://app\\.quizshell\\.local|https?://(127\\.0\\.0\\.1|localhost|192\\.168\\.\\d+\\.\\d+|10\\.\\d+\\.\\d+\\.\\d+|172\\.(1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+)(:\\d+)?)$");
    }

    private void handleLanSyncClient(Socket client, ServerSocket ownerServer) {
        String reqOrigin = "";
        try {
            client.setSoTimeout(8000);
            BufferedInputStream in = new BufferedInputStream(client.getInputStream());
            OutputStream out = client.getOutputStream();

            ByteArrayOutputStream headerBuf = new ByteArrayOutputStream();
            int prev3 = -1, prev2 = -1, prev1 = -1, cur;
            int headerBytes = 0;
            while ((cur = in.read()) != -1) {
                headerBuf.write(cur);
                headerBytes++;
                if (headerBytes > 32768) {
                    sendLanSyncResponse(out, 431, "application/json; charset=utf-8", "{\"ok\":false}", reqOrigin);
                    return;
                }
                if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && cur == '\n') break;
                if (prev1 == '\n' && cur == '\n') break;
                prev3 = prev2;
                prev2 = prev1;
                prev1 = cur;
            }
            String headerText = new String(headerBuf.toByteArray(), StandardCharsets.ISO_8859_1);
            String[] lines = headerText.split("\\r?\\n");
            if (lines.length == 0 || lines[0].trim().isEmpty()) {
                sendLanSyncResponse(out, 400, "application/json; charset=utf-8", "{\"ok\":false}", reqOrigin);
                return;
            }
            String[] reqParts = lines[0].trim().split("\\s+");
            if (reqParts.length < 2) {
                sendLanSyncResponse(out, 400, "application/json; charset=utf-8", "{\"ok\":false}", reqOrigin);
                return;
            }
            String method = reqParts[0].toUpperCase(Locale.US);
            String path = reqParts[1];
            int qIdx = path.indexOf('?');
            if (qIdx >= 0) path = path.substring(0, qIdx);

            int contentLength = -1;
            boolean hasChunked = false;
            String reqPin = "";
            String reqEncoding = "";
            String reqAcceptGzip = "";
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon <= 0) continue;
                String k = lines[i].substring(0, colon).trim().toLowerCase(Locale.US);
                String v = lines[i].substring(colon + 1).trim();
                if ("content-length".equals(k)) {
                    try { contentLength = Integer.parseInt(v); } catch (Exception ignored) { contentLength = -2; }
                } else if ("transfer-encoding".equals(k) && v.toLowerCase(Locale.US).contains("chunked")) {
                    hasChunked = true;
                } else if ("x-quiz-pin".equals(k)) {
                    reqPin = v;
                } else if ("x-quiz-encoding".equals(k) || "content-encoding".equals(k)) {
                    reqEncoding = v.toLowerCase(Locale.US);
                } else if ("x-quiz-accept-gzip".equals(k)) {
                    reqAcceptGzip = v.trim();
                } else if ("origin".equals(k)) {
                    reqOrigin = v;
                }
            }

            if ("OPTIONS".equals(method)) {
                sendLanSyncResponse(out, 204, "text/plain", "", reqOrigin);
                return;
            }
            if ("GET".equals(method) && "/quizshell-sync/ping".equals(path)) {
                boolean isQuick;
                String tok;
                synchronized (lanSyncLock) {
                    isQuick = (lanSyncSocket == ownerServer) && lanSyncQuickMode;
                    tok = (lanSyncSocket == ownerServer && lanSyncToken != null) ? lanSyncToken : "";
                }
                String pingResp = new JSONObject()
                        .put("ok", true)
                        .put("app", "QuizShellSync")
                        .put("v", 2)
                        .put("gzip", true)
                        .put("quick", isQuick)
                        .put("device", host.buildDeviceDisplayName())
                        .put("token", tok)
                        .toString();
                sendLanSyncResponse(out, 200, "application/json; charset=utf-8", pingResp, reqOrigin);
                return;
            }
            if ("POST".equals(method) && "/quizshell-sync/ask".equals(path)) {
                if (contentLength < 0 || contentLength > 65536) {
                    sendLanSyncResponse(out, 400, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"invalid_body\"}", reqOrigin);
                    return;
                }
                byte[] askBody = new byte[contentLength];
                int askOff = 0;
                while (askOff < contentLength) {
                    int n = in.read(askBody, askOff, contentLength - askOff);
                    if (n < 0) break;
                    askOff += n;
                }
                String peerDevice = "未知设备";
                try {
                    if (askOff > 0) {
                        JSONObject reqObj = new JSONObject(new String(askBody, 0, askOff, StandardCharsets.UTF_8));
                        String d = reqObj.optString("device", "").trim();
                        if (!d.isEmpty()) peerDevice = d.length() > 64 ? d.substring(0, 64) : d;
                    }
                } catch (Exception ignored) {}

                String authPin;
                synchronized (lanSyncLock) {
                    if (lanSyncSocket != ownerServer || !lanSyncQuickMode) {
                        sendLanSyncResponse(out, 403, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"quick_not_active\"}", reqOrigin);
                        return;
                    }
                    if (System.currentTimeMillis() > lanSyncExpireAt) {
                        sendLanSyncResponse(out, 403, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"session_expired\"}", reqOrigin);
                        return;
                    }
                    authPin = lanSyncPin;
                }

                String reqId = "ask_" + System.currentTimeMillis() + "_" + (1000 + new SecureRandom().nextInt(9000));
                int decision = 0;
                synchronized (lanSyncAskLock) {
                    if (lanSyncSocket != ownerServer) {
                        sendLanSyncResponse(out, 503, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"stopped\"}", reqOrigin);
                        return;
                    }
                    if (lanSyncPendingAskId != null && lanSyncPendingAskDecision == 0) {
                        sendLanSyncResponse(out, 409, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"busy\"}", reqOrigin);
                        return;
                    }
                    lanSyncPendingAskId = reqId;
                    lanSyncPendingAskDevice = peerDevice;
                    lanSyncPendingAskDecision = 0;
                    long deadline = System.currentTimeMillis() + 30_000L;
                    while (lanSyncPendingAskDecision == 0 && reqId.equals(lanSyncPendingAskId)) {
                        long remain = deadline - System.currentTimeMillis();
                        if (remain <= 0L) break;
                        try {
                            lanSyncAskLock.wait(remain);
                        } catch (InterruptedException ie) {
                            break;
                        }
                    }
                    decision = reqId.equals(lanSyncPendingAskId) ? lanSyncPendingAskDecision : -1;
                    if (reqId.equals(lanSyncPendingAskId)) {
                        lanSyncPendingAskId = null;
                        lanSyncPendingAskDevice = null;
                        lanSyncPendingAskDecision = 0;
                    }
                }

                if (decision == 1 && authPin != null) {
                    // 确认可能迟于主机重开或会话到期，发回配对码前再次核对。
                    String error = null;
                    synchronized (lanSyncLock) {
                        if (lanSyncSocket != ownerServer || !lanSyncQuickMode) error = "stopped";
                        else if (System.currentTimeMillis() > lanSyncExpireAt) error = "session_expired";
                    }
                    if (error != null) {
                        sendLanSyncResponse(out, 403, "application/json; charset=utf-8",
                                new JSONObject().put("ok", false).put("approved", false)
                                        .put("error", error).toString(), reqOrigin);
                        return;
                    }
                    String okResp = new JSONObject()
                            .put("ok", true)
                            .put("approved", true)
                            .put("pin", authPin)
                            .put("device", host.buildDeviceDisplayName())
                            .toString();
                    sendLanSyncResponse(out, 200, "application/json; charset=utf-8", okResp, reqOrigin);
                } else {
                    String errCode = (decision == -1) ? "rejected" : "timeout";
                    String denyResp = new JSONObject()
                            .put("ok", false)
                            .put("approved", false)
                            .put("error", errCode)
                            .toString();
                    sendLanSyncResponse(out, 403, "application/json; charset=utf-8", denyResp, reqOrigin);
                }
                return;
            }
            if ("POST".equals(method) && "/quizshell-sync/exchange".equals(path)) {
                try { client.setSoTimeout(120000); } catch (Exception ignored) {}
                if (hasChunked || contentLength == -1) {
                    sendLanSyncResponse(out, 411, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"length_required\"}", reqOrigin);
                    return;
                }
                if (contentLength < 0 || contentLength > LAN_SYNC_MAX_BYTES) {
                    sendLanSyncResponse(out, 413, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"payload_too_large\"}", reqOrigin);
                    return;
                }
                String activePin;
                String localResp;
                long expireAt;
                synchronized (lanSyncLock) {
                    if (lanSyncSocket != ownerServer) {
                        sendLanSyncResponse(out, 503, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"stopped\"}", reqOrigin);
                        return;
                    }
                    long nowMs = System.currentTimeMillis();
                    activePin = lanSyncPin;
                    localResp = lanSyncLocalPayload != null ? lanSyncLocalPayload : "{}";
                    expireAt = lanSyncExpireAt;
                    if (nowMs > expireAt) {
                        sendLanSyncResponse(out, 403, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"session_expired\"}", reqOrigin);
                        return;
                    }
                    if (lanSyncPinLockedUntil > nowMs) {
                        sendLanSyncResponse(out, 429, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"too_many_attempts\"}", reqOrigin);
                        return;
                    }
                    if (activePin == null || !activePin.equals(reqPin)) {
                        lanSyncPinFailCount++;
                        if (lanSyncPinFailCount >= 5) {
                            lanSyncPinLockedUntil = nowMs + 30_000L;
                        }
                        sendLanSyncResponse(out, 403, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"pin_mismatch\"}", reqOrigin);
                        return;
                    }
                    lanSyncPinFailCount = 0;
                    lanSyncPinLockedUntil = 0L;
                }
                byte[] bodyBytes = new byte[contentLength];
                int readOff = 0;
                while (readOff < contentLength) {
                    int n = in.read(bodyBytes, readOff, contentLength - readOff);
                    if (n < 0) break;
                    readOff += n;
                }
                if (readOff != contentLength) {
                    sendLanSyncResponse(out, 400, "application/json; charset=utf-8",
                            "{\"ok\":false,\"error\":\"incomplete_body\"}", reqOrigin);
                    return;
                }
                boolean isReqGzip = reqEncoding.contains("gzip")
                        || (readOff >= 2 && (bodyBytes[0] & 0xFF) == 0x1F && (bodyBytes[1] & 0xFF) == 0x8B);
                String receivedJson;
                if (isReqGzip) {
                    try (GZIPInputStream gis = new GZIPInputStream(new ByteArrayInputStream(bodyBytes, 0, readOff));
                         ByteArrayOutputStream decOut = new ByteArrayOutputStream()) {
                        byte[] buf = new byte[16384];
                        int nRead;
                        int totalOut = 0;
                        while ((nRead = gis.read(buf)) != -1) {
                            totalOut += nRead;
                            if (totalOut > LAN_SYNC_MAX_BYTES) {
                                sendLanSyncResponse(out, 413, "application/json; charset=utf-8",
                                        "{\"ok\":false,\"error\":\"payload_too_large\"}", reqOrigin);
                                return;
                            }
                            decOut.write(buf, 0, nRead);
                        }
                        receivedJson = new String(decOut.toByteArray(), StandardCharsets.UTF_8);
                    } catch (Exception gzErr) {
                        sendLanSyncResponse(out, 400, "application/json; charset=utf-8",
                                "{\"ok\":false,\"error\":\"invalid_gzip\"}", reqOrigin);
                        return;
                    }
                } else {
                    receivedJson = new String(bodyBytes, 0, readOff, StandardCharsets.UTF_8);
                }
                // 接收过程中会话可能结束，丢弃载荷时不能向对端报告成功。
                int rejected = 0;
                synchronized (lanSyncLock) {
                    if (lanSyncSocket != ownerServer) rejected = 503;
                    else if (System.currentTimeMillis() > lanSyncExpireAt) rejected = 403;
                    else lanSyncReceivedPayload = receivedJson;
                }
                if (rejected != 0) {
                    sendLanSyncResponse(out, rejected, "application/json; charset=utf-8",
                            rejected == 503 ? "{\"ok\":false,\"error\":\"stopped\"}"
                                    : "{\"ok\":false,\"error\":\"session_expired\"}", reqOrigin);
                    return;
                }
                if ("1".equals(reqAcceptGzip) && localResp != null && !localResp.isEmpty()) {
                    try {
                        ByteArrayOutputStream gzOut = new ByteArrayOutputStream();
                        try (GZIPOutputStream gos = new GZIPOutputStream(gzOut)) {
                            gos.write(localResp.getBytes(StandardCharsets.UTF_8));
                        }
                        sendLanSyncRawResponse(out, 200, "application/octet-stream", gzOut.toByteArray(), reqOrigin, "gzip");
                        return;
                    } catch (Exception ignored) {}
                }
                sendLanSyncResponse(out, 200, "application/json; charset=utf-8", localResp, reqOrigin);
                return;
            }
            sendLanSyncResponse(out, 404, "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"not_found\"}", reqOrigin);
        } catch (Throwable ignored) {
        } finally {
            try { client.close(); } catch (Exception ignored) {}
        }
    }

    private void sendLanSyncResponse(OutputStream out, int status, String contentType, String bodyText, String reqOrigin) throws Exception {
        byte[] body = bodyText != null ? bodyText.getBytes(StandardCharsets.UTF_8) : new byte[0];
        sendLanSyncRawResponse(out, status, contentType, body, reqOrigin, null);
    }

    private void sendLanSyncRawResponse(OutputStream out, int status, String contentType, byte[] body, String reqOrigin, String quizEncoding) throws Exception {
        byte[] payload = body != null ? body : new byte[0];
        String reason = status == 200 ? "OK" : (status == 204 ? "No Content" : (status == 403 ? "Forbidden" : "Error"));
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        sb.append("Content-Type: ").append(contentType).append("\r\n");
        sb.append("Content-Length: ").append(payload.length).append("\r\n");
        if (quizEncoding != null && !quizEncoding.isEmpty()) {
            sb.append("X-Quiz-Encoding: ").append(quizEncoding).append("\r\n");
        }
        if (isAllowedLanOrigin(reqOrigin)) {
            sb.append("Access-Control-Allow-Origin: ").append(reqOrigin).append("\r\n");
            sb.append("Vary: Origin\r\n");
        }
        sb.append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        sb.append("Access-Control-Allow-Headers: Content-Type, X-Quiz-Pin, Content-Encoding, X-Quiz-Encoding, X-Quiz-Accept-Gzip\r\n");
        sb.append("Access-Control-Expose-Headers: X-Quiz-Encoding\r\n");
        sb.append("Access-Control-Allow-Private-Network: true\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        if (payload.length > 0) out.write(payload);
        out.flush();
    }
}
