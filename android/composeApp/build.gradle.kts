import java.util.Properties
import org.jetbrains.kotlin.gradle.ExperimentalKotlinGradlePluginApi
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlinMultiplatform)
    alias(libs.plugins.androidApplication)
    alias(libs.plugins.composeMultiplatform)
    alias(libs.plugins.composeCompiler)
    alias(libs.plugins.kotlinxSerialization)
    alias(libs.plugins.gradlePlayPublisher)
}

kotlin {
    androidTarget {
        @OptIn(ExperimentalKotlinGradlePluginApi::class)
        compilerOptions {
            jvmTarget.set(JvmTarget.JVM_17)
        }
    }

    // Declared so the module SHAPE is ready for iOS — none of these targets are actually
    // built/shipped yet (no iosApp Xcode project exists). See NodeRuntimeLauncher.ios.kt.
    listOf(
        iosX64(),
        iosArm64(),
        iosSimulatorArm64(),
    ).forEach { iosTarget ->
        iosTarget.binaries.framework {
            baseName = "ComposeApp"
            isStatic = true
        }
    }

    sourceSets {
        androidMain.dependencies {
            implementation(project(":turbollm-sdk"))
            implementation(libs.androidx.activity.compose)
            implementation(libs.androidx.appcompat)
            // WebViewCompat.addWebMessageListener: the origin-scoped channel the text-to-speech bridge uses (TtsBridge.kt).
            implementation(libs.androidx.webkit)
            implementation(libs.android.material)
            implementation(libs.ktor.client.android)
            implementation(libs.lottie.compose)
        }
        commonMain.dependencies {
            implementation(compose.runtime)
            implementation(compose.foundation)
            implementation(compose.material3)
            implementation(compose.ui)
            implementation(libs.ktor.client.core)
            implementation(libs.ktor.client.content.negotiation)
            implementation(libs.ktor.serialization.kotlinx.json)
            implementation(libs.kotlinx.coroutines.core)
        }
        // DaemonFatalTest (pure JVM: JSON in, files under a TemporaryFolder).
        androidUnitTest.dependencies {
            implementation(libs.junit)
        }
        iosMain.dependencies {
            implementation(libs.ktor.client.darwin)
        }
    }
}

// ── Build inputs that live outside this repo or outside git ───────────────────────────────

// The turbollm checkout, resolved to an ABSOLUTE path against the app checkout root. A relative
// value would mean two different directories depending on who resolved it — Exec's workingDir is
// the root project, while Gradle's file() is relative to this module — which is exactly the
// mismatch that had an earlier version looking for turbollm inside the Android repo. The default
// assumes the sibling layout this project is developed in: <parent>/TurboLLM Android and
// <parent>/turbollm. Override with -Pturbollm.dir=<path> or a line in gradle.properties.
val turbollmDir: File = rootProject.projectDir
    .resolve(providers.gradleProperty("turbollm.dir").orNull ?: "../turbollm")
    .normalize()

// local.properties is gitignored, which is why the signing credentials live there rather than in
// this file. Read defensively: a fresh clone has only sdk.dir, and debug builds must still work.
// An environment variable of the same name wins, which is how CI (.github/workflows/) supplies
// the signing and Play credentials without ever writing them to a file in the checkout.
val localProperties = Properties().apply {
    rootProject.projectDir.resolve("local.properties").takeIf { it.exists() }
        ?.inputStream()?.use { load(it) }
}
fun localProp(name: String): String? =
    System.getenv(name)?.takeIf { it.isNotBlank() } ?: localProperties.getProperty(name)

// Whether the Vulkan engine is packaged. Off by default — see the packaging block below for
// what it costs, and the requireVulkanEngineBinary guard at the end of this file, which stops
// the flag from quietly producing a CPU-only bundle when the binary was never built.
val shipVulkanEngine: Boolean =
    providers.gradleProperty("turbollmVulkanEngine").orNull?.toBoolean() ?: false

// Whether the spawned CPU engine, llama-server and its sidecar libraries in src/androidMain/jniLibs, is packaged.
// On by default in M1 (Option B): the in-process SDK engine is the default, and this stays as a fallback the user
// can pick. -PturbollmSpawnedEngines=false builds the SDK engine alone; the daemon then registers no CPU engine
// (engines/seed.ts only registers what exists). Removing it for good is M2.
val shipSpawnedEngines: Boolean =
    providers.gradleProperty("turbollmSpawnedEngines").orNull?.toBoolean() ?: true

// Whether the spawned LiteRT-LM server is packaged. Off by default since M1: the SDK's AAR runs LiteRT-LM in
// process. -PturbollmLitertLmEngine=true packages the server again beside it, as a rollback for one release;
// it costs ~14 MB compressed per ABI.
val shipLitertLmEngine: Boolean =
    providers.gradleProperty("turbollmLitertLmEngine").orNull?.toBoolean() ?: false

// The engine tether ties a spawned engine to the app process, so it ships while any spawned engine does.
val shipEngineTether: Boolean = shipSpawnedEngines || shipLitertLmEngine || shipVulkanEngine

// Whether the speech-to-text server (whisper.cpp's whisper-server) is packaged. On by default: the
// microphone in the web UI turns speech into text through it, and the app cannot get one any other
// way (it may only execute files installed with its APK). Costs about 1 MB compressed per ABI.
// -PturbollmWhisperServer=false builds without it, for a machine with no git or network on its
// first build; Settings → Voice then says speech-to-text is not part of this build, and voice
// messages still reach models that hear audio themselves.
val shipWhisperServer: Boolean =
    providers.gradleProperty("turbollmWhisperServer").orNull?.toBoolean() ?: true

