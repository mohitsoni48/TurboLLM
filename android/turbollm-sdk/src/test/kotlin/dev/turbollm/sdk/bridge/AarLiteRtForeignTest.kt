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
import dev.turbollm.sdk.internal.Logger
import dev.turbollm.sdk.testing.FakeLiteRt
import dev.turbollm.sdk.testing.assertIs
import dev.turbollm.sdk.testing.awaitInRealTime
import dev.turbollm.sdk.testing.settleInRealTime
import dev.turbollm.sdk.testing.within
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
    private val logged = CopyOnWriteArrayList<String>()

    @After
    fun closeEverything() {
        liteRt.closeGate?.countDown()
        runBlocking { cores.forEach { within("core shutdown") { it.shutdown() } } }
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
        val conversation = liteRt.conversations.single()
        awaitInRealTime { "close" in conversation.history }
        assertTrue(conversation.history.containsAll(listOf("cancel", "close")))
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
    fun unloadReturnsOnlyAfterTheAarModelIsClosed() = runBlocking<Unit> {
        val core = coreOver()
        loadModel(core)
        liteRt.closeGate = CountDownLatch(1)

        val unloading = async(Dispatchers.IO) { core.unload() }
        awaitClosing()
        settleInRealTime()

        assertFalse("the unload returned while the model was still open", unloading.isCompleted)
        assertEquals(0, liteRt.modelsClosed)
        openTheCloseGate()
        within("the unload") { unloading.await() }
        assertEquals(1, liteRt.modelsClosed)
    }

    @Test
    fun aModelThatFailsToCloseIsLoggedAndTheUnloadStillCompletes() = runBlocking<Unit> {
        val core = coreOver()
        loadModel(core)
        liteRt.closeFailure = IllegalStateException("native free failed")

        within("the unload") { core.unload() }

        val engineThread = liteRt.calls.first().thread
        awaitInRealTime { !engineThread.isAlive }
        assertTrue(logged.single().contains("native free failed"))
    }

    @Test
    fun aSecondLoadOpensOnlyAfterTheFirstModelIsClosed() = runBlocking<Unit> {
        val core = coreOver()
        loadModel(core)
        liteRt.closeGate = CountDownLatch(1)

        val second = async(Dispatchers.IO) { runLoad(core) }
        awaitClosing()
        settleInRealTime()

        assertEquals("the second model opened while the first was still open", 1, liteRt.opened.size)
        openTheCloseGate()
        within("the second load") { second.await() }
        val modelLifecycle = liteRt.calls.map { it.name }.filter { it == "open" || it == "closeModel" }
        assertEquals(listOf("open", "closeModel", "open"), modelLifecycle)
    }

    @Test
    fun aSuccessorCoreOpensOnlyAfterThePredecessorsModelIsClosed() = runBlocking<Unit> {
        val first = coreOver()
        loadModel(first)
        liteRt.closeGate = CountDownLatch(1)
        val shuttingDown = async(Dispatchers.IO) { first.shutdown() }
        awaitClosing()
        val successor = coreOver(predecessor = first)

        val loading = async(Dispatchers.IO) { runLoad(successor) }
        settleInRealTime()

        assertEquals("the successor opened a model while the predecessor's was open", 1, liteRt.opened.size)
        openTheCloseGate()
        within("the predecessor's shutdown") { shuttingDown.await() }
        within("the successor's load") { loading.await() }
        assertEquals(2, liteRt.opened.size)
    }

    @Test
    fun unloadEndsTheRunningReplyBeforeTheModelClosesOnTheLiteRtThread() = runBlocking<Unit> {
        liteRt.endlessReply = true
        val core = coreOver()
        loadModel(core)
        val generation = within { core.generate(REQUEST) }
        within { readUntilText(generation) }

        within("the unload") { core.unload() }

        val conversation = liteRt.conversations.single().history
        assertTrue("the reply was not cancelled: $conversation", "cancel" in conversation)
        val names = liteRt.calls.map { it.name }
        assertTrue(names.indexOf("cancel") < names.indexOf("closeModel"))
        val closingThread = liteRt.calls.single { it.name == "closeModel" }.thread
        assertEquals(liteRt.calls.first { it.name == "open" }.thread, closingThread)
        generation.close()
    }

    @Test
    fun aFailedOpenLeavesNoLiteRtThread() = runBlocking<Unit> {
        liteRt.gpuFailure = IllegalStateException("no OpenCL")
        liteRt.cpuFailure = IllegalStateException("no memory")
        val core = coreOver()
        val threadsBefore = liteRtThreads()

        repeat(FAILED_LOADS) { assertIs<CoreEngineException.Failed>(loadFailure(core, Backend.AUTO)) }

        awaitInRealTime { liteRtThreads() <= threadsBefore }
    }

    private fun liteRtThreads() = Thread.getAllStackTraces().keys.count { it.name == "turbollm-litert" && it.isAlive }

    private fun awaitClosing() = check(liteRt.closeStarted.await(GATE_SECONDS, TimeUnit.SECONDS)) { "no close began" }

    private fun openTheCloseGate() = liteRt.closeGate!!.countDown()

    private fun coreOver(unavailableReason: String? = null, predecessor: CoreEngines? = null): CoreEngines {
        val logger = Logger { logged += it }
        val backend = AarLiteRtForeign(liteRt, clock = liteRt.clock, logger = logger) { unavailableReason }
        val setup = EngineSetup.Foreign(listOf(AarLiteRtForeign.DESCRIPTOR), listOf(backend))
        val root = folder.newFolder()
        val core = setup.create(setup.configFor(root, root, maxQueuedRequests = 8), predecessor)
        return core.also { cores += it }
    }

    private suspend fun loadModel(core: CoreEngines, backend: Backend = Backend.CPU): CoreLoadedModel =
        within("the load") { runLoad(core, backend) }

    private suspend fun runLoad(core: CoreEngines, backend: Backend = Backend.CPU): CoreLoadedModel {
        val claim = core.claimLoad(targetOn(backend).toCore())
        try {
            return claim.run()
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
        const val GATE_SECONDS = 10L
        const val FAILED_LOADS = 20
        val REQUEST = CoreGenerateRequest(
            listOf(CoreChatMessage(CoreChatRole.USER, CoreMessageContent.Text("Hi"))),
            CoreGenerationParams(16, null, null, null, null, true, emptyMap()),
        )
    }
}
