package dev.turbollm.sdk

import dev.turbollm.core.CoreEngineEvent
import dev.turbollm.core.CoreFinishReason
import dev.turbollm.sdk.api.ChatCompletionRequest
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.ChatRole
import dev.turbollm.sdk.api.MessageContent
import dev.turbollm.sdk.api.TurboLLMException
import dev.turbollm.sdk.internal.Clock
import dev.turbollm.sdk.internal.DebugFaults
import dev.turbollm.sdk.internal.Logger
import dev.turbollm.sdk.models.HttpFetcher
import dev.turbollm.sdk.models.HttpResponse
import dev.turbollm.sdk.server.HttpTransport
import dev.turbollm.sdk.testing.FakeBackend
import dev.turbollm.sdk.testing.FakeBackend.Step
import dev.turbollm.sdk.testing.TestEngines
import dev.turbollm.sdk.testing.awaitInRealTime
import dev.turbollm.sdk.testing.consumeLoadRecord
import dev.turbollm.sdk.testing.leaveLoadRecord
import dev.turbollm.sdk.testing.settleInRealTime
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.Application
import io.ktor.server.testing.testApplication
import java.io.File
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val MODEL_ID = "m"
private const val ONE_MIB = 1 shl 20

/** The port a [RecordingTransport] reports as bound. Nothing binds it. */
private const val PRETEND_BOUND_PORT = 6997

@OptIn(ExperimentalCoroutinesApi::class)
class TurboLLMFacadeTest {

    @get:Rule
    val folder = TemporaryFolder()

    private val transport = RecordingTransport()
    private val fakes = TestEngines().also { it.both = FakeBackend(listOf(Step.Emit(CoreEngineEvent.Text("hi")), done())) }
    private var engine: FakeBackend by fakes::both
    private val enginesCreated get() = fakes.enginesCreated

    private val config: TurboLLMConfig get() = TurboLLMConfig(modelRoot = folder.root)
    private var scheduler: TestCoroutineScheduler? = null

    /**
     * Lets the closed core's unload finish on this test's scheduler, as a live dispatcher would: the next test's
     * core waits for it before any load.
     */
    /** Load gates a test opens: a failing test must not leave a load blocked, or every later core waits on it. */
    private val gates = mutableListOf<CompletableDeferred<Unit>>()

    private fun gate() = CompletableDeferred<Unit>().also { gates += it }

    @After
    fun closeTheLiveCore() {
        gates.forEach { it.complete(Unit) }
        TurboLLM.currentOrNull()?.close()
        scheduler?.advanceUntilIdle()
    }

    @Test
    fun anEqualConfigGetsTheSameInstance() = runTest {
        val first = create()

        assertSame(first, create(config.copy()))
        assertSame(first, TurboLLM.currentOrNull())
    }

    @Test
    fun aConfigThatDiffersFromTheLiveOneIsRefused() = runTest {
        create()

        assertThrows(IllegalStateException::class.java) { create(config.copy(modelRoot = folder.newFolder())) }
    }

    @Test
    fun creatingTheCoreLoadsNothingAndWritesNothing() = runTest {
        create()
        runCurrent()

        assertEquals(0, enginesCreated)
        assertEquals(emptyList<String>(), folder.root.list()!!.toList())
        assertEquals(EngineState.Idle, TurboLLM.currentOrNull()!!.state.value)
    }

    @Test
    fun closeStopsTheServer() = runTest {
        val core = create()
        core.startServer()

        core.close()

        assertTrue(transport.stopped)
        assertNull(core.server.value)
    }

    @Test
    fun closeUnloadsTheModel() = runTest {
        val core = loadedCore()

        core.close()
        advanceUntilIdle()
        awaitInRealTime { engine.closed }

        assertEquals(1, engine.unloads)
        assertTrue(engine.closed)
    }

