package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreEngineConfig
import dev.turbollm.core.CoreEngineDescriptor
import dev.turbollm.core.CoreEngines
import dev.turbollm.core.CoreForeignBackend
import dev.turbollm.sdk.internal.DebugFaults
import java.io.File

private const val LOAD_STALL_SECONDS = 120
private const val JOURNAL_FOLDER = ".turbollm-sdk"
private const val JOURNAL_FILE = "loading.json"

/** Where the engines come from: the native ones the core ships, or Kotlin ones a test supplies (P-14). */
internal sealed interface EngineSetup {
    data class Native(val nativeLibraryDir: String?, val faults: DebugFaults) : EngineSetup

    data class Foreign(
        val descriptors: List<CoreEngineDescriptor>,
        val backends: List<CoreForeignBackend>,
    ) : EngineSetup
}

/** Starts the core. [predecessor] is the core of the SDK this one replaces: this one loads only once it is closed. */
internal fun EngineSetup.create(config: CoreEngineConfig, predecessor: CoreEngines?): CoreEngines =
    mappingCoreFailures {
        when (this) {
            is EngineSetup.Native -> CoreEngines(config, predecessor)
            is EngineSetup.Foreign ->
                CoreEngines.withForeign(config, predecessor, descriptors, backends, includeNative = false)
        }
    }

/** The values of P-16: a 120 s load stall, the SDK's queue limit, the journal under the model root. */
internal fun EngineSetup.configFor(cacheDir: File, modelRoot: File, maxQueuedRequests: Int) = CoreEngineConfig(
    cacheDir = cacheDir.path,
    nativeLibraryDir = (this as? EngineSetup.Native)?.nativeLibraryDir,
    loadJournalPath = File(File(modelRoot, JOURNAL_FOLDER), JOURNAL_FILE).path,
    maxQueuedRequests = maxQueuedRequests,
    loadStallSeconds = LOAD_STALL_SECONDS,
    forcedUnavailable = (this as? EngineSetup.Native)?.faults?.forcedUnavailable().orEmpty(),
)