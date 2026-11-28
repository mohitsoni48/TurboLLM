package dev.turbollm.sdk.testing

import dev.turbollm.core.CoreBackend
import dev.turbollm.core.CoreEngineDescriptor
import dev.turbollm.core.CoreEngineEvent
import dev.turbollm.core.CoreEngineKind
import dev.turbollm.core.CoreEventSink
import dev.turbollm.core.CoreFailure
import dev.turbollm.core.CoreForeignBackend
import dev.turbollm.core.CoreForeignException
import dev.turbollm.core.CoreForeignModel
import dev.turbollm.core.CoreGenerateRequest
import dev.turbollm.core.CoreGenerationParams
import dev.turbollm.core.CoreLoadSpec
import dev.turbollm.core.CoreModelFormat
import dev.turbollm.core.CoreModelInfo
import dev.turbollm.sdk.Backend
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.ModelRef
import dev.turbollm.sdk.bridge.EngineSetup
import dev.turbollm.sdk.bridge.LoadTarget
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/**
 * A scripted Kotlin engine for the real Rust manager (P-14): plays [script] on every generation and records what
 * was asked of it. [history] lists `load`, `cancelled` and `close` in the order they happened; the manager
 * releases a model once, so `close` stands for the old engine's unload and close together. The engine's calls
 * run on the core's engine thread; `requestAbort` may come from any thread.
 *
 * A load waits for [loadGate]. A [Step.Pause] waits in real time and then calls
 * [onPause], so a test that reads a clock can move it by the pause.
 */
internal class FakeBackend(
    private val script: List<Step> = emptyList(),
    private val modelInfo: CoreModelInfo = DEFAULT_MODEL_INFO,
    private val loadFailure: CoreFailure? = null,
    private val loadGate: CompletableDeferred<Unit>? = null,
    private val unavailableReason: String? = null,
    private val onPause: (Long) -> Unit = {},
) : CoreForeignBackend {

    sealed interface Step {
        data class Emit(val event: CoreEngineEvent) : Step

        /** Waits [millis], or until the core asks the reply to stop. */
        data class Pause(val millis: Long) : Step

        data class Fail(val failure: CoreFailure) : Step

        /** Waits for [gate] and ignores a request to stop, as an engine that is slow to wind a reply down. */
        data class Hold(val gate: CompletableDeferred<Unit>) : Step
    }

    val abortRequests = Channel<Unit>(Channel.UNLIMITED)
    private val recordedLoads = CopyOnWriteArrayList<CoreLoadSpec>()
    private val recordedGenerations = CopyOnWriteArrayList<CoreGenerationParams>()
    private val recordedHistory = CopyOnWriteArrayList<String>()
    private val reply = ReplyStop()

    val loads: List<CoreLoadSpec> get() = recordedLoads.toList()
    val generations: List<CoreGenerationParams> get() = recordedGenerations.toList()
    val history: List<String> get() = recordedHistory.toList()

    /** True once the core asked a reply of this engine to stop. */
    val cancelled: Boolean get() = "cancelled" in recordedHistory

    /** How often the core released a model of this engine: its unload, and its close. */
    val unloads: Int get() = recordedHistory.count { it == "close" }

    val closed: Boolean get() = unloads > 0

    private val running = AtomicInteger()

    /** True while a generation of this engine has started and not yet returned. */
    val generating: Boolean get() = running.get() > 0

    fun asSetup() = EngineSetup.Foreign(listOf(DESCRIPTOR), listOf(this))

    override fun probe(): String? = unavailableReason

    override fun open(spec: CoreLoadSpec): CoreForeignModel {
        recordedLoads += spec
        recordedHistory += "load"
        loadGate?.let { gate -> runBlocking { gate.await() } }
        loadFailure?.let { throw CoreForeignException.Failed(it) }
        return Model()
    }

    private inner class Model : CoreForeignModel {
        override fun info() = modelInfo

        override fun generate(request: CoreGenerateRequest, sink: CoreEventSink) {
            recordedGenerations += request.params
            reply.start()
            running.incrementAndGet()
            try {
                sink.use { script.forEach { step -> if (!play(step, it)) return } }
            } finally {
                running.decrementAndGet()
            }
        }

        override fun requestAbort() {
            recordedHistory += "cancelled"
            reply.stop()
            abortRequests.trySend(Unit)
        }

        override fun release() {
            recordedHistory += "close"
        }
    }

    private fun play(step: Step, sink: CoreEventSink): Boolean = when (step) {
        is Step.Emit -> sink.emit(step.event)
        is Step.Pause -> !stoppedDuring(step.millis, sink).also { stopped -> if (!stopped) onPause(step.millis) }
        is Step.Fail -> throw CoreForeignException.Failed(step.failure)
        is Step.Hold -> true.also { runBlocking { step.gate.await() } }
    }

    /**
     * The core may ask the reply to stop before [Model.generate] started it, and [ReplyStop.start] then forgets that
     * request; the generation's own abort flag, which the core raises before it asks, still holds it.
     */
    private fun stoppedDuring(millis: Long, sink: CoreEventSink) = sink.isAborted() || reply.waitStopped(millis)

    /** Lets a [Step.Pause] end early when the core asks the reply to stop. */
    private class ReplyStop {
        @Volatile
        private var stopped = CompletableDeferred<Unit>()

        fun start() {
            stopped = CompletableDeferred()
        }

        fun stop() {
            stopped.complete(Unit)
        }

        fun waitStopped(millis: Long): Boolean =
            runBlocking { withTimeoutOrNull(millis) { stopped.await() } != null }
    }

    companion object {
        val ENGINE_ID = EngineId.LLAMA_CPP_CPU

        val DESCRIPTOR = CoreEngineDescriptor(
            id = ENGINE_ID.value,
            name = "Fake llama.cpp",
            kind = CoreEngineKind.LLAMA_CPP,
            formats = listOf(CoreModelFormat.GGUF),
            backends = listOf(CoreBackend.CPU),
        )

        val DEFAULT_MODEL_INFO = CoreModelInfo(
            contextSize = 4096,
            trainedContext = 4096,
            backend = CoreBackend.CPU,
            notes = emptyList(),
        )

        fun target(model: String = "model-1") = LoadTarget(
            ref = ModelRef.Installed(model),
            id = model,
            format = ModelFormat.GGUF,
            path = File("/models/$model.gguf"),
            contextSize = null,
            threads = null,
            backend = Backend.CPU,
            engine = ENGINE_ID,
        )
    }
}
