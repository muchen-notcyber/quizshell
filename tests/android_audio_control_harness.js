'use strict';
// Execute the production stop/background methods against a blocked audio driver.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'build_temp/android-resume-fix/native-harness');
fs.mkdirSync(out, { recursive: true });
const source = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/quizshell/app/SherpaTtsManager.java'), 'utf8');
const methods = source.slice(source.indexOf('    public void stop()'), source.indexOf('    /** 系统内存吃紧'));
const code = `
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
public class AudioControlHarness {
  static class QueueExecutor extends AbstractExecutorService {
    Queue<Runnable> tasks = new ArrayDeque<>();
    public void execute(Runnable task) { tasks.add(task); }
    void drain() { while (!tasks.isEmpty()) tasks.remove().run(); }
    public void shutdown() {} public List<Runnable> shutdownNow() { return List.of(); }
    public boolean isShutdown() { return false; } public boolean isTerminated() { return false; }
    public boolean awaitTermination(long timeout, TimeUnit unit) { return true; }
  }
  static class AudioTrack { int stops; void pause() {} void flush() {} void stop() { stops++; } }
  static class Handler { void removeCallbacks(Runnable task) {} }
  final Object audioLock = new Object();
  final AtomicLong speakSeq = new AtomicLong();
  final AtomicInteger pendingSpeakCount = new AtomicInteger();
  final QueueExecutor audioControlExec = new QueueExecutor(), exec = new QueueExecutor();
  final Handler idleHandler = new Handler();
  final Runnable releaseIdleTrackTask = () -> {};
  volatile AudioTrack track = new AudioTrack();
  volatile boolean released, speakingNow;
  int releases;
  void scheduleIdleTrackRelease() {}
  boolean submitExec(Runnable task) { exec.execute(task); return true; }
  void releaseTrack(AudioTrack audio) { if (audio != null) releases++; }
  ${methods}
  static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
  public static void main(String[] args) throws Exception {
    AudioControlHarness h = new AudioControlHarness();
    CountDownLatch locked = new CountDownLatch(1), unlock = new CountDownLatch(1);
    Thread driver = new Thread(() -> { synchronized (h.audioLock) {
      locked.countDown(); try { unlock.await(); } catch (InterruptedException e) { throw new RuntimeException(e); }
    }});
    driver.start(); locked.await();
    ExecutorService ui = Executors.newSingleThreadExecutor();
    try {
      ui.submit(h::stop).get(300, TimeUnit.MILLISECONDS);
      ui.submit(h::onBackground).get(300, TimeUnit.MILLISECONDS);
      check(h.speakSeq.get() == 2, "Tokens must be invalidated immediately");
    } finally { unlock.countDown(); driver.join(); ui.shutdownNow(); }
    AudioTrack original = h.track;
    h.audioControlExec.drain(); h.exec.drain();
    check(original.stops == 1 && h.releases == 1, "Latest stop and background release must complete");
    h.track = new AudioTrack(); h.stop(); h.onBackground();
    h.speakSeq.incrementAndGet(); // A new utterance begins before old cleanup executes.
    h.audioControlExec.drain(); h.exec.drain();
    check(h.track != null && h.track.stops == 0 && h.releases == 1, "Stale cleanup stopped a new utterance");
    h.onBackground(); h.pendingSpeakCount.incrementAndGet();
    h.exec.drain(); check(h.track != null, "Background release discarded queued speech");
    System.out.println("PASS: nonblocking stop/background, immediate cancellation, stale cleanup, pending speech");
  }
}`;
fs.writeFileSync(path.join(out, 'AudioControlHarness.java'), code);
const jdk = process.env.JAVA_HOME || 'D:\\AndroidEnv\\jdk-17.0.2';
for (const [tool, args] of [['javac', ['-encoding', 'UTF-8', '-d', out, path.join(out, 'AudioControlHarness.java')]], ['java', ['-cp', out, 'AudioControlHarness']]]) {
  const result = spawnSync(path.join(jdk, 'bin', tool + (process.platform === 'win32' ? '.exe' : '')), args, { encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (result.error || result.status !== 0) throw result.error || Error(result.stderr || result.stdout);
  if (result.stdout) console.log(result.stdout.trim());
}