    /** runCurrent, not advanceUntilIdle: a download left running ticks its speed forever in virtual time. */
    @Test
    fun closePausesTheRunningDownloads() = runTest {
        val core = create(fetcher = NeverAnsweringFetcher())
        core.models.download("owner/repo", "model.gguf")
        runCurrent()
        assertEquals(DownloadState.RUNNING, core.models.downloads.value.single().state)

        core.close()
        runCurrent()

        assertEquals(DownloadState.PAUSED, core.models.downloads.value.single().state)
    }

    @Test
    fun aClosedCoreIsReplacedByAFreshOne() = runTest {
        val closed = create()
        closed.close()

        assertNull(TurboLLM.currentOrNull())
        assertNotSame(closed, create())
    }

    @Test
    fun chatStreamRunsNothingUntilItIsCollected() = runTest {
        val core = loadedCore()

        val stream = core.chatStream(request())
        advanceUntilIdle()
        assertTrue(engine.generations.isEmpty())

        val chunks = stream.toList()
        assertEquals(1, engine.generations.size)
        assertTrue(chunks.isNotEmpty())
    }

    @Test
    fun startingTheServerTwiceReturnsTheSameHandle() = runTest {
        val core = create()

        val first = core.startServer()
        val second = core.startServer()

        assertSame(first, second)
        assertEquals(1, transport.starts)
        assertEquals(first, core.server.value)
    }

    @Test
    fun theServerServesTheControlAndOpenAiRoutes() = runTest {
        val token = create().startServer(ServerOptions(token = "facade-token")).token

        testApplication {
            application(transport.module)
            val status = client.get("/sdk/v1/status") { addressedWith(token) }
            val models = client.get("/v1/models") { addressedWith(token) }

            assertEquals(HttpStatusCode.OK, status.status)
            assertTrue(status.bodyAsText(), "\"idle\"" in status.bodyAsText())
            assertEquals(HttpStatusCode.OK, models.status)
        }
    }

    @Test
    fun anInterruptedLoadIsReportedOnceByTheNextCore() = runTest {
        val model = gguf("$MODEL_ID.gguf")
        leaveLoadRecord(folder.root, model)

        val first = create()
        assertEquals(model.absolutePath, first.interruptedLoad)
        first.close()

        assertNull(create().interruptedLoad)
    }

    @Test
    fun noInterruptedLoadWhenTheLastLoadFinished() = runTest {
        assertNull(create().interruptedLoad)
    }

    /**
     * C-6: close() returns before its unload ends. The next core must neither read the closing core's live
     * sentinel as a crash nor load its own model while the closing core's model is still resident.
     */
    @Test
    fun aCoreCreatedWhileTheClosedOneStillLoadsWaitsForItsUnloadAndReportsNoInterruptedLoad() =
        runTest(timeout = 10.seconds) {
            val closingLoad = gate()
            val closingEngine = FakeBackend(listOf(done()), loadGate = closingLoad)
            val nextEngine = FakeBackend(listOf(done()), loadGate = gate())
            gguf("x.gguf")
            val y = gguf("y.gguf")
            engine = closingEngine
            val closing = create()
            backgroundScope.launch { closing.load(ModelRef.Installed("x")) }
            closing.state.first { it is EngineState.Loading }
            runCurrent()
            awaitInRealTime { closingEngine.loads.isNotEmpty() }

            closing.close()
            engine = nextEngine
            val next = create()
            backgroundScope.launch { next.load(ModelRef.Installed("y")) }
            next.state.first { it is EngineState.Loading }
            runCurrent()
            settleInRealTime()

            assertNull(next.interruptedLoad)
            assertTrue("the next load began while the closed model was resident", nextEngine.loads.isEmpty())
            closingLoad.complete(Unit)
            runCurrent()
            awaitInRealTime { nextEngine.loads.isNotEmpty() }
            assertEquals(listOf("load", "close"), closingEngine.history)
            assertEquals(1, nextEngine.loads.size)
            assertEquals(y.canonicalPath, consumeLoadRecord(folder.root))
        }

