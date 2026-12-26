package com.quizshell.app;

import java.io.*;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.util.zip.*;
import org.json.JSONObject;

// Temporary JVM peer. Use the actual LAN host, with JDK HTTP standing in for WebView fetch.
class NativePeer {
    public static void main(String[] args) throws Exception {
        NativeAudit.release.countDown();
        LanSyncServer phone=new LanSyncServer(new MainActivity());
        String mobile=Files.readString(Path.of("mobile.json"));
        String windows=Files.readString(Path.of("desktop.json"));
        try {
            JSONObject peer=new JSONObject(Files.readString(Path.of("host.json")));
            JSONObject host=new JSONObject(phone.start(mobile,true));
            Files.writeString(Path.of("starting"),host.toString());
            Files.move(Path.of("starting"),Path.of("ready"));
            for(int i=0;i<400&&phone.pollRequest().isEmpty();i++)Thread.sleep(20);
            JSONObject ask=new JSONObject(phone.pollRequest());
            assert phone.respondRequest(ask.getString("id"),true);
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            try(GZIPOutputStream gzip=new GZIPOutputStream(bytes)){
                gzip.write(mobile.getBytes("UTF-8"));
            }
            HttpRequest request=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+peer.getInt("port")+"/quizshell-sync/exchange"))
                .header("X-Quiz-Pin",peer.getString("pin"))
                .header("X-Quiz-Encoding","gzip")
                .header("X-Quiz-Accept-Gzip","1")
                .timeout(java.time.Duration.ofSeconds(8))
                .POST(HttpRequest.BodyPublishers.ofByteArray(bytes.toByteArray())).build();
            var response=HttpClient.newHttpClient().send(request,HttpResponse.BodyHandlers.ofByteArray());
            assert response.statusCode()==200;
            assert response.headers().firstValue("X-Quiz-Encoding").orElse("").equals("gzip");
            try(GZIPInputStream decoded=new GZIPInputStream(new ByteArrayInputStream(response.body()))){
                assert new String(decoded.readAllBytes(),"UTF-8").equals(windows);
            }
            String received="";
            for(int i=0;i<400&&received.isEmpty();i++){
                received=phone.pollReceivedPayload();
                if(received.isEmpty())Thread.sleep(20);
            }
            assert received.equals(windows);
            assert phone.pollReceivedPayload().isEmpty();
        } finally {phone.shutdown();}
    }
}