// Whether the GPU build of the speech-to-text server is packaged too (libwhisper_server_vk.so, arm64-v8a): the same
// whisper-server with ggml's Vulkan backend linked in, which the daemon runs when "Use the GPU" is on in Settings →
// Voice, going back to the CPU one if it cannot start. On by default, so that option is in every build of the app. It
// adds 23 MB (about 7 MB compressed), and building it needs a host C++ compiler on PATH and github.com for Khronos'
// headers: a machine without a compiler builds it once under WSL (the staging script says how when it fails).
// -PturbollmWhisperVulkan=false leaves it out; speech-to-text then runs on the CPU only.
val shipWhisperVulkan: Boolean =
    shipWhisperServer && (providers.gradleProperty("turbollmWhisperVulkan").orNull?.toBoolean() ?: true)

// -Pturbollm.prebuiltWhisperVulkan=<file>: package this already-built GPU server as arm64-v8a/libwhisper_server_vk.so
// instead of building it (the build needs a host C++ compiler, which a Windows dev box lacks; CI builds the file once).
// It is held to an ELF (arm64) and libvulkan.so check, as a built one is. Only meaningful while the GPU server is shipped.
val prebuiltWhisperVulkan: File? =
    providers.gradleProperty("turbollm.prebuiltWhisperVulkan").orNull?.let { file(it) }

// The ABIs the APK carries. Shared by abiFilters and the LiteRT-LM staging task so the two can
// never disagree about which engine builds exist.
val shippedAbis = listOf("arm64-v8a", "x86_64")

// Where stageLitertLmEngine puts <abi>/{liblitert-lm.so, liblitertlm_server.so} and the shim that
// stands in for libandroid.so (liblrtandr.so). jniLibs packages everything in it.
val litertLmJniLibs = layout.buildDirectory.dir("generated/litert-lm/jniLibs")

// Where stageTetherExec puts <abi>/libtether_exec.so, the helper the daemon starts every engine through (see "The
// engine tether" below). jniLibs packages everything in it.
val tetherJniLibs = layout.buildDirectory.dir("generated/tether-exec/jniLibs")

// Where stageWhisperServer puts <abi>/libwhisper_server.so, the speech-to-text server (see "Speech-to-text" below).
// jniLibs packages everything in it.
val whisperJniLibs = layout.buildDirectory.dir("generated/whisper/jniLibs")

// Where stageCoreAddon puts <abi>/libturbollm_core_node.so, the Rust core's napi addon the embedded daemon loads
// (TURBOLLM_CORE_PATH, MainActivity). jniLibs packages everything in it; useLegacyPackaging extracts it to
// nativeLibraryDir. libturbollm_core_ffi.so and JNA's libjnidispatch.so arrive through :turbollm-sdk.
val coreAddonJniLibs = layout.buildDirectory.dir("generated/core-addon/jniLibs")

val uploadStoreFile: File? = localProp("TURBOLLM_UPLOAD_STORE_FILE")
    ?.let { rootProject.projectDir.resolve(it).normalize() }
    ?.takeIf { it.exists() }

// Google Play publishing (Gradle Play Publisher, github.com/Triple-T/gradle-play-publisher),
// wired the same way this repo's signingConfig above is: a local, gitignored credential path in
// local.properties, never a value baked into the build script. `serviceAccountCredentials` is
// Google Cloud service-account JSON with "Release manager" access on this app in Play Console —
// create it under Play Console -> Setup -> API access. Deliberately NOT bundled into git the way
// the reference project (Scout, C:\...\AndroidStudioProjects\Scout) commits its own
// play-account.json — a live Play publishing credential in git history is a real secret leak
// regardless of whether the repo is private, and this project isn't repeating that.
//
// track defaults to "internal" (Play's internal testing track — up to 100 named testers, no
// review, publishes in minutes), NOT Scout's "production" + COMPLETED. Publish a version code
// to "internal" first, always — Google requires a strictly ascending version code across ALL
// tracks combined, so re-running publishReleaseBundle against a second track with the same code
// fails ("Version code is too low or has already been used"). Use promoteReleaseArtifact
// (--from-track internal --promote-track alpha|beta) to carry that same release to closed/open
// testing instead of re-uploading (ADR-412). Override with -PturbollmPlayTrack=<track> only for
// the initial internal upload itself.
val playServiceAccountFile: File? = localProp("TURBOLLM_PLAY_SERVICE_ACCOUNT")
    ?.let { rootProject.projectDir.resolve(it).normalize() }
val playTrack: String = providers.gradleProperty("turbollmPlayTrack").getOrElse("internal")

