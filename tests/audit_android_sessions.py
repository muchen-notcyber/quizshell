"""Run Android import-slot methods and LAN server on a JDK without an APK or device."""
import json
import os
import sys
import time
from unittest.mock import patch
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'android/app/src/main/java/com/quizshell/app'
JDK = Path(os.environ.get('AUDIT_JDK', r'D:\AndroidEnv\jdk-17.0.2'))
CACHE = Path(os.environ.get('GRADLE_USER_HOME', r'D:\android\gradle-home'))
JAR = os.environ.get('AUDIT_JSON_JAR') or next(
    (CACHE / 'caches/modules-2/files-2.1/org.json/json').glob('*/*/json-[0-9]*.jar'))


def extract(start, stop, source='MainActivity.java'):
    java = (SRC / source).read_text('utf8')
    i = java.index(start)
    return java[i:java.index(stop, i)]


# Substitute Android framework services only. Exercise the actual view handler and file I/O.
MAIN = r'''
package com.quizshell.app;
import java.io.*;
import java.nio.file.*;
import java.net.*;
import java.net.http.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONObject;

__ACTIVITY__
public class NativeAudit {
    static CountDownLatch entered=new CountDownLatch(1), release=new CountDownLatch(1);
    static void delayBody() throws Exception {
        entered.countDown();
        if(!release.await(6,TimeUnit.SECONDS)) throw new AssertionError("timeout");
    }
    static HttpRequest exchange(JSONObject info,String body){
        return HttpRequest.newBuilder(URI.create(info.getString("url")+"/quizshell-sync/exchange"))
            .header("X-Quiz-Pin",info.getString("pin"))
            .POST(HttpRequest.BodyPublishers.ofString(body)).build();
    }
    public static void main(String[] args) throws Exception {
        MainActivity a=new MainActivity();
        for(boolean success:new boolean[]{true,false}){
            long one=a.install("one.json",success?"{\"questions\":[1]}":"invalid");
            String raw=a.readPendingImportChunk(0,262143,one);
            assert new String(Base64.getDecoder().decode(raw)).equals(success?"{\"questions\":[1]}":"invalid");
            assert a.install("two.json","{\"questions\":[2]}")==one;
            assert a.install("two.json","third")==one;
            assert new JSONObject(a.getPendingImportInfoJson()).getBoolean("hasNext");
            assert a.consumePendingImportEntry(one).equals("ok");
            long two=new JSONObject(a.getPendingImportInfoJson()).getLong("token");
            assert a.consumePendingImportEntry(one).equals("stale");
            assert a.readPendingImportChunk(0,3,one).isEmpty();
            for(int i=0;i<2;i++)assert new JSONObject(a.getPendingImportInfoJson()).getLong("token")==two;
            assert new String(Base64.getDecoder().decode(a.readPendingImportChunk(0,262143,two))).equals("{\"questions\":[2]}");
            assert a.consumePendingImportEntry(two).equals("ok");
            long three=new JSONObject(a.getPendingImportInfoJson()).getLong("token");
            assert a.read(three).equals("third");
            assert a.consumePendingImportEntry(three).equals("ok");
            assert a.getPendingImportInfoJson().isEmpty();
        }
        System.out.println("PASS Android file slot: reading, FIFO, repeated notification, consumption and reopening");
        a.verifyView();
        System.out.println("PASS ACTION_VIEW stream failure, empty, repeated names, chunks, update and shutdown");
        LanSyncServer server=new LanSyncServer(new MainActivity());
        try {
            HttpClient client=HttpClient.newHttpClient();
            JSONObject old=new JSONObject(server.start("{\"old\":1}",false));
            var stale=client.sendAsync(exchange(old,"{\"stale\":1}"),HttpResponse.BodyHandlers.ofString());
            assert entered.await(5,TimeUnit.SECONDS);
            server.stop();
            JSONObject current=new JSONObject(server.start("{\"new\":1}",false));
            release.countDown();
            var late=stale.get(6,TimeUnit.SECONDS);
            assert server.pollReceivedPayload().isEmpty();
            assert late.statusCode()==503 : "late exchange acknowledged: "+late.statusCode();
            var result=client.send(exchange(current,"{\"peer\":1}"),HttpResponse.BodyHandlers.ofString());
            assert result.statusCode()==200 && result.body().equals("{\"new\":1}");
            assert server.pollReceivedPayload().equals("{\"peer\":1}");
            NativeAudit.entered=new CountDownLatch(1);
            NativeAudit.release=new CountDownLatch(1);
            var expired=client.sendAsync(exchange(current,"{}"),HttpResponse.BodyHandlers.ofString());
            assert entered.await(5,TimeUnit.SECONDS);
            var expiry=LanSyncServer.class.getDeclaredField("lanSyncExpireAt");
            expiry.setAccessible(true);
            expiry.setLong(server,System.currentTimeMillis()-1);
            release.countDown();
            assert expired.get(6,TimeUnit.SECONDS).statusCode()==403;
            assert server.pollReceivedPayload().isEmpty();
            for(boolean expire:new boolean[]{true,false}){
                JSONObject quick=new JSONObject(server.start("{}",true));
                var ask=HttpRequest.newBuilder(URI.create(quick.getString("url")+"/quizshell-sync/ask"))
                    .POST(HttpRequest.BodyPublishers.ofString("{}")).build();
                var pending=client.sendAsync(ask,HttpResponse.BodyHandlers.ofString());
                for(int i=0;i<100&&server.pollRequest().isEmpty();i++) Thread.sleep(20);
                String request=new JSONObject(server.pollRequest()).getString("id");
                if(expire) expiry.setLong(server,System.currentTimeMillis()-1);
                server.respondRequest(request,true);
                var reply=pending.get(5,TimeUnit.SECONDS);
                assert reply.statusCode()==(expire?403:200) : "approval status "+reply.statusCode();
                assert new JSONObject(reply.body()).has("pin")!=expire;
            }
            System.out.println("PASS Android Java loopback: reject stale exchange and accept fresh peer");
        } finally {release.countDown();server.shutdown();}
    }
}
'''


