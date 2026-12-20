# JNI names and the callback resolved with GetMethodID are part of the native ABI.
-keep class com.lucky.accelerator.core.NativeBridge { *; }
-keepclassmembers class com.lucky.accelerator.vpn.LuckyVpnService {
    public boolean protectFromNative(int);
}
