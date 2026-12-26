// Inserted into the isolated JVM fixture. Android system calls use in-memory providers.
class Activity {
    protected void onNewIntent(MainActivity.Intent intent) {}
}
class MainActivity extends Activity {
    record Uri(String name, InputStream stream) {
        String getScheme(){return "content";}
        String getLastPathSegment(){return name;}
        String getPath(){return "/"+name;}
    }
    record Intent(String getAction, Uri getData) {
        static final String ACTION_MAIN="MAIN", ACTION_VIEW="VIEW";
        Intent(String action){this(action,null);}
    }
    record Cursor(String name) {
        int getColumnIndex(String key){return 0;}
        boolean moveToFirst(){return true;}
        String getString(int i){return name;}
        void close(){}
    }
    static class OpenableColumns { static final String DISPLAY_NAME="name"; }
    static class Toast {
        static final int LENGTH_LONG=1;
        static Toast makeText(Object ctx,String s,int length){return new Toast();}
        void show(){}
    }
    static class Log {
        static void i(String tag,String message){}
        static void e(String tag,String message,Exception err){}
    }
    static class Base64 {
        static final int NO_WRAP=2;
        static String encodeToString(byte[] b,int flags){return java.util.Base64.getEncoder().encodeToString(b);}
    }
    final String dataDir="private";
    final ExecutorService importExecutor=Executors.newSingleThreadExecutor();
    final MainActivity assetUpdateEngine=this;
    int notices;
    final MainActivity host=this;
    final ExecutorService updateExecutor=Executors.newSingleThreadExecutor();
    final Object pendingUpdateLock=new Object();
    volatile File pendingUpdateFile;
    boolean isDestroyed(){return importExecutor.isShutdown();}
    String buildDeviceDisplayName(){return "synthetic-phone";}
    MainActivity getApplicationInfo(){return this;}
    MainActivity getContentResolver(){return this;}
    File getCacheDir(){return new File(".");}
    InputStream openInputStream(Uri u){return u.stream();}
    Cursor query(Uri u,Object... args){return new Cursor(u.name());}
    void runOnUiThread(Runnable r){r.run();}
    void setIntent(Intent i){}
    __UPDATES__
    void evaluateJs(String js){if(js.contains("__shellNotifyViewFile")) notices++;}
    __ENTRY__
    __METHODS__
    __HANDLER__
    void open(String name,InputStream stream) throws Exception {
        Intent intent=new Intent(Intent.ACTION_VIEW,new Uri(name,stream));
        if(notices==0)handleViewIntent(intent);
        else onNewIntent(intent);
        importExecutor.submit(()->{}).get(4,TimeUnit.SECONDS);
    }
    long install(String name,String text) throws Exception {
        open(name,new ByteArrayInputStream(text.getBytes("UTF-8")));
        return new JSONObject(getPendingImportInfoJson()).getLong("token");
    }
    String read(long token) throws Exception {
        return new String(java.util.Base64.getDecoder().decode(readPendingImportChunk(0,262143,token)),"UTF-8");
    }
    void verifyView() throws Exception {
        List<String> errors=new ArrayList<>();
        try {
            for(String mode:List.of("empty","broken","null")){
                long token=install("valid.bank","synthetic");
                int before=notices;
                InputStream in=switch(mode){
                    case "empty" -> new ByteArrayInputStream(new byte[0]);
                    case "broken" -> new InputStream(){
                        int count;
                        public int read() throws IOException {
                            if(count++==0)return 65;
                            throw new IOException("synthetic interrupted stream");
                        }
                    };
                    default -> null;
                };
                open(mode+".bank",in);
                if(!read(token).equals("synthetic")||notices!=before)errors.add(mode+" lost pending");
                consumePendingImportEntry(token);
            }
            String text="题".repeat(90000);
            long token=install("large.bank",text);
            String chunks=readPendingImportChunk(0,262143,token)+readPendingImportChunk(262143,262143,token);
            assert new String(java.util.Base64.getDecoder().decode(chunks),"UTF-8").equals(text);
            assert new JSONObject(getPendingImportInfoJson()).getString("name").equals("large.bank");
            open("demo.QSUP",new ByteArrayInputStream(new byte[]{1,2,3}));
            assert pendingUpdateFile!=null && pendingUpdateFile.length()==3 && read(token).length()==87381;
            open("empty.qsup",new ByteArrayInputStream(new byte[0]));
            assert pendingUpdateFile.length()==3;
            shutdown();
            File lateUpdate=File.createTempFile("pending_update_",".qsup",getCacheDir());
            Files.write(lateUpdate.toPath(),new byte[]{1});
            setPendingUpdateFile(lateUpdate);
            if(lateUpdate.exists()||!consumePendingUpdateFile().isEmpty())errors.add("update published after shutdown");
            consumePendingImportEntry(token);
            int before=notices;
            CountDownLatch started=new CountDownLatch(1),release=new CountDownLatch(1);
            InputStream late=new ByteArrayInputStream(new byte[]{1,2,3}){
                public synchronized int read(byte[] b,int off,int len){
                    started.countDown();
                    try {release.await(4,TimeUnit.SECONDS);}catch(InterruptedException ignored){}
                    return super.read(b,off,len);
                }
            };
            onNewIntent(new Intent(Intent.ACTION_VIEW,new Uri("late.bank",late)));
            assert started.await(3,TimeUnit.SECONDS);
            importExecutor.shutdownNow();
            release.countDown();
            assert importExecutor.awaitTermination(4,TimeUnit.SECONDS);
            if(!getPendingImportInfoJson().isEmpty()||notices!=before)errors.add("late publication after destroy");
            File[] leaks=getCacheDir().listFiles((dir,name)->name.startsWith("pending_import_"));
            if(leaks.length>0)errors.add("orphan temp files "+leaks.length);
            assert errors.isEmpty():errors;
        }finally{importExecutor.shutdownNow();}
    }
}
