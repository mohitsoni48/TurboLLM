// temporary: removed by A-2, or made permanent by plan contingency C-1
package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreBackend
import dev.turbollm.core.CoreChatMessage
import dev.turbollm.core.CoreChatRole
import dev.turbollm.core.CoreEngineDescriptor
import dev.turbollm.core.CoreEngineEvent
import dev.turbollm.core.CoreEngineKind
import dev.turbollm.core.CoreEventSink
import dev.turbollm.core.CoreForeignBackend
import dev.turbollm.core.CoreForeignException
import dev.turbollm.core.CoreForeignModel
import dev.turbollm.core.CoreGenerateRequest
import dev.turbollm.core.CoreGenerationParams
import dev.turbollm.core.CoreLoadSpec
import dev.turbollm.core.CoreMessageContent
import dev.turbollm.core.CoreModelFormat
import dev.turbollm.core.CoreModelInfo
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.ChatRole
import dev.turbollm.sdk.api.ContentPart
import dev.turbollm.sdk.api.MessageContent
import dev.turbollm.sdk.engine.EngineEvent
import dev.turbollm.sdk.engine.EngineModelInfo
import dev.turbollm.sdk.engine.GenerationParams
import dev.turbollm.sdk.engine.LoadSpec
import dev.turbollm.sdk.engine.litert.LiteRtLmEngine
import dev.turbollm.sdk.engine.litert.LiteRtRuntime
import dev.turbollm.sdk.internal.Clock
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking

private val LITERT_ID = EngineId.LITERT_LM

/**
 * LiteRT-LM on Google's AAR as a foreign engine of the Rust manager (architecture 6, A-1). Each model the core
 * opens gets its own [LiteRtLmEngine]. `probe` runs on the caller's thread, everything else on the core's engine
 * thread, where blocking is allowed; nothing here calls back into [dev.turbollm.core.CoreEngines] (T-10).
 */
internal class AarLiteRtForeign(
    private val liteRt: LiteRtRuntime,
    private val defaultThreads: () -> Int,
    private val clock: Clock,
    private val probeReason: () -> String?,
) : CoreForeignBackend {

    override fun probe(): String? = probeReason()

    override fun open(spec: CoreLoadSpec): CoreForeignModel {
        val engine = LiteRtLmEngine(liteRt, defaultThreads, clock)
        val info = asForeign { runBlocking { engine.load(spec.toLoadSpec()) } }
        return AarForeignModel(engine, info.toCore())
    }

    companion object {
        val DESCRIPTOR = CoreEngineDescriptor(
            id = LITERT_ID.value,
            name = "LiteRT-LM",
            kind = CoreEngineKind.LITERT_LM,
            formats = listOf(CoreModelFormat.LITERTLM),
            backends = listOf(CoreBackend.GPU, CoreBackend.CPU),
        )
    }
}

private class AarForeignModel(
    private val engine: LiteRtLmEngine,
    private val info: CoreModelInfo,
) : CoreForeignModel {

    @Volatile
    private var reply: Job? = null

    override fun info() = info

    override fun generate(request: CoreGenerateRequest, sink: CoreEventSink) {
        asForeign { runBlocking { streamInto(sink, request) } }
    }

    /** Cancelling the reply's job stops the AAR conversation: the reply flow cancels it as it unwinds. */
    override fun requestAbort() {
        reply?.cancel()
    }

    override fun release() = engine.close()

    private suspend fun streamInto(sink: CoreEventSink, request: CoreGenerateRequest) {
        reply = currentCoroutineContext().job
        try {
            if (sink.isAborted()) return
            engine.generate(request.messages.map(CoreChatMessage::toChatMessage), request.params.toParams())
                .collect { event -> if (!sink.emit(event.toCore())) throw CoreStoppedReply() }
        } catch (stopped: CancellationException) {
            if (stopped !is CoreStoppedReply && !sink.isAborted()) throw stopped
        } finally {
            reply = null
        }
    }

}

private class CoreStoppedReply : CancellationException("The core stopped the reply.")

/** What a foreign engine throws is a [CoreForeignException] carrying the core failure for the exception. */
private inline fun <T> asForeign(block: () -> T): T =
    try {
        block()
    } catch (failure: Exception) {
        throw CoreForeignException.Failed(failure.toCoreFailure(LITERT_ID))
    }

private fun CoreLoadSpec.toLoadSpec() = LoadSpec(
    path = File(path),
    contextSize = contextSize,
    threads = threads,
    backend = backend.toPublic(),
    cacheDir = File(cacheDir),
)

private fun EngineModelInfo.toCore() = CoreModelInfo(contextSize, trainedContext, backend.toCore(), notes)

private fun CoreChatMessage.toChatMessage() = ChatMessage(role.toPublic(), content.toPublic())

private fun CoreChatRole.toPublic() = when (this) {
    CoreChatRole.SYSTEM -> ChatRole.SYSTEM
    CoreChatRole.USER -> ChatRole.USER
    CoreChatRole.ASSISTANT -> ChatRole.ASSISTANT
}

private fun CoreMessageContent.toPublic(): MessageContent = when (this) {
    is CoreMessageContent.Text -> MessageContent.Text(text)
    is CoreMessageContent.Parts -> MessageContent.Parts(texts.map(ContentPart::Text))
}

private fun CoreGenerationParams.toParams() = GenerationParams(
    maxTokens = maxTokens,
    temperature = temperature,
    topP = topP,
    topK = topK,
    seed = seed,
    enableThinking = enableThinking,
    templateKwargs = templateKwargs,
)

private fun EngineEvent.toCore(): CoreEngineEvent = when (this) {
    is EngineEvent.Prefilled -> CoreEngineEvent.Prefilled(promptTokens, promptMs)
    is EngineEvent.Text -> CoreEngineEvent.Text(text)
    is EngineEvent.Reasoning -> CoreEngineEvent.Reasoning(text)
    is EngineEvent.Done -> CoreEngineEvent.Done(
        reason = checkNotNull(reason.toCoreOrNull()) { "A LiteRT reply is never reported as cancelled." },
        promptTokens = promptTokens,
        completionTokens = completionTokens,
        promptMs = promptMs,
        genMs = genMs,
    )
}
