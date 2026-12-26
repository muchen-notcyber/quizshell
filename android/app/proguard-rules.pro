# QuizShell R8 / ProGuard 混淆与保留规则
-allowaccessmodification
-repackageclasses 'o'
-dontskipnonpubliclibraryclasses
-dontwarn kotlin.**
-dontwarn kotlinx.**
-dontwarn com.k2fsa.sherpa.onnx.**
-dontwarn androidx.**
-dontwarn org.json.**

# 保留四大组件与 FileProvider 入口
-keep public class com.quizshell.app.MainActivity { *; }
-keep public class com.quizshell.app.ShellFileProvider { *; }

# 保留反射注入类 AssetKeyGen（防重打包签名指纹、AES 密钥及 Ed25519 公钥）
-keep class com.quizshell.app.AssetKeyGen { *; }

# 保留 WebView @JavascriptInterface 桥接方法（含独立桥接类及 MainActivity 内部匿名桥接类）
-keepattributes JavascriptInterface,RuntimeVisibleAnnotations,Signature,InnerClasses,EnclosingMethod
-keep class com.quizshell.app.AndroidJsBridge { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class com.quizshell.app.MainActivity$* {
    @android.webkit.JavascriptInterface <methods>;
}

# 保留 Sherpa-ONNX JNI 绑定（原生 .so 直接通过类名与方法签名回调）
-keep class com.k2fsa.sherpa.onnx.** { *; }
-keep class com.quizshell.app.SherpaTtsManager { *; }
-keep class com.quizshell.app.SherpaTtsManager$* { *; }

# 保留行号便于排查线上异常（剥离源文件明文名）
-renamesourcefileattribute SourceFile
-keepattributes SourceFile,LineNumberTable