// versionName mirrors the npm package exactly (founder direction, 2026-09-06). versionCode has to be a single ascending
// integer for Play, and Play never lets a code be reused, so it is not derived from anything the build can see: the
// caller passes it as `-PturbollmVersionCode=<int>` and android/scripts/version-code.mjs is the one place that picks it
// (codes are unique across every track, ADR-412).
//
// Each semver owns a 10000-wide block of codes, so 1.12.4's range sits below 1.12.5's: block = major*10000 + minor*100 +
// patch, and a code is `block * 10000 + n`. A code is accepted when its block is this version's or the next one's
// (the next one is where a rehearsal of the coming release lives). Without the property the build uses
// `block * 10000 + 3`, which is only good for local builds that are never uploaded. The top of the scheme
// (9.99.99 -> ~1B) stays under Play's 2,100,000,000 versionCode ceiling.
val turbollmVersion: String = turbollmDir.resolve("package.json")
    .takeIf { it.exists() }
    ?.let { Regex("""["]version["]\s*:\s*["]([^"]+)["]""").find(it.readText())?.groupValues?.get(1) }
    ?: throw GradleException(
        "Cannot read the version from ${turbollmDir.resolve("package.json")}. " +
            "The Android versionName is derived from the npm package — point at it with " +
            "-Pturbollm.dir=<path>.",
    )

val turbollmVersionBlock: Int = turbollmVersion
    .removeSuffix("-SNAPSHOT")
    .split(".", limit = 3)
    .map { it.takeWhile(Char::isDigit).ifEmpty { "0" }.toInt() }
    .let { (major, minor, patch) -> major * 10000 + minor * 100 + patch }

val turbollmVersionCode: Int = providers.gradleProperty("turbollmVersionCode").orNull
    ?.let { raw ->
        val code = raw.toIntOrNull()
            ?: throw GradleException("-PturbollmVersionCode=$raw is not an integer.")
        val allowed = listOf(turbollmVersionBlock, turbollmVersionBlock + 1)
        check(code / 10000 in allowed) {
            "-PturbollmVersionCode=$code is outside the allowed blocks for $turbollmVersion: its code must start " +
                "with ${allowed.joinToString(" or ") { it.toString() }} (block*10000 + n). " +
                "Pick it with android/scripts/version-code.mjs."
        }
        code
    }
    ?: (turbollmVersionBlock * 10000 + 3)

