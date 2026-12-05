import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.time.Duration

plugins {
    alias(libs.plugins.androidLibrary)
    alias(libs.plugins.kotlinAndroid)
    alias(libs.plugins.kotlinxSerialization)
}

android {
    namespace = "dev.turbollm.sdk"
    compileSdk = 36
    // The same NDK as :composeApp, so both modules strip and package the core's native libraries alike.
    ndkVersion = "27.0.12077973"

    defaultConfig {
        minSdk = 24
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        consumerProguardFiles("consumer-rules.pro")
        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    api(libs.kotlinx.coroutines.android)
    api(libs.kotlinx.serialization.json)
    implementation(project(":turbollm-core"))
    implementation(libs.litertlm)
    implementation(libs.ktor.server.core)
    implementation(libs.ktor.server.cio)

    testImplementation(libs.junit)
    testImplementation("net.java.dev.jna:jna:5.19.1")
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.ktor.server.test.host)

    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.ext.junit)
}

// P-7: the JVM tests call the Rust core through JNA, which loads the host library cargoHostBuild produces.
val hostCoreLibDir = providers.gradleProperty("turbollm.dir")
    .map { rootProject.file(it) }
    .getOrElse(rootProject.file("../turbollm"))
    .normalize()
    .resolve("core/target/release")

tasks.withType<Test>().configureEach {
    timeout.set(Duration.ofMinutes(10))
    dependsOn(":turbollm-core:cargoHostBuild")
    systemProperty("jna.library.path", hostCoreLibDir.path)
}
