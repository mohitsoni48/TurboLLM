package dev.turbollm.sdk

import android.content.Context
import android.content.pm.ApplicationInfo
import android.os.Build
import dev.turbollm.sdk.bridge.EngineSetup
import dev.turbollm.sdk.internal.Clock
import dev.turbollm.sdk.internal.DebugFaults
import dev.turbollm.sdk.internal.Logger
import dev.turbollm.sdk.internal.androidLogger
import dev.turbollm.sdk.internal.monotonicClock
import dev.turbollm.sdk.models.HttpFetcher
import dev.turbollm.sdk.models.UrlConnectionFetcher
import dev.turbollm.sdk.server.HttpTransport
import dev.turbollm.sdk.server.KtorTransport
import java.io.File
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers

private const val CACHE_FOLDER = "turbollm"
private const val DEBUG_FAULTS_FOLDER = "turbollm-sdk-debug"

/**
 * What the [TurboLLM] core runs on: the engines, the network, the socket, time and threads. Tests pass fakes.
 * [deviceAbis] is what the native core is checked against; tests default to an ABI this build ships.
 */
internal class TurboLLMDependencies(
    val engines: EngineSetup,
    val fetcher: HttpFetcher,
    val transport: HttpTransport,
    val logger: Logger,
    val clock: Clock,
    val coreDispatcher: CoroutineDispatcher,
    val ioDispatcher: CoroutineDispatcher,
    val freeBytes: (File) -> Long,
    val defaultCacheDir: File,
    val debugFaults: DebugFaults = DebugFaults.NONE,
    val deviceAbis: () -> List<String> = { SHIPPED_ABIS },
) {
    companion object {
        /** The ABIs this module builds native code for: `abiFilters` in `turbollm-sdk/build.gradle.kts`. */
        val SHIPPED_ABIS = listOf("arm64-v8a", "x86_64")

        fun forAndroid(context: Context): TurboLLMDependencies {
            val faults = debugFaultsOf(context)
            return TurboLLMDependencies(
                engines = productionEngines(context.applicationInfo.nativeLibraryDir, faults),
                fetcher = UrlConnectionFetcher(),
                transport = KtorTransport(),
                logger = androidLogger,
                clock = monotonicClock,
                coreDispatcher = Dispatchers.Default,
                ioDispatcher = Dispatchers.IO,
                freeBytes = File::getUsableSpace,
                defaultCacheDir = File(context.cacheDir, CACHE_FOLDER),
                debugFaults = faults,
                deviceAbis = { Build.SUPPORTED_ABIS.toList() },
            )
        }

        /**
         * The engines the core ships: llama.cpp (CPU), then LiteRT-LM. The core finds its libraries in
         * [nativeLibraryDir] and loads them on first use; [faults] make an engine report itself unavailable.
         */
        fun productionEngines(nativeLibraryDir: String?, faults: DebugFaults): EngineSetup =
            EngineSetup.Native(nativeLibraryDir, faults)

        private fun debugFaultsOf(context: Context) = DebugFaults.read(
            File(context.filesDir, DEBUG_FAULTS_FOLDER),
            debuggable = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0,
        )

        internal fun missingShippedAbi(deviceAbis: List<String>): String? =
            if (deviceAbis.any { it in SHIPPED_ABIS }) {
                null
            } else {
                "This SDK build has no native code for this device's ABIs (${deviceAbis.joinToString()})."
            }
    }
}
