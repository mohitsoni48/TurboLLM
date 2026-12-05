package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreEngines
import dev.turbollm.sdk.Backend
import dev.turbollm.sdk.EngineAvailability
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineInfo
import dev.turbollm.sdk.EngineKind
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.TurboLLMDependencies
import dev.turbollm.sdk.api.TurboLLMException

/**
 * Whether the native core runs on this device. When it cannot (no shipped ABI, or `libturbollm_core_ffi` fails to
 * load) the SDK still starts, lists its two engines as unavailable and refuses every load with the reason (debt V-14).
 */
internal sealed interface CoreAvailability {
    data class Available(val core: CoreEngines) : CoreAvailability

    data class Unavailable(val reason: String) : CoreAvailability {
        fun engines(): List<EngineInfo> = SDK_ENGINES.map { it.copy(availability = EngineAvailability.Unavailable(reason)) }

        fun refusalFor(engine: EngineId): TurboLLMException.EngineUnavailable {
            val kind = SDK_ENGINES.first { it.id == engine }.kind
            return TurboLLMException.EngineUnavailable(kind, reason, engine)
        }
    }

    companion object {
        /** Creates the core with [create], unless this device has no native code for it or it fails to link or start. */
        fun probing(deviceAbis: List<String>, create: () -> CoreEngines): CoreAvailability {
            TurboLLMDependencies.missingShippedAbi(deviceAbis)?.let { return Unavailable(it) }
            return try {
                Available(create())
            } catch (linkFailure: LinkageError) {
                Unavailable(linkFailure.message ?: linkFailure.javaClass.simpleName)
            } catch (startFailure: TurboLLMException) {
                Unavailable(startFailure.message.orEmpty())
            }
        }
    }
}

private val SDK_ENGINES = listOf(
    EngineInfo(
        id = EngineId.LLAMA_CPP_CPU,
        name = "llama.cpp (CPU)",
        kind = EngineKind.LLAMA_CPP,
        formats = setOf(ModelFormat.GGUF),
        backends = setOf(Backend.CPU),
        availability = EngineAvailability.Available,
    ),
    EngineInfo(
        id = EngineId.LITERT_LM,
        name = "LiteRT-LM",
        kind = EngineKind.LITERT_LM,
        formats = setOf(ModelFormat.LITERTLM),
        backends = setOf(Backend.GPU, Backend.CPU),
        availability = EngineAvailability.Available,
    ),
)