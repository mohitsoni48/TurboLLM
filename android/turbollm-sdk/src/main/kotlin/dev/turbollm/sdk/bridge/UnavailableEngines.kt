package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreGenerationParams
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineInfo
import dev.turbollm.sdk.EngineState
import dev.turbollm.sdk.LoadedModel
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.TurboLLMException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flow

private const val ENGINE_PARAM = "engine"

/** The engines of a device the native core cannot run on: listed unavailable, every load refused with the reason. */
internal class UnavailableEngines(private val unavailable: CoreAvailability.Unavailable) : EngineGateway {
    override val state: StateFlow<EngineState> = MutableStateFlow<EngineState>(EngineState.Idle).asStateFlow()
    override val busy = false
    override val queued = 0

    override fun status() = GatewayStatus(state.value, busy, queued)

    override suspend fun load(target: LoadTarget): LoadedModel = throw unavailable.refusalFor(target.engine)

    override fun loadInBackground(target: LoadTarget, scope: CoroutineScope): Job =
        throw unavailable.refusalFor(target.engine)

    override suspend fun unload() = Unit

    override fun generate(messages: List<ChatMessage>, params: CoreGenerationParams): Flow<GenerationEvent> =
        flow { throw TurboLLMException.ModelNotLoaded() }

    override fun engines(): List<EngineInfo> = unavailable.engines()

    /** The refusals of the real catalog, in its order: unknown engine, wrong format, then why it cannot run. */
    override fun resolve(format: ModelFormat, requested: EngineId?): EngineId {
        val engine = if (requested == null) readerOf(format) else pinned(requested, format)
        throw unavailable.refusalFor(engine.id)
    }

    override suspend fun shutdown() = Unit

    private fun readerOf(format: ModelFormat): EngineInfo =
        checkNotNull(engines().firstOrNull { format in it.formats }) { "No engine in this SDK reads $format models." }

    private fun pinned(requested: EngineId, format: ModelFormat): EngineInfo {
        val engine = engines().firstOrNull { it.id == requested } ?: throw unknownEngine(requested)
        if (format !in engine.formats) throw cannotRead(engine, format)
        return engine
    }
}

private fun unknownEngine(requested: EngineId) = TurboLLMException.InvalidRequest(
    param = ENGINE_PARAM,
    message = "This SDK has no engine named ${requested.value}.",
    reason = TurboLLMException.InvalidRequest.Reason.UNKNOWN_ENGINE,
)

private fun cannotRead(engine: EngineInfo, format: ModelFormat) = TurboLLMException.InvalidRequest(
    param = ENGINE_PARAM,
    message = "${engine.name} (${engine.id.value}) can't read ${format.displayName} models.",
    reason = TurboLLMException.InvalidRequest.Reason.ENGINE_FORMAT_MISMATCH,
)

private val ModelFormat.displayName: String
    get() = when (this) {
        ModelFormat.GGUF -> "GGUF"
        ModelFormat.LITERTLM -> ".litertlm"
    }
