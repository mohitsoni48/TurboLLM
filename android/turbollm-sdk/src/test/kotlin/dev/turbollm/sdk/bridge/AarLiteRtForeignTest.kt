package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreBackend
import dev.turbollm.core.CoreEngineEvent
import dev.turbollm.core.CoreEngineException
import dev.turbollm.core.CoreEngines
import dev.turbollm.core.CoreFailureCode
import dev.turbollm.core.CoreGenerateRequest
import dev.turbollm.core.CoreGeneration
import dev.turbollm.core.CoreGenerationParams
import dev.turbollm.core.CoreChatMessage
import dev.turbollm.core.CoreChatRole
import dev.turbollm.core.CoreMessageContent
import dev.turbollm.core.CoreEngineKind
import dev.turbollm.core.CoreLoadedModel
import dev.turbollm.sdk.Backend
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineKind
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.ModelRef
import dev.turbollm.sdk.api.TurboLLMException
import dev.turbollm.sdk.engine.litert.LiteRtChunk
import dev.turbollm.sdk.testing.FakeLiteRt
import dev.turbollm.sdk.testing.assertIs
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The AAR LiteRT engine behind the real Rust manager, over [FakeLiteRt] (T31, P-14). */
class AarLiteRtForeignTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val liteRt = FakeLiteRt()
    private val cores = mutableListOf<CoreEngines>()

    @After
    fun closeEverything() {
        runBlocking { cores.forEach { within { it.shutdown() } } }
        cores.forEach { it.close() }
    }

    @Test
    fun streamsReasoningThenTextThenDone() = runBlocking<Unit> {
        liteRt.chunks = listOf(LiteRtChunk(thought = "Hmm."), LiteRtChunk(text = "Hello"))
        val core = coreOver(unavailableReason = null)
        loadModel(core)

        val events = within { collect(core.generate(REQUEST)) }

        assertEquals(
            listOf(
                CoreEngineEvent.Prefilled(promptTokens = 10, promptMs = 0.0),
                CoreEngineEvent.Reasoning("Hmm."),
                CoreEngineEvent.Text("Hello"),
            ),
            events.dropLast(1),
        )
        val done = assertIs<CoreEngineEvent.Done>(events.last())
        assertEquals(5, done.completionTokens)
    }

    @Test
    fun abortMidStreamEndsTheReplyAsCancelledAndStopsTheConversation() = runBlocking<Unit> {
        liteRt.endlessReply = true
        val core = coreOver()
        loadModel(core)
        val generation = within { core.generate(REQUEST) }

        within { readUntilText(generation) }
        generation.cancel()
        val ending = within { runCatching { generation.next() }.exceptionOrNull() }

        val failure = assertIs<CoreEngineException.Failed>(ending)
        assertEquals(CoreFailureCode.CANCELLED, failure.failure.code)
        assertTrue(liteRt.conversations.single().history.containsAll(listOf("cancel", "close")))
        generation.close()
    }

    @Test
    fun gpuUnavailableNoteSurvivesTheRustManager() = runBlocking<Unit> {
        liteRt.gpuFailure = IllegalStateException("no OpenCL")
        val core = coreOver()

        val loaded = loadModel(core, Backend.AUTO)

        assertEquals(CoreBackend.CPU, loaded.backend)
        assertEquals(listOf("GPU unavailable: no OpenCL"), loaded.notes)
    }

    @Test
    fun engineUnavailableMapsWithTheLiteRtEngineId() = runBlocking<Unit> {
        liteRt.gpuFailure = TurboLLMException.EngineUnavailable(EngineKind.LITERT_LM, "No LiteRT here.")
        val core = coreOver()

        val failure = assertIs<CoreEngineException.Failed>(loadFailure(core, Backend.GPU)).failure

        assertEquals(CoreFailureCode.ENGINE_UNAVAILABLE, failure.code)
        assertEquals("litert-lm", failure.engineId)
        assertEquals(CoreEngineKind.LITERT_LM, failure.engineKind)
        assertEquals("No LiteRT here.", failure.detail)
    }

    @Test
    fun aReplyFailureIsAnEngineFailure() = runBlocking<Unit> {
        liteRt.replyFailure = IllegalStateException("decoder died")
        val core = coreOver()
        loadModel(core)

        val ending = within { runCatching { collect(core.generate(REQUEST)) }.exceptionOrNull() }

        val failure = assertIs<CoreEngineException.Failed>(ending).failure
        assertEquals(CoreFailureCode.ENGINE_FAILURE, failure.code)
        assertTrue(failure.detail.contains("decoder died"))
    }

    @Test
    fun theProbeReasonShowsInTheEngineList() {
        val core = coreOver(unavailableReason = "no ABI")

        val info = core.list().single { it.descriptor.id == "litert-lm" }

        assertEquals("no ABI", info.unavailableReason)
    }

    @Test
    fun unloadReleasesTheAarModel() = runBlocking<Unit> {
        val core = coreOver()
        loadModel(core)

        within { core.unload() }

        assertEquals(1, liteRt.modelsClosed)
    }

    private fun coreOver(unavailableReason: String? = null): CoreEngines {
        val backend = AarLiteRtForeign(liteRt, defaultThreads = { 2 }, clock = liteRt.clock) { unavailableReason }
        val setup = EngineSetup.Foreign(listOf(AarLiteRtForeign.DESCRIPTOR), listOf(backend))
        val root = folder.newFolder()
        val core = setup.create(setup.configFor(root, root, maxQueuedRequests = 8), predecessor = null)
        return core.also { cores += it }
    }

    private suspend fun loadModel(core: CoreEngines, backend: Backend = Backend.CPU): CoreLoadedModel {
        val claim = core.claimLoad(targetOn(backend).toCore())
        try {
            return within { claim.run() }
        } finally {
            claim.abandon()
            claim.close()
        }
    }

    private suspend fun loadFailure(core: CoreEngines, backend: Backend): Throwable? =
        runCatching { loadModel(core, backend) }.exceptionOrNull()

    private suspend fun collect(generation: CoreGeneration): List<CoreEngineEvent> {
        val events = mutableListOf<CoreEngineEvent>()
        try {
            while (true) events += generation.next() ?: break
        } finally {
            generation.close()
        }
        return events
    }

    private suspend fun readUntilText(generation: CoreGeneration) {
        while (generation.next() !is CoreEngineEvent.Text) continue
    }

    private suspend fun <T> within(block: suspend () -> T): T = withTimeout(LIMIT_MS) { block() }

    private fun targetOn(backend: Backend) = LoadTarget(
        ref = ModelRef.Installed("gemma"),
        id = "gemma",
        format = ModelFormat.LITERTLM,
        path = File("/models/gemma.litertlm"),
        contextSize = null,
        threads = null,
        backend = backend,
        engine = EngineId.LITERT_LM,
    )

    private companion object {
        const val LIMIT_MS = 15_000L
        val REQUEST = CoreGenerateRequest(
            listOf(CoreChatMessage(CoreChatRole.USER, CoreMessageContent.Text("Hi"))),
            CoreGenerationParams(16, null, null, null, null, true, emptyMap()),
        )
    }
}