    @Test
    fun aCoreClosedBeforeItLoadsStillPassesTheEarlierUnloadOnToTheNextCore() = runTest(timeout = 10.seconds) {
        val firstLoad = gate()
        val firstEngine = FakeBackend(listOf(done()), loadGate = firstLoad)
        val thirdEngine = FakeBackend(listOf(done()))
        gguf("x.gguf")
        gguf("y.gguf")
        engine = firstEngine
        val first = create()
        backgroundScope.launch { first.load(ModelRef.Installed("x")) }
        first.state.first { it is EngineState.Loading }
        runCurrent()
        awaitInRealTime { firstEngine.loads.isNotEmpty() }

        first.close()
        create().close()
        engine = thirdEngine
        val third = create()
        backgroundScope.launch { third.load(ModelRef.Installed("y")) }
        third.state.first { it is EngineState.Loading }
        runCurrent()
        settleInRealTime()

        assertTrue("the third load began while the first model was resident", thirdEngine.loads.isEmpty())
        firstLoad.complete(Unit)
        runCurrent()
        awaitInRealTime { thirdEngine.loads.isNotEmpty() }
        assertEquals(1, thirdEngine.loads.size)
    }

    /** G-9: a Quit kills the process mid-load, so the load's own cleanup never runs. The next process must see it. */
    @Test
    fun aLoadTheProcessEndsDuringIsLeftForTheNextProcessAsInterrupted() = runTest(timeout = 10.seconds) {
        val loadEnds = gate()
        engine = FakeBackend(listOf(done()), loadGate = loadEnds)
        val model = gguf("$MODEL_ID.gguf")
        val core = create()

        backgroundScope.launch { core.load(ModelRef.Installed(MODEL_ID)) }
        core.state.first { it is EngineState.Loading }
        runCurrent()
        awaitInRealTime { engine.loads.isNotEmpty() }

        assertEquals(model.canonicalPath, consumeLoadRecord(folder.root))
        loadEnds.complete(Unit)
    }

    @Test
    fun stateShowsAGenerationInFlightAsBusyAndAWaitingOneAsQueued() = runTest {
        engine = FakeBackend(listOf(Step.Pause(60_000), done()))
        val core = loadedCore()

        val first = backgroundScope.launch { core.chat(request()) }
        val second = backgroundScope.launch { core.chat(request()) }
        runCurrent()
        awaitOccupancy(core, true to 1)
        assertEquals(true to 1, core.state.value.occupancy())

        first.cancel()
        second.cancel()
        runCurrent()
        awaitOccupancy(core, false to 0)
        assertEquals(false to 0, core.state.value.occupancy())
    }

    @Test
    fun enginesListsTheCatalogInPreferenceOrderWithEachEnginesAvailability() = runTest {
        val core = create(liteRtLmProbe = { "No LiteRT-LM here." })

        val engines = core.engines()

        assertEquals(listOf(EngineId.LLAMA_CPP_CPU, EngineId.LITERT_LM), engines.map { it.id })
        assertEquals(
            listOf(EngineAvailability.Available, EngineAvailability.Unavailable("No LiteRT-LM here.")),
            engines.map { it.availability },
        )
    }

    @Test
    fun aServerDisabledForTestingFailsToStartAndBindsNothing() = runTest {
        val core = create(debugFaults = DebugFaults(unavailable = emptySet(), noServer = true))

        val failure = runCatching { core.startServer() }.exceptionOrNull()

        val expected = "The SDK server is disabled for testing (debug build)."
        assertEquals(expected, (failure as IllegalStateException).message)
        assertEquals(0, transport.starts)
        assertNull(core.server.value)
    }

    @Test
    fun stateShowsTheModelFreeAgainOnceItsOnlyGenerationEnds() = runTest {
        engine = FakeBackend(listOf(Step.Pause(1_000), done()))
        val core = loadedCore()

        backgroundScope.launch { core.chat(request()) }
        runCurrent()
        awaitOccupancy(core, true to 0)
        assertEquals(true to 0, core.state.value.occupancy())

        awaitOccupancy(core, false to 0)
        assertEquals(false to 0, core.state.value.occupancy())
    }

