#include <jni.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>
#include "_cgo_export.h"

static JavaVM *vm;
static jobject vpn_service;
static jmethodID protect_method;
static pthread_mutex_t service_lock = PTHREAD_MUTEX_INITIALIZER;

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *value, void *reserved) {
    vm = value;
    return JNI_VERSION_1_6;
}

JNIEXPORT void JNICALL Java_com_lucky_accelerator_core_NativeBridge_bind(
    JNIEnv *env, jobject self, jobject service) {
    pthread_mutex_lock(&service_lock);
    if (vpn_service) (*env)->DeleteGlobalRef(env, vpn_service);
    vpn_service = service ? (*env)->NewGlobalRef(env, service) : NULL;
    if (service) {
        jclass cls = (*env)->GetObjectClass(env, service);
        protect_method = (*env)->GetMethodID(env, cls, "protectFromNative", "(I)Z");
        (*env)->DeleteLocalRef(env, cls);
    }
    pthread_mutex_unlock(&service_lock);
}

int lucky_protect(int fd) {
    if (!vm) return 0;
    JNIEnv *env = NULL;
    int attached = 0;
    if ((*vm)->GetEnv(vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) {
        if ((*vm)->AttachCurrentThread(vm, &env, NULL) != JNI_OK) return 0;
        attached = 1;
    }
    pthread_mutex_lock(&service_lock);
    jobject service = vpn_service ? (*env)->NewLocalRef(env, vpn_service) : NULL;
    jmethodID method = protect_method;
    pthread_mutex_unlock(&service_lock);
    jboolean ok = service && method ? (*env)->CallBooleanMethod(env, service, method, fd) : JNI_FALSE;
    if ((*env)->ExceptionCheck(env)) { (*env)->ExceptionClear(env); ok = JNI_FALSE; }
    if (service) (*env)->DeleteLocalRef(env, service);
    if (attached) (*vm)->DetachCurrentThread(vm);
    return ok == JNI_TRUE;
}

JNIEXPORT jbyteArray JNICALL Java_com_lucky_accelerator_core_NativeBridge_dispatch(
    JNIEnv *env, jobject self, jint op, jbyteArray payload) {
    jsize size = (*env)->GetArrayLength(env, payload);
    jbyte *bytes = (*env)->GetByteArrayElements(env, payload, NULL);
    char *result = LuckyCall(op, (char *)bytes, size);
    (*env)->ReleaseByteArrayElements(env, payload, bytes, JNI_ABORT);
    jsize length = (jsize)strlen(result);
    jbyteArray output = (*env)->NewByteArray(env, length);
    if (output) (*env)->SetByteArrayRegion(env, output, 0, length, (const jbyte *)result);
    free(result);
    return output;
}