def cross_peer(folder):
    sys.path.insert(0, str(ROOT))
    from desktop import lan_sync as lan, native_api

    work = Path(folder)
    def payload(name):
        text = json.dumps({"version": 2, "banks": {"fixture": {"name": name,
            "notes": {"q": {"text": name + "舷⚓" * 4096}}}}}, ensure_ascii=False)
        (work / (name+'.json')).write_text(text, encoding='utf8')
        return text

    desktop, mobile = payload('desktop'), payload('mobile')
    server = lan.ThreadingHTTPServer
    mgr = lan._LanSyncManager()
    with patch.object(lan, 'ThreadingHTTPServer', lambda _, h: server(('127.0.0.1', 0), h)), \
            patch.object(lan, 'get_lan_ips', lambda: ['127.0.0.1']), \
            patch.object(lan, '_get_desktop_device_name', lambda: 'synthetic-pc'):
        try:
            info = mgr.start(desktop)
            (work/'host.json').write_text(json.dumps(info), encoding='utf8')
            proc = subprocess.Popen([JDK/'bin/java','-ea','-cp','.'+os.pathsep+str(JAR),
                                     'com.quizshell.app.NativePeer'], cwd=folder)
            try:
                for _ in range(250):
                    if (work/'ready').exists() or proc.poll() is not None:
                        break
                    time.sleep(.04)
                remote = json.loads((work/'ready').read_text('utf8'))
                base = 'http://127.0.0.1:' + str(int(remote['port'])) + '/quizshell-sync/'
                # Restrict the test transport to this exact random loopback endpoint.
                def allowed(url):
                    return url in (base+'ask', base+'exchange'), 'fixture only', None
                with patch.object(native_api, '_is_allowed_lan_proxy_url', allowed):
                    post = native_api.DesktopNativeApi().lan_http_request
                    reply = post('POST', base+'ask', {}, '{"device":"synthetic-pc"}')
                    assert reply['status'] == 200, reply.get('error')
                    pin = json.loads(reply['text'])['pin']
                    assert pin == remote['pin']
                    result = post('POST', base+'exchange', {'X-Quiz-Pin':pin,
                        'X-Quiz-Encoding':'gzip', 'X-Quiz-Accept-Gzip':'1'}, desktop)
                    assert result['status'] == 200 and result['text'] == mobile
                assert proc.wait(timeout=15) == 0
                assert mgr.poll() == mobile and not mgr.poll()
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=5)
        finally:
            mgr.stop()
    print('PASS desktop and Java processes, quick approval, bidirectional gzip and exact UTF-8 payloads')