    @Test
    fun aLoadPinnedToAnEngineThatCannotReadTheModelIsRefusedBeforeAnyEngineIsCreated() = runTest {
        gguf("$MODEL_ID.gguf")
        val core = create()

        val refusal = runCatching {
            core.load(ModelRef.Installed(MODEL_ID), LoadOptions(engine = EngineId.LITERT_LM))
        }.exceptionOrNull()

        assertEquals("engine_format_mismatch", (refusal as TurboLLMException.InvalidRequest).code)
        assertEquals(0, enginesCreated)
        assertEquals(EngineState.Idle, core.state.value)
    }

    @Test
    fun aLoadPinnedToTheEngineThatReadsTheModelNamesIt() = runTest {
        gguf("$MODEL_ID.gguf")

        val loaded = create().load(ModelRef.Installed(MODEL_ID), LoadOptions(engine = EngineId.LLAMA_CPP_CPU))

        assertEquals(EngineId.LLAMA_CPP_CPU, loaded.engineId)
    }

    private suspend fun TestScope.loadedCore(): TurboLLM {
        gguf("$MODEL_ID.gguf")
        return create().also { it.load(ModelRef.Installed(MODEL_ID)) }
    }

    private fun TestScope.create(
        config: TurboLLMConfig = this@TurboLLMFacadeTest.config,
        fetcher: HttpFetcher = NeverAnsweringFetcher(),
        liteRtLmProbe: () -> String? = { null },
        debugFaults: DebugFaults = DebugFaults.NONE,
    ): TurboLLM {
        scheduler = testScheduler
        val dispatcher = StandardTestDispatcher(testScheduler)
        fakes.liteRtLmProbe = liteRtLmProbe
        val dependencies = TurboLLMDependencies(
            engines = fakes.asSetup(),
            fetcher = fetcher,
            transport = transport,
            logger = Logger {},
            clock = Clock { testScheduler.currentTime },
            coreDispatcher = dispatcher,
            ioDispatcher = dispatcher,
            freeBytes = { Long.MAX_VALUE },
            defaultCacheDir = File(folder.root, ".cache"),
            debugFaults = debugFaults,
        )
        return TurboLLM.createForTest(config, dependencies)
    }

    private fun io.ktor.client.request.HttpRequestBuilder.addressedWith(token: String) {
        header(HttpHeaders.Host, "127.0.0.1:$PRETEND_BOUND_PORT")
        header(HttpHeaders.Authorization, "Bearer $token")
    }

    private fun gguf(relative: String): File {
        val file = File(folder.root, relative)
        file.outputStream().use { out ->
            out.write("GGUF".toByteArray(Charsets.US_ASCII))
            out.write(ByteArray(ONE_MIB))
        }
        return file
    }

    private fun request() = ChatCompletionRequest(
        model = MODEL_ID,
        messages = listOf(ChatMessage(ChatRole.USER, MessageContent.Text("hi"))),
    )

    private fun done() = Step.Emit(CoreEngineEvent.Done(CoreFinishReason.STOP, 1, 1, 1.0, 1.0))

    private suspend fun awaitOccupancy(core: TurboLLM, expected: Pair<Boolean, Int>) = awaitInRealTime {
        (core.state.value as? EngineState.Ready)?.let { it.busy to it.queued } == expected
    }

    private fun EngineState.occupancy(): Pair<Boolean, Int> {
        val ready = this as EngineState.Ready
        return ready.busy to ready.queued
    }

    /** Holds every request open until it is cancelled, so a download stays RUNNING. */
    private class NeverAnsweringFetcher : HttpFetcher {
        override suspend fun get(url: String, headers: Map<String, String>): HttpResponse = awaitCancellation()
    }

    private class RecordingTransport : HttpTransport {
        var starts = 0
        var stopped = false
        var module: Application.() -> Unit = {}

        override suspend fun start(port: Int, module: Application.() -> Unit): Int {
            starts++
            this.module = module
            return PRETEND_BOUND_PORT
        }

        override fun stop() {
            stopped = true
        }
    }
}