android {
    namespace = "com.turbollm.app"
    // Play Console rejected the first upload at 35: "must target at least API level 36" — this
    // is a Google Play policy floor (bumped roughly yearly for new/updated apps), not a choice.
    // compileSdk raised alongside targetSdk since it can never be lower.
    compileSdk = 36
    // Pinned (it was AGP 8.7's implicit default) so native-lib and the LiteRT-LM server are always built by the same
    // NDK, and so stageLitertLmEngine can ask AGP where it is (sdkComponents.ndkDirectory has no value otherwise).
    ndkVersion = "27.0.12077973"

    defaultConfig {
        // The Play Console app entry (created before this repo's applicationId was chosen) was
        // set up expecting "com.turbollm" exactly — Google rejects any upload whose applicationId
        // doesn't match ("Your APK or Android App Bundle needs to have the package name
        // com.turbollm"), and that field is permanent once set on the console side. `namespace`
        // above (the Kotlin/R-class package, "com.turbollm.app") is intentionally left alone:
        // AGP has treated applicationId and namespace as independent since 7.0, so this is a
        // one-line fix, not a source-wide package rename. Every adb command elsewhere in this
        // repo that names the OLD applicationId (com.turbollm.android) needs updating to match.
        applicationId = "com.turbollm"
        minSdk = 24
        targetSdk = 36
        // Single source of truth: the npm package's version. The Android app is a shell around
        // that daemon, so two independently-bumped version lines would only ever disagree — and
        // "which version is this?" during a beta bug report has to have one answer.
        versionCode = turbollmVersionCode
        versionName = turbollmVersion

        externalNativeBuild {
            cmake {
                cppFlags += ""
                arguments += "-DANDROID_STL=c++_shared"
                // 16 KB-aligned LOAD segments (the default only from NDK r28). Without it Android 16 flags
                // libnative-lib.so on every launch of a debug build and 16 KB-page devices cannot load it.
                arguments += "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON"
            }
        }
        ndk {
            // armeabi-v7a is deliberately NOT here. That ABI ships libnode.so but no llama
            // engine — jniLibs only carries arm64-v8a and x86_64 builds — so a 32-bit device
            // would install happily, start the daemon, and then have nothing to register as an
            // engine (engines/seed.ts): an app that opens and cannot infer. Listing the ABI is
            // what tells Play it may serve those devices, so the honest fix is to not claim it.
            // Add it back only alongside an armeabi-v7a engine build.
            abiFilters += shippedAbis
        }
    }

    sourceSets["main"].apply {
        manifest.srcFile("src/androidMain/AndroidManifest.xml")
        res.srcDirs("src/androidMain/res")
        // The vendored nodejs-mobile .so's — see PROVENANCE.md for what's known about them.
        // src/androidMain/jniLibs/<abi> holds the NDK-cross-compiled llama-server engine
        // (llama-server itself renamed libllama_server.so to fit the lib*.so convention) —
        // this is the ONLY location on Android an app can execute a file from that it didn't
        // ship in the APK itself: files an app writes to its own private storage at runtime
        // (which is how it was staged for earlier verification passes) get EACCES from
        // execve() on Android 10+ (W^X hardening) even with the execute bit set and even
        // though `run-as`'s elevated debug shell can run them directly — confirmed live
        // (BLUEPRINT.md §7 Spike D). Files here land in the installed APK's own
        // nativeLibraryDir, which Android explicitly exempts from that restriction.
        jniLibs.srcDirs("src/androidMain/cpp/libnode/bin", "src/androidMain/jniLibs")
        // The LiteRT-LM engine, staged into the build dir by stageLitertLmEngine (below) rather
        // than src/: it is fetched and compiled on every machine, never committed.
        if (shipLitertLmEngine) jniLibs.srcDir(litertLmJniLibs)
        // The engine tether, staged into the build dir by stageTetherExec (below): compiled on every machine, like the
        // LiteRT-LM server, and in every build that carries a spawned engine.
        if (shipEngineTether) jniLibs.srcDir(tetherJniLibs)
        // The Rust core's nodejs-mobile addon, built by stageCoreAddon (below).
        jniLibs.srcDir(coreAddonJniLibs)
        // whisper-server, staged into the build dir by stageWhisperServer (below): built from source on every machine.
        if (shipWhisperServer) jniLibs.srcDir(whisperJniLibs)
    }

    // Upload signing, read from local.properties (gitignored) — never from the repo. Created by
    // scripts/create-release-keystore.mjs. Declared only when configured, so a plain
    // `assembleDebug` on a fresh clone still works without any keystore present.
    signingConfigs {
        if (uploadStoreFile != null) {
            create("upload") {
                storeFile = uploadStoreFile
                storePassword = localProp("TURBOLLM_UPLOAD_STORE_PASSWORD")
                keyAlias = localProp("TURBOLLM_UPLOAD_KEY_ALIAS")
                keyPassword = localProp("TURBOLLM_UPLOAD_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Unsigned rather than debug-signed when unconfigured: a debug-signed release
            // artifact is silently rejected by Play, which is a far more confusing failure than
            // an unsigned one. Without the upload keystore, bundleRelease simply produces an
            // unsigned AAB (there is no separate check); debug builds never need the keystore.
            signingConfig = signingConfigs.findByName("upload")
        }
        debug {
            isMinifyEnabled = false
            // -PturbollmApplicationIdSuffix=.test installs a test build NEXT TO the Play Store app instead of over
            // it: same applicationId means a signature clash, and the only way past that is uninstalling the Play
            // build — which deletes its models and chats. A suffixed build has its own data directory.
            providers.gradleProperty("turbollmApplicationIdSuffix").orNull?.let {
                applicationIdSuffix = it
                versionNameSuffix = "-test"
            }
        }
    }

    // AGP's modern default packs native libs uncompressed *inside* the APK zip and mmaps them
    // directly (no on-disk extraction) — confirmed live this leaves the installed app's
    // nativeLibraryDir on disk but genuinely EMPTY. That's fine for a JNI library only ever
    // dlopen'd into this process (libnode.so, libnative-lib.so), but llama-server needs to be
    // spawned as a separate PROCESS via execve() from a real file path — there's no file to
    // point at without this. Forces the older "always extract native libs to disk at install
    // time" behavior instead.
    packaging {
        jniLibs {
            useLegacyPackaging = true
            // The Vulkan engine is a SECOND, SELF-CONTAINED STATIC binary — one file, no
            // sidecar .so's — built by scripts/build-static-engine.sh. That shape is forced:
            // nativeLibraryDir is flat, so a dynamic Vulkan build would land its own
            // libggml.so/libllama.so on top of the CPU engine's, and on the Galaxy S21 FE
            // (Mali-G78) libggml-vulkan.so merely being present there killed the CPU engine
            // during load_model. Static keeps a Vulkan failure contained to Vulkan.
            //
            // Off by default because it is not proven yet, not because it is broken: the
            // Mali-G78 crashes were fixed in the llama.cpp fork (pin 72d4bcd) and Play build
            // 1130603 shipped this engine, but no device has confirmed it works and it costs
            // +38 MB. Turn it on with -PturbollmVulkanEngine=true.
            //
            // It does NOT raise minSdk: the app stays at 24 and the CPU engine stays the
            // default. The Vulkan binary itself is linked against API 28 (ggml-vulkan needs
            // vkGetPhysicalDeviceFeatures2), so on Android 7.0-8.1 it cannot start. It is never
            // offered there: the daemon registers it only if a `--version` probe of the binary
            // succeeds (engines/seed.ts -> registry.add -> probe), so those devices keep the CPU
            // engine alone. That is from reading the code; no API 24-27 device has run it.
            //
            // Nothing else needs changing to flip this: the daemon registers the second engine
            // only if the binary is actually in the APK (engines/seed.ts), so excluding the
            // file here means users simply see one engine.
            if (!shipVulkanEngine) {
                excludes += "**/libllama_server_vk.so"
            }
            // The spawned CPU engine (shipSpawnedEngines). Named file by file, so that no pattern reaches the SDK
            // engine's own libturbollm_core_llama_*.so.
            if (!shipSpawnedEngines) {
                excludes += listOf(
                    "libllama_server.so", "libllama-server-impl.so", "libllama.so", "libllama-common.so",
                    "libggml*.so", "libmtmd.so", "libomp.so",
                ).map { "**/$it" }
            }
        }
    }

    lint {
        // lintVitalAnalyzeRelease CRASHES on this project and so blocks every release build:
        //   Unexpected failure during lint analysis of DaemonWebView.kt
        //   Found class ...KaCallableMemberCall, but interface was expected
        //   detector: androidx.lifecycle.lint.NonNullableMutableLiveDataDetector
        // That is a version skew between the bundled lint checks and the Kotlin analysis API —
        // a tooling bug, not a finding in this app. Disabling the single issue id does NOT help,
        // because the detector still loads during the analysis phase, so the only lever that
        // actually unblocks a release is this one.
        //
        // The trade-off is real and worth stating: release builds no longer fail on fatal lint
        // issues. Lint is NOT gone — `./gradlew :composeApp:lintDebug` still runs the full set —
        // so run that before a release, and revisit this once AGP and the lifecycle lint
        // artifacts are back in step.
        checkReleaseBuilds = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    externalNativeBuild {
        cmake {
            path = file("src/androidMain/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }
}

dependencies {
    debugImplementation(compose.uiTooling)
}

// The play{} block itself is declared unconditionally (same as the reference project) — it just
// stores config on the plugin's extension, and Gradle Play Publisher's own publish* tasks are
// only ever added/invoked on request, so this has zero effect on a normal assembleDebug/
// bundleRelease. Nothing here can make a build task silently turn into a live Play Store publish.
play {
    serviceAccountCredentials.set(playServiceAccountFile)
    track.set(playTrack)
    // resourcesDir left at the plugin default (src/<sourceSet>/play) — see stagePlayListing
    // below, which generates that directory fresh from play-store-assets/ every publish.
    defaultToAppBundles.set(true)
}

// ── Play Store listing sync (ADR-413) ─────────────────────────────────────────────────────
//
// GPP's publishReleaseListing (and publishReleaseApps, which runs it alongside the bundle)
// reads title/description/graphics from src/main/play/ — generated here from this project's
// real source of truth (play-store-assets/listing-copy.md + its images) rather than hand-kept
// in that GPP-specific layout, so the two can never drift. Output is gitignored, same reasoning
// as the vulkan engine .so: staged fresh locally, never committed.
val stagePlayListing by tasks.registering(Exec::class) {
    group = "build"
    description = "Generates src/main/play/ from -Pturbollm.playListingDir for Gradle Play Publisher."
    workingDir = rootProject.projectDir
    // The listing source lives outside this repo (the private docs repo); a build that does not
    // name it (-Pturbollm.playListingDir=<dir>) skips this task, so debug and CI builds never need it.
    val listingDir = providers.gradleProperty("turbollm.playListingDir").orNull
    commandLine("node", "scripts/stage-play-listing.mjs", listingDir ?: "")
    onlyIf { listingDir != null && file(listingDir).isDirectory }
    outputs.upToDateWhen { false }
}

// generateReleasePlayResources is GPP's own task that reads src/<sourceSet>/play — hooking the
// staging task as its dependency means every publishReleaseListing/publishReleaseApps run picks
// up whatever play-store-assets/ currently says, with no separate manual step to remember.
tasks.matching { it.name == "generateReleasePlayResources" }.configureEach {
    dependsOn(stagePlayListing)
}

// ── The daemon that ships inside the APK ──────────────────────────────────────────────────
//
// The app is a WebView over a Node daemon, and that daemon has to be IN the APK: a Play Store
// user has no adb and no `npm install`. Staging it is therefore part of the build, not a
// manual step someone has to remember — forgetting it produces an APK that installs happily
// and then dies at boot with `Cannot find package '@hono/node-server'`, which is exactly how
// this was discovered. See BUILDING-ENGINES.md § "The daemon payload".
//
// Hooked to the merge*Assets tasks rather than preBuild, because those are what actually
// consume src/androidMain/assets — depending on preBuild would let a stale or missing payload
// through whenever Gradle skipped straight to the merge.
//
// The staged directory is gitignored build output; the script rebuilds the daemon bundle each
// time (~200 ms) so the APK can never ship a daemon older than the source, and the web UI
// whenever turbollm/web is not what it was last built from, so it never ships an older web UI
// either (a web build takes 40-55 s; checking costs a hash of web/, under 50 ms).
val stagedDaemonAssets = layout.projectDirectory.dir("src/androidMain/assets/daemon")

val stageDaemonAssets by tasks.registering(Exec::class) {
    group = "build"
    description = "Bundles the TurboLLM Node daemon into src/androidMain/assets/daemon."
    workingDir = rootProject.projectDir
    // `node` rather than `npm`/`npx` so this doesn't depend on a shell resolving a .cmd
    // shim differently across platforms.
    commandLine("node", "scripts/stage-daemon-assets.mjs", turbollmDir.absolutePath)

    // Deliberately NOT declared up-to-date-able on its inputs: the script's own first step is
    // rebuilding the bundle from turbollm/src, and teaching Gradle to track that whole tree
    // across two repos is more fragile than just running a fast script every time.
    outputs.upToDateWhen { false }

    doFirst {
        if (!turbollmDir.exists()) {
            throw GradleException(
                "No turbollm checkout at ${turbollmDir.absolutePath}.\n" +
                    "Set it with -Pturbollm.dir=<path> or in gradle.properties.",
            )
        }
    }
}

tasks.matching { it.name.startsWith("merge") && it.name.endsWith("Assets") }.configureEach {
    dependsOn(stageDaemonAssets)
}

// A build that produced no payload would ship a broken app, so fail loudly at assemble time
// rather than at the user's first launch.
//
// Only the tasks that PRODUCE the app. A `startsWith("bundle")` match also caught AGP's intermediate
// bundleReleaseResources, which runs BEFORE mergeReleaseAssets stages the daemon: on a clean checkout (CI) the guard
// failed a build that was fine, and it never showed locally because the staged folder is left over from earlier builds.
val appPackagingTasks = Regex("(assemble|bundle)(Debug|Release)")
tasks.matching { appPackagingTasks.matches(it.name) }.configureEach {
    doLast {
        val cli = stagedDaemonAssets.file("dist/cli.js").asFile
        if (!cli.exists()) {
            throw GradleException("Daemon payload missing: ${cli.absolutePath} — the APK would boot to a crash.")
        }
    }
}

// ── The Vulkan engine the packaging block expects ─────────────────────────────────────────
//
// -PturbollmVulkanEngine=true only drops a packaging *exclude*; it cannot conjure the file.
// jniLibs is gitignored, so any machine that has not run scripts/build-static-engine.sh has no
// libllama_server_vk.so at all — and the flag then produces an ordinary CPU-only bundle, with
// nothing in the log saying so. A release that is silently missing the feature it was built
// for is worse than one that fails, so fail.
//
// Hooked to preBuild, the root of the Android task graph, so it trips before any compiling
// rather than after — and only when the flag is set, so a default build's task graph is
// exactly what it was before this existed. GPP's publish* tasks are wired directly as well,
// so a publish cannot reach Play with an engine-less bundle even if its own dependency on
// bundleRelease ever changes shape.
val requireVulkanEngineBinary by tasks.registering {
    group = "verification"
    description = "Fails when -PturbollmVulkanEngine=true but the Vulkan engine was never built."
    val engine = layout.projectDirectory
        .file("src/androidMain/jniLibs/arm64-v8a/libllama_server_vk.so").asFile
    doFirst {
        if (!engine.exists()) {
            throw GradleException(
                // ASCII only: this is the one string in here that gets PRINTED, and the
                // Windows console this project is built on renders a non-ASCII dash as a
                // replacement character.
                "-PturbollmVulkanEngine=true, but the Vulkan engine binary is missing:\n" +
                    "  ${engine.absolutePath}\n" +
                    "This build would package the CPU engine only and say nothing about it.\n" +
                    "Build it with scripts/build-static-engine.sh (run under WSL, ~15 min). " +
                    "That script installs the result into jniLibs itself.\n" +
                    "See BUILDING-ENGINES.md, section 'Build B'.",
            )
        }
    }
}

if (shipVulkanEngine) {
    tasks.named("preBuild") { dependsOn(requireVulkanEngineBinary) }
    tasks.matching { it.name.startsWith("publish") }.configureEach {
        dependsOn(requireVulkanEngineBinary)
    }
}

// ── The LiteRT-LM engine ──────────────────────────────────────────────────────────────────
//
// Three files per ABI: liblitert-lm.so — Google's runtime, the file the litert-lm-api wheel
// installs under Termux, fetched from PyPI against a pinned sha256, with its libandroid.so
// dependency renamed because the engine process cannot load that library —, liblitertlm_server.so,
// the native OpenAI-compatible server in engines/litert-lm-server that replaces the Python
// `litert-lm serve` the app cannot run, and liblrtandr.so, the shim generated from the library's
// imports to stand in for libandroid.so. scripts/stage-litert-lm-engine.mjs does all three, checks
// each file's ELF architecture and 16 KB alignment and the patched library's pinned sha256, and
// links a probe against the result so an import nothing provides fails the build. See
// BUILDING-ENGINES.md, "The LiteRT-LM engine".
//
// The NDK is the one AGP itself resolves for native-lib, and CMake is the SDK copy that
// externalNativeBuild above pins, so this needs nothing a plain `assembleDebug` didn't already.
// Hooked to merge*JniLibFolders — what consumes jniLibs — for the same reason stageDaemonAssets
// is hooked to merge*Assets rather than preBuild. The script caches the wheel and CMake builds
// incrementally, so a repeat run costs about a second.
val stageLitertLmEngine by tasks.registering(Exec::class) {
    group = "build"
    description = "Fetches liblitert-lm.so and builds liblitertlm_server.so and its libandroid.so shim into the APK's jniLibs."
    workingDir = rootProject.projectDir
    // BaseExtension resolves both from local.properties / ANDROID_HOME and the pinned ndkVersion. (The
    // androidComponents.sdkComponents providers carry no value at execution time in AGP 8.7.)
    val androidExt = project.extensions.getByType(com.android.build.gradle.BaseExtension::class.java)
    val outDir = litertLmJniLibs
    outputs.upToDateWhen { false }
    doFirst {
        val exe = if (System.getProperty("os.name").lowercase().contains("windows")) ".exe" else ""
        val cmakeBin = androidExt.sdkDirectory.resolve("cmake/3.22.1/bin")
        val ndk = androidExt.ndkDirectory
        commandLine(
            "node", "scripts/stage-litert-lm-engine.mjs",
            "--ndk", ndk.absolutePath,
            "--out", outDir.get().asFile.absolutePath,
            "--abis", shippedAbis.joinToString(","),
            "--cmake", cmakeBin.resolve("cmake$exe").absolutePath,
            "--ninja", cmakeBin.resolve("ninja$exe").absolutePath,
        )
    }
}

if (shipLitertLmEngine) {
    tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }.configureEach {
        dependsOn(stageLitertLmEngine)
    }
    // Same reasoning as the daemon payload check: an APK that silently lacks the engine it was
    // built for is worse than a failed build. Only the APK/AAB tasks themselves: AGP also has
    // bundle*ClassesToJar and assemble*UnitTest, which run without merging native libs at all.
    // The shim is not listed: its name comes from the library, and the staging run that writes
    // liblitert-lm.so fails unless the shim it links against is staged beside it.
    val packagingTask = Regex("^(assemble|bundle)(Debug|Release)?$")
    tasks.matching { packagingTask.matches(it.name) }.configureEach {
        doLast {
            for (abi in shippedAbis) {
                for (file in listOf("liblitert-lm.so", "liblitertlm_server.so")) {
                    val f = litertLmJniLibs.get().file("$abi/$file").asFile
                    if (!f.exists()) {
                        throw GradleException(
                            "LiteRT-LM engine missing: ${f.absolutePath}\n" +
                                "Build with -PturbollmLitertLmEngine=false to leave it out on purpose.",
                        )
                    }
                }
            }
        }
    }
}

// ── The engine tether ─────────────────────────────────────────────────────────────────────
//
// libtether_exec.so, built from engines/tether-exec/tether_exec.c by scripts/stage-tether-exec.mjs with the NDK AGP
// resolves, as for the LiteRT-LM server. The daemon starts every engine through it: it arms PR_SET_PDEATHSIG(SIGKILL)
// and execs the engine in place, so the kernel kills the engine the moment the daemon's thread ends, however the app
// process ends. Before, an engine's only tie to the app was system_server killing the app's cgroup after the process
// had died. The daemon checks the helper at boot by watching it work, and without it (missing, or failing that check)
// it ties each engine with a /system/bin/sh watcher instead: one more process per engine, counted against Android
// 12+'s phantom process limit. So it is in every build that carries a spawned engine (shipEngineTether), and its
// absence fails such a build like a missing LiteRT-LM engine does. See BUILDING-ENGINES.md, "The engine tether". Hooked to merge*JniLibFolders,
// as stageLitertLmEngine is; two clang runs of one small file, so it runs every time.
val stageTetherExec by tasks.registering(Exec::class) {
    group = "build"
    description = "Builds libtether_exec.so, the helper that ties each engine to the app process, into the APK's jniLibs."
    workingDir = rootProject.projectDir
    val androidExt = project.extensions.getByType(com.android.build.gradle.BaseExtension::class.java)
    val outDir = tetherJniLibs
    outputs.upToDateWhen { false }
    doFirst {
        commandLine(
            "node", "scripts/stage-tether-exec.mjs",
            "--ndk", androidExt.ndkDirectory.absolutePath,
            "--out", outDir.get().asFile.absolutePath,
            "--abis", shippedAbis.joinToString(","),
        )
    }
}

if (shipEngineTether) {
    tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }.configureEach {
        dependsOn(stageTetherExec)
    }
    // The APK/AAB tasks only, as for the LiteRT-LM engine above.
    val tetherPackagingTask = Regex("^(assemble|bundle)(Debug|Release)?$")
    tasks.matching { tetherPackagingTask.matches(it.name) }.configureEach {
        doLast {
            for (abi in shippedAbis) {
                val f = tetherJniLibs.get().file("$abi/libtether_exec.so").asFile
                if (!f.exists()) {
                    throw GradleException(
                        "Engine tether missing: ${f.absolutePath}\n" +
                            "The daemon would tie each engine with an extra sh process instead. " +
                            "It is built by stageTetherExec (scripts/stage-tether-exec.mjs).",
                    )
                }
            }
        }
    }
}

// ── Speech-to-text ────────────────────────────────────────────────────────────────────────
//
// libwhisper_server.so: whisper.cpp's whisper-server, built by scripts/stage-whisper-server.mjs from a pinned commit
// of the release the desktop daemon installs. The daemon runs it to turn a recording from the web UI's microphone
// into text (TurboLLM's src/voice), and looks for it in nativeLibraryDir before anything else. One static file that
// needs only bionic, so it shares nothing with llama.cpp's libraries in the same folder. See BUILDING-ENGINES.md,
// "Speech-to-text (whisper.cpp)".
//
// The NDK and CMake are the ones the LiteRT-LM server is built with. The first run clones whisper.cpp (git, and the
// network) and compiles it, about a minute per ABI; after that the script finds its stamp and returns at once, so it
// runs every time, like the two tasks above.
// The checks scripts/stage-whisper-server.mjs runs on a GPU server it built: a 64-bit little-endian arm64 ELF that links the
// system's Vulkan loader (the name sits in .dynstr as a DT_NEEDED entry).
fun checkPrebuiltWhisperVulkan(file: File) {
    if (!file.isFile) throw GradleException("-Pturbollm.prebuiltWhisperVulkan: ${file.absolutePath} does not exist")
    val bytes = file.readBytes()
    val elf = bytes.size > 64 && bytes[0] == 0x7f.toByte() && bytes[1] == 'E'.code.toByte() &&
        bytes[2] == 'L'.code.toByte() && bytes[3] == 'F'.code.toByte() && bytes[4] == 2.toByte() && bytes[5] == 1.toByte()
    if (!elf) throw GradleException("${file.absolutePath} is not a 64-bit little-endian ELF file")
    val machine = (bytes[18].toInt() and 0xff) or ((bytes[19].toInt() and 0xff) shl 8)
    if (machine != 0xb7) {
        throw GradleException("${file.absolutePath}: ELF machine 0x${machine.toString(16)}, expected 0xb7 (arm64)")
    }
    if (!String(bytes, Charsets.ISO_8859_1).contains("libvulkan.so")) {
        throw GradleException("${file.absolutePath} does not link libvulkan.so, so it is not the GPU server")
    }
}

val stageWhisperServer by tasks.registering(Exec::class) {
    group = "build"
    description = "Builds libwhisper_server.so, the speech-to-text server, from whisper.cpp into the APK's jniLibs."
    workingDir = rootProject.projectDir
    val androidExt = project.extensions.getByType(com.android.build.gradle.BaseExtension::class.java)
    val outDir = whisperJniLibs
    outputs.upToDateWhen { false }
    doFirst {
        val exe = if (System.getProperty("os.name").lowercase().contains("windows")) ".exe" else ""
        val cmakeBin = androidExt.sdkDirectory.resolve("cmake/3.22.1/bin")
        commandLine(
            listOf(
                "node", "scripts/stage-whisper-server.mjs",
                "--ndk", androidExt.ndkDirectory.absolutePath,
                "--out", outDir.get().asFile.absolutePath,
                "--abis", shippedAbis.joinToString(","),
                "--cmake", cmakeBin.resolve("cmake$exe").absolutePath,
                "--ninja", cmakeBin.resolve("ninja$exe").absolutePath,
                // Without it the script removes a GPU server staged by an earlier build, so the flag alone decides
                // what the APK carries.
            ) + (if (shipWhisperVulkan && prebuiltWhisperVulkan == null) listOf("--vulkan") else emptyList()),
        )
    }
    // The script has just removed any GPU server an earlier build staged, so a prebuilt file is copied in afterwards.
    doLast {
        val prebuilt = prebuiltWhisperVulkan
        if (shipWhisperVulkan && prebuilt != null && "arm64-v8a" in shippedAbis) {
            checkPrebuiltWhisperVulkan(prebuilt)
            val target = outDir.get().file("arm64-v8a/libwhisper_server_vk.so").asFile
            target.parentFile.mkdirs()
            prebuilt.copyTo(target, overwrite = true)
        }
    }
}

if (shipWhisperServer) {
    tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }.configureEach {
        dependsOn(stageWhisperServer)
    }
    // The APK/AAB tasks only, as for the LiteRT-LM engine above.
    val whisperPackagingTask = Regex("^(assemble|bundle)(Debug|Release)?$")
    tasks.matching { whisperPackagingTask.matches(it.name) }.configureEach {
        doLast {
            for (abi in shippedAbis) {
                val f = whisperJniLibs.get().file("$abi/libwhisper_server.so").asFile
                if (!f.exists()) {
                    throw GradleException(
                        "Speech-to-text server missing: ${f.absolutePath}\n" +
                            "Build with -PturbollmWhisperServer=false to leave it out on purpose.",
                    )
                }
            }
            // The GPU server exists for arm64-v8a only (scripts/stage-whisper-server.mjs, GPU_ABIS).
            if (shipWhisperVulkan && "arm64-v8a" in shippedAbis) {
                val f = whisperJniLibs.get().file("arm64-v8a/libwhisper_server_vk.so").asFile
                if (!f.exists()) {
                    throw GradleException(
                        "GPU speech-to-text server missing: ${f.absolutePath}\n" +
                            "Build with -PturbollmWhisperVulkan=false to leave it out on purpose.",
                    )
                }
            }
        }
    }
}

// ── The embedded Node runtime ─────────────────────────────────────────────────────────────
//
// cpp/libnode is gitignored build input that native-lib's CMake links and jniLibs packages, so it
// is fetched — pinned by sha256, 16 KB-aligned — rather than expected on disk. preBuild runs before
// any CMake configure step. A no-op when the pinned copy is already there.
val fetchLibnode by tasks.registering(Exec::class) {
    group = "build"
    description = "Fetches nodejs-mobile's libnode.so + headers into src/androidMain/cpp/libnode."
    workingDir = rootProject.projectDir
    commandLine("node", "scripts/fetch-libnode.mjs")
}
tasks.named("preBuild") { dependsOn(fetchLibnode) }

// ── The Rust core's nodejs-mobile addon ─────────────────────────────────────────────────
//
// The same build as :turbollm-core:assembleNodejsMobileAddon (core/scripts/build-node.mjs: both ABIs, linked against
// libnode.so, then xtask check-android-elf), run from here because that task reads -Pturbollm.libnodeDir and a
// consumer build cannot set a Gradle property for another project. It links against the libnode.so fetchLibnode
// provides, so it runs after it, and before the native libraries are merged into the APK.
val stageCoreAddon by tasks.registering(Exec::class) {
    group = "build"
    description = "Builds libturbollm_core_node.so for arm64-v8a and x86_64 (the set build-node.mjs builds) into the APK's jniLibs."
    // shippedAbis and build-node.mjs's target list must stay equal; check-apk-native-libs.mjs enforces the result per ABI.
    dependsOn(fetchLibnode)
    workingDir = rootProject.projectDir
    val androidExt = project.extensions.getByType(com.android.build.gradle.BaseExtension::class.java)
    val libnodeBin = layout.projectDirectory.dir("src/androidMain/cpp/libnode/bin")
    val outDir = coreAddonJniLibs
    outputs.upToDateWhen { false }
    doFirst {
        delete(outDir)
        environment("ANDROID_NDK_HOME", androidExt.ndkDirectory.absolutePath)
        commandLine(
            "node", turbollmDir.resolve("core/scripts/build-node.mjs").path,
            "--flavour", "nodejs-mobile", "--release",
            "--libnode-dir", libnodeBin.asFile.absolutePath,
            "--out", outDir.get().asFile.absolutePath,
        )
    }
}
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }.configureEach {
    dependsOn(stageCoreAddon)
}