def compile_android():
    sdk = Path(os.environ.get('AUDIT_SDK', r'D:\AndroidEnv\sdk'))
    libs = ROOT / 'android/libs/sherpa-onnx'
    cp = os.pathsep.join(map(str, [sdk / 'platforms/android-34/android.jar',
                                   libs / 'classes.jar', libs / 'kotlin-stdlib.jar']))
    with tempfile.TemporaryDirectory(prefix='quiz-api34-') as folder:
        sources = sorted(SRC.glob('*.java'))
        subprocess.run([JDK/'bin/javac', '-encoding', 'UTF-8', '-cp', cp, '-d', folder, *sources],
                       cwd=folder, check=True, timeout=60)
        print(f'PASS {len(sources)} unmodified Java source files against Android API 34')


def main():
    if '--compile' in sys.argv:
        compile_android()
    fixture = (ROOT/'tests/fixtures/AndroidViewAudit.java').read_text('utf8')
    harness = MAIN.replace('__ACTIVITY__', fixture).replace('__ENTRY__', extract('private static final class PendingImportEntry', 'private PendingImportEntry pendingImport = null;') +
                           'private PendingImportEntry pendingImport = null;')
    harness = harness.replace('__METHODS__', extract('String getPendingImportInfoJson()', 'String captureWebViewScreen()'))
    handler = extract('protected void onNewIntent(Intent intent)', 'private void clearPendingCameraPhoto()')
    handler += extract('private void handleViewIntent(Intent intent)', '    @Override\n    protected void onActivityResult')
    # Force back-to-back file opens into the same millisecond.
    handler = handler.replace('System.currentTimeMillis()', '123456789L').replace('android.util.Log.', 'Log.')
    harness = harness.replace('__HANDLER__', handler)
    engine = 'AssetAndUpdateEngine.java'
    updates = extract('void setPendingUpdateFile(', 'boolean isInsideAppCacheDir(', engine)
    updates += extract('void cleanupStalePendingUpdateFiles(', 'private void emitAndroidUpdateProgress(', engine)
    updates += extract('void shutdown()', 'private static String readSmallFileUtf8(', engine)
    harness = harness.replace('__UPDATES__', updates)
    # Use only loopback, an OS-assigned port, and a deterministic pause at the body read.
    srv = (SRC / 'LanSyncServer.java').read_text('utf8')
    start = srv.index('    List<String> collectLanIps()')
    end = srv.index('    }', srv.index('return priorityIps;', start)) + 5
    srv = srv[:start] + '    List<String> collectLanIps(){return List.of("127.0.0.1");}' + srv[end:]
    for old in ('new ServerSocket(p)', 'new ServerSocket(0)'):
        srv = srv.replace(old, 'new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"))')
    assert 'new ServerSocket(p)' not in srv and 'new ServerSocket(0)' not in srv
    read = 'byte[] bodyBytes = new byte[contentLength];'
    srv = srv.replace(read, 'NativeAudit.delayBody();\n                ' + read)
    with tempfile.TemporaryDirectory(prefix='quiz-jvm-') as folder:
        for name, text in [('NativeAudit', harness), ('LanSyncServer', srv)]:
            Path(folder, name + '.java').write_text(text, encoding='utf8')
        subprocess.run([JDK/'bin/javac', '-encoding','UTF-8','-cp',JAR,'-d','.',
                        'NativeAudit.java','LanSyncServer.java',ROOT/'tests/fixtures/NativePeer.java'], cwd=folder, check=True, timeout=30)
        subprocess.run([JDK/'bin/java','-ea','-cp','.'+os.pathsep+str(JAR),
                        'com.quizshell.app.NativeAudit'], cwd=folder, check=True, timeout=25)
        if '--cross' in sys.argv:
            with patch.dict(os.environ, dict.fromkeys(['USERPROFILE','HOME','APPDATA','LOCALAPPDATA'],folder)):
                cross_peer(folder)


if __name__ == '__main__':
    main()
