package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreEngineEvent
import dev.turbollm.core.CoreEngineState
import dev.turbollm.core.CoreEngines
import dev.turbollm.core.CoreGenerateRequest
import dev.turbollm.core.CoreFailure
import dev.turbollm.core.CoreFailureCode
import dev.turbollm.core.CoreFinishReason
import dev.turbollm.core.CoreGenerationParams
import dev.turbollm.sdk.EngineAvailability
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineState
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.ModelRef
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.ChatRole
import dev.turbollm.sdk.api.MessageContent
import dev.turbollm.sdk.api.TurboLLMException
import dev.turbollm.sdk.testing.FakeBackend
import dev.turbollm.sdk.testing.FakeBackend.Step
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import dev.turbollm.sdk.testing.assertIs
import dev.turbollm.sdk.testing.consumeLoadRecord
import dev.turbollm.sdk.testing.awaitInRealTime
import dev.turbollm.sdk.testing.within
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue

/**
 * The bridge over the real Rust manager with Kotlin fakes (P-14). Every wait is bounded in real time, because
 * the virtual clock of runTest would fire a timeout the moment a test waits on Rust.
 */
class EngineBridgeTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val cores = mutableListOf<CoreEngines>()

    @After
    fun closeEverything() {
        runBlocking { cores.forEach { within("core shutdown") { it.shutdown() } } }
        scope.cancel()
        cores.forEach { it.close() }
    }

    @Test
    fun stateIsLoadingRightAfterClaim() = runBlocking<Unit> {
        val bridge = bridgeOver(FakeBackend())

        val claim = bridge.claim(FakeBackend.target())

        try {
            assertEquals(EngineState.Loading(ModelRef.Installed("model-1")), bridge.state.value)
        } finally {
            claim.abandon()
            claim.close()
        }
    }

    @Test
    fun aBackgroundLoadInACancelledScopeStillReleasesTheClaim() = runBlocking<Unit> {
        val root = folder.newFolder()
        val bridge = bridgeOver(FakeBackend(), root = root)
        val cancelledScope = CoroutineScope(Job().apply { cancel() })

        bridge.loadInBackground(FakeBackend.target(), cancelledScope)

        awaitInRealTime { bridge.state.value !is EngineState.Loading }
        assertNull(consumeLoadRecord(root))
        val reloaded = within { bridge.load(FakeBackend.target()) }
        assertEquals("model-1", reloaded.id)
    }

    @Test
    fun loadPublishesReadyAndUnloadPublishesIdle() = runBlocking<Unit> {
        val bridge = bridgeOver(FakeBackend())

        val model = within { bridge.load(FakeBackend.target()) }
        val ready = assertIs<EngineState.Ready>(bridge.state.value)
        within { bridge.unload() }

        assertEquals(model, ready.model)
        assertEquals(FakeBackend.ENGINE_ID, model.engineId)
        assertEquals(EngineState.Idle, bridge.state.value)
    }

    @Test
    fun aBackgroundFailureLandsInStateAndIsNotThrown() = runBlocking<Unit> {
        val failing = FakeBackend(loadFailure = failure(CoreFailureCode.MODEL_LOAD_FAILED, "bad weights"))
        val bridge = bridgeOver(failing)

        val job = bridge.loadInBackground(FakeBackend.target(), scope)
        within { job.join() }

        assertFalse(job.isCancelled)
        val published = assertIs<EngineState.Failed>(within { bridge.state.first { it is EngineState.Failed } })
        assertEquals(ModelRef.Installed("model-1"), published.model)
        assertIs<TurboLLMException.ModelLoadFailed>(published.error)
        assertEquals("bad weights", published.error.message)
    }

    @Test
    fun aSecondLoadWhileOneRunsIsRefusedAtOnce() = runBlocking<Unit> {
        val gate = CompletableDeferred<Unit>()
        val bridge = bridgeOver(FakeBackend(loadGate = gate))
        val running = bridge.loadInBackground(FakeBackend.target(), scope)

        val refusal = runCatching { bridge.claim(FakeBackend.target("other")) }.exceptionOrNull()

        gate.complete(Unit)
        within { running.join() }
        assertIs<TurboLLMException.LoadInProgress>(refusal)
    }

    @Test
    fun generateEmitsStartedThenTheEnginesEventsThroughDone() = runBlocking<Unit> {
        val bridge = bridgeOver(FakeBackend(script = HELLO))
        within { bridge.load(FakeBackend.target()) }

        val events = within { bridge.generate(MESSAGES, PARAMS).toList() }

        assertEquals(GenerationEvent.Started, events.first())
        assertEquals(HELLO.map { GenerationEvent.Engine((it as Step.Emit).event) }, events.drop(1))
    }

    @Test
    fun collectorCancellationCallsTheFakesRequestAbort() = runBlocking<Unit> {
        val backend = FakeBackend(script = HOLD_AFTER_FIRST_TEXT)
        val bridge = bridgeOver(backend)
        within { bridge.load(FakeBackend.target()) }

        val collector = collectUntilFirstText(bridge)
        collector.cancel()

        within(limitMillis = ABORT_LIMIT_MS) { backend.abortRequests.receive() }
    }

    @Test
    fun statusReadsTheCoresCurrentOccupancy() = runBlocking<Unit> {
        val backend = FakeBackend(script = HOLD_AFTER_FIRST_TEXT)
        val core = coreOver(backend)
        val bridgeWithoutAFollower = EngineBridge(core, CoroutineScope(StandardTestDispatcher()))
        within { bridgeWithoutAFollower.load(FakeBackend.target()) }
        val request = CoreGenerateRequest(MESSAGES.map(ChatMessage::toCore), PARAMS)
        val running = within { core.generate(request) }
        val queuedBehindIt = async(Dispatchers.IO) { core.generate(request) }
        awaitInRealTime { occupancyOf(core) == (true to 1) }

        assertTrue(bridgeWithoutAFollower.busy)
        assertEquals(1, bridgeWithoutAFollower.queued)
        val status = bridgeWithoutAFollower.status()
        assertEquals(true to 1, status.busy to status.queued)
        queuedBehindIt.cancel()
        running.close()
    }

    @Test
    fun busyIsTrueWhileTheFakeGeneratesAndFalseAfterwards() = runBlocking<Unit> {
        val bridge = bridgeOver(FakeBackend(script = HOLD_AFTER_FIRST_TEXT))
        within { bridge.load(FakeBackend.target()) }

        val collector = collectUntilFirstText(bridge)
        within { bridge.state.first { it is EngineState.Ready && it.busy } }
        assertTrue(bridge.busy)

        collector.cancel()
        within { bridge.state.first { it is EngineState.Ready && !it.busy } }
        assertFalse(bridge.busy)
    }

    @Test
    fun enginesListsTheFakeAndResolveNamesIt() = runBlocking<Unit> {
        val bridge = bridgeOver(FakeBackend())

        val listed = bridge.engines().single()

        assertEquals(FakeBackend.ENGINE_ID, listed.id)
        assertEquals(EngineAvailability.Available, listed.availability)
        assertEquals(FakeBackend.ENGINE_ID, bridge.resolve(ModelFormat.GGUF, null))
        assertEquals(FakeBackend.ENGINE_ID, bridge.resolve(ModelFormat.GGUF, FakeBackend.ENGINE_ID))
    }

    @Test
    fun resolveRefusesAnUnknownEngineAsAnInvalidRequest() = runBlocking<Unit> {
        val bridge = bridgeOver(FakeBackend())

        val refusal = runCatching { bridge.resolve(ModelFormat.GGUF, EngineId("nope")) }.exceptionOrNull()

        val invalid = assertIs<TurboLLMException.InvalidRequest>(refusal)
        assertEquals(TurboLLMException.InvalidRequest.Reason.UNKNOWN_ENGINE.code, invalid.code)
    }

    @Test
    fun aSuccessorOfAShutDownBridgeWaitsForClosedBeforeItsLoadRuns() = runBlocking<Unit> {
        val first = bridgeOver(FakeBackend())
        within { first.load(FakeBackend.target()) }
        val successor = bridgeOver(FakeBackend(), predecessor = first.core)

        val loading = successor.loadInBackground(FakeBackend.target("next"), scope)
        val readyTooSoon = withTimeoutOrNull(WAIT_FOR_PREDECESSOR_MS) {
            successor.state.first { it is EngineState.Ready }
        }
        assertNull(readyTooSoon)
        within { first.shutdown() }

        within { loading.join() }
        assertIs<EngineState.Ready>(successor.state.value)
        assertEquals(EngineState.Idle, first.state.value)
    }

    // The snapshot follower calls core.nextSnapshot in a loop. When shutdown only asked it to cancel, a caller that
    // closed the core next could have it call into the destroyed core ("object has already been destroyed"), an
    // uncaught failure that kotlinx-coroutines-test then reported in whichever runTest ran next (CI, 2026-12-17).
    @Test
    fun shutdownReturnsOnlyOnceTheSnapshotFollowerHasStoppedSoTheCoreCanBeClosed() = runBlocking<Unit> {
        val bridge = bridgeOver(FakeBackend())

        within { bridge.shutdown() }

        assertTrue("the snapshot follower still runs", scope.coroutineContext.job.children.all { it.isCompleted })
    }

    private fun bridgeOver(backend: FakeBackend, predecessor: CoreEngines? = null, root: File = folder.newFolder()) =
        EngineBridge(coreOver(backend, predecessor, root), scope)

    private fun coreOver(backend: FakeBackend, predecessor: CoreEngines? = null, root: File = folder.newFolder()): CoreEngines {
        val setup = backend.asSetup()
        return setup.create(setup.configFor(root, root, maxQueuedRequests = 8), predecessor).also { cores += it }
    }

    private fun occupancyOf(core: CoreEngines): Pair<Boolean, Int>? =
        (core.snapshot().state as? CoreEngineState.Ready)?.let { it.busy to it.queued }

    private suspend fun collectUntilFirstText(bridge: EngineBridge): Job {
        val firstText = CompletableDeferred<Unit>()
        val collector = scope.launch {
            bridge.generate(MESSAGES, PARAMS).collect { event ->
                if (event is GenerationEvent.Engine && event.event is CoreEngineEvent.Text) firstText.complete(Unit)
            }
        }
        within { firstText.await() }
        return collector
    }

    private fun failure(code: CoreFailureCode, detail: String) = CoreFailure(code, detail, null, null, null, null)

    private companion object {
        const val ABORT_LIMIT_MS = 1_000L
        const val WAIT_FOR_PREDECESSOR_MS = 400L
        val MESSAGES = listOf(ChatMessage(ChatRole.USER, MessageContent.Text("Hi")))
        val PARAMS = CoreGenerationParams(16, 0f, null, null, 1L, false, emptyMap())

        val HELLO = listOf(
            Step.Emit(CoreEngineEvent.Prefilled(promptTokens = 3, promptMs = 1.0)),
            Step.Emit(CoreEngineEvent.Text("Hello")),
            Step.Emit(CoreEngineEvent.Done(CoreFinishReason.STOP, 3, 1, 1.0, 1.0)),
        )

        val HOLD_AFTER_FIRST_TEXT = listOf(
            Step.Emit(CoreEngineEvent.Prefilled(promptTokens = 3, promptMs = 1.0)),
            Step.Emit(CoreEngineEvent.Text("Hello")),
            Step.Pause(60_000),
        )
    }
}