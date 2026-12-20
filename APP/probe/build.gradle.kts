plugins { id("com.android.application") }
android {
    namespace = "com.lucky.probe"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.lucky.probe"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0-test"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
