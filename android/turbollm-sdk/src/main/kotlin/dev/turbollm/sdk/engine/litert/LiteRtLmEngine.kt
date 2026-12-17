package dev.turbollm.sdk.engine.litert

import dev.turbollm.core.CoreBackend
import dev.turbollm.core.CoreEngineEvent
import dev.turbollm.core.CoreGenerationParams
import dev.turbollm.core.CoreLoadSpec
import dev.turbollm.core.CoreModelInfo
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.TurboLLMException
import dev.turbollm.sdk.internal.Clock
import java.io.File
import java.util.concurrent.Executors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext

private const val ENGINE_THREAD_NAME = "turbollm-litert"
private const val DEFAULT_CONTEXT_SIZE = 4096

/**
 * The LiteRT-LM engine over Google's AAR (architecture §2.4, §2.7). Each load gets its own engine thread,
 * stopped by [unload], and every LiteRT call runs on it. `AUTO` and `GPU` both try the GPU, then the CPU with a
 * note: a GPU that fails to initialise is a slower load, not a failed one. A failure the CPU shares still fails.
 * Each request runs in a fresh conversation, with no prefix reuse in M1. A thinking model's thinking (LiteRT-LM's
 * `thought` channel) streams as [CoreEngineEvent.Reasoning] and its answer as [CoreEngineEvent.Text], as on the llama.cpp
 * path, so a client gets it as `reasoning_content` and stop sequences apply to the answer only. A request that
 * turns thinking off gets LiteRT-LM's own thinking switch; otherwise the model keeps its default.
 */
internal class LiteRtLmEngine(
    private val liteRt: LiteRtRuntime,
    private val clock: Clock,
) {

    @Volatile
    private var engineThread: ExecutorCoroutineDispatcher? = null

    @Volatile
    private var model: LiteRtModel? = null

    suspend fun load(spec: CoreLoadSpec): CoreModelInfo {
        check(engineThread == null) { "This engine already holds a model." }
        val thread = newEngineThread().also { engineThread = it }
        val opened = try {
            withContext(thread) { reportingFailureAsModelLoad { openAndHold(spec) } }
        } catch (failure: Throwable) {
            close()
            throw failure
        }
        return CoreModelInfo(opened.config.maxTokens, null, opened.backend, opened.notes)
    }

    fun generate(messages: List<ChatMessage>, params: CoreGenerationParams): Flow<CoreEngineEvent> = flow {
        val thread = engineThread ?: throw TurboLLMException.ModelNotLoaded()
        val loaded = model ?: throw TurboLLMException.ModelNotLoaded()
        val prompt = LiteRtPrompt.of(messages, params)
        emitAll(LiteRtReply(loaded, clock).events(prompt).flowOn(thread))
    }

    suspend fun unload() {
        val thread = engineThread ?: return
        try {
            withContext(thread) { closeModel() }
        } finally {
            stop(thread)
        }
    }

    /**
     * Closes the model on the engine thread after anything already queued there, then stops the thread. Unlike
     * [unload] it does not wait for the close.
     */
    fun close() {
        val thread = engineThread ?: return
        thread.executor.execute(::closeModel)
        stop(thread)
    }

    /**
     * Holds the model on the engine thread, not on the caller's: a load cancelled while LiteRT initialises
     * discards [withContext]'s result, and the model must still be there for [close] to free.
     */
    private fun openAndHold(spec: CoreLoadSpec): OpenedModel = open(spec).also { model = it.model }

    private fun open(spec: CoreLoadSpec): OpenedModel {
        val cpu = LiteRtBackend.Cpu(spec.threads)
        return when (spec.backend) {
            CoreBackend.CPU -> openOn(spec, cpu)
            CoreBackend.GPU, CoreBackend.AUTO -> openOnGpuElse(spec, cpu)
        }
    }

    private fun openOnGpuElse(spec: CoreLoadSpec, cpu: LiteRtBackend.Cpu): OpenedModel =
        try {
            openOn(spec, LiteRtBackend.Gpu)
        } catch (unavailable: TurboLLMException.EngineUnavailable) {
            throw unavailable
        } catch (gpuFailure: Exception) {
            openOn(spec, cpu).copy(notes = listOf("GPU unavailable: ${gpuFailure.message}"))
        }

    private fun openOn(spec: CoreLoadSpec, backend: LiteRtBackend): OpenedModel {
        val config = LiteRtModelConfig(
            path = File(spec.path).absolutePath,
            backend = backend,
            maxTokens = spec.contextSize ?: DEFAULT_CONTEXT_SIZE,
            cacheDir = File(spec.cacheDir).absolutePath,
        )
        return OpenedModel(liteRt.open(config), config)
    }

    private fun closeModel() {
        model?.close()
        model = null
    }

    private fun stop(thread: ExecutorCoroutineDispatcher) {
        engineThread = null
        thread.close()
    }
}

private data class OpenedModel(
    val model: LiteRtModel,
    val config: LiteRtModelConfig,
    val notes: List<String> = emptyList(),
) {
    val backend: CoreBackend
        get() = when (config.backend) {
            LiteRtBackend.Gpu -> CoreBackend.GPU
            is LiteRtBackend.Cpu -> CoreBackend.CPU
        }
}

private fun newEngineThread(): ExecutorCoroutineDispatcher =
    Executors.newSingleThreadExecutor { work -> Thread(work, ENGINE_THREAD_NAME) }.asCoroutineDispatcher()

/** The engine port promises [TurboLLMException.ModelLoadFailed] for a load that fails for any other reason. */
private inline fun <T> reportingFailureAsModelLoad(load: () -> T): T =
    try {
        load()
    } catch (failure: TurboLLMException) {
        throw failure
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        throw TurboLLMException.ModelLoadFailed("LiteRT-LM could not load the model: ${failure.message}", failure)
    }
