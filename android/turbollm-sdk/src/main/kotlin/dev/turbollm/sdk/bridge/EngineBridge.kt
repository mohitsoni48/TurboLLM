package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreEngineSnapshot
import dev.turbollm.core.CoreEngineState
import dev.turbollm.core.CoreEngines
import dev.turbollm.core.CoreGenerateRequest
import dev.turbollm.core.CoreGenerationParams
import dev.turbollm.core.CoreLoadClaim
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineInfo
import dev.turbollm.sdk.EngineState
import dev.turbollm.sdk.LoadedModel
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.TurboLLMException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.DelicateCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch

/**
 * The SDK's one seam to the Rust manager (ADR-481). It owns no lifecycle rule: loads, unloads, the generation gate
 * and the journal live in [core]. It keeps [state] current from the core's snapshots, and maps what the core
 * throws to the SDK's exceptions. Every [CoreLoadClaim] and generation it opens is released in a `finally`.
 */
internal class EngineBridge(val core: CoreEngines, scope: CoroutineScope) : EngineGateway {
    private val published: MutableStateFlow<EngineState>
    private val snapshotLock = Any()

    @Volatile
    private var revision: Long

    private val snapshotFollower: Job

    init {
        val first = core.snapshot()
        revision = first.revision
        published = MutableStateFlow(first.state.toPublic())
        snapshotFollower = scope.launch { followSnapshots() }
    }

    override val state: StateFlow<EngineState> = published.asStateFlow()

    override val busy: Boolean get() = status().busy

    override val queued: Int get() = status().queued

    /** Reads the core's current snapshot, not [state]: a request queued inside the core is not published yet. */
    override fun status(): GatewayStatus {
        val snapshot = core.snapshot()
        show(snapshot)
        val occupancy = snapshot.state.occupancy()
        return GatewayStatus(snapshot.state.toPublic(), occupancy.busy, occupancy.queued)
    }

    /** Takes the lifecycle at once, so [state] already reads Loading and a concurrent load is refused. */
    fun claim(target: LoadTarget): CoreLoadClaim {
        val claim = mappingCoreFailures { core.claimLoad(target.toCore()) }
        showLatestSnapshot()
        return claim
    }

    override suspend fun load(target: LoadTarget): LoadedModel = runClaimed(claim(target))

    /**
     * Claims before returning, then runs the load in [scope]. It starts even in a cancelled [scope], so the claim
     * it holds is always released. The outcome is published in [state]; a failure is never thrown into [scope].
     */
    @OptIn(DelicateCoroutinesApi::class)
    override fun loadInBackground(target: LoadTarget, scope: CoroutineScope): Job {
        val claim = claim(target)
        return scope.launch(start = CoroutineStart.ATOMIC) {
            try {
                runClaimed(claim)
            } catch (_: TurboLLMException) {
                // Already published as Failed; a background load has no caller left to throw to.
            } catch (_: IllegalStateException) {
                // The core was closed under the load.
            }
        }
    }

    override suspend fun unload() {
        mappingCoreFailures { core.unload() }
        showLatestSnapshot()
    }

    /** Cold: nothing starts until it is collected. Cancelling the collector cancels the generation. */
    override fun generate(messages: List<ChatMessage>, params: CoreGenerationParams): Flow<GenerationEvent> = flow {
        val request = CoreGenerateRequest(messages.map(ChatMessage::toCore), params)
        val generation = mappingCoreFailures { core.generate(request) }
        try {
            showLatestSnapshot()
            emit(GenerationEvent.Started)
            while (true) {
                val event = mappingCoreFailures { generation.next() } ?: break
                emit(GenerationEvent.Engine(event))
            }
        } finally {
            // A no-op once the reply has ended; it stops the engine when the collector left early.
            generation.cancel()
            generation.close()
            showLatestSnapshot()
        }
    }

    override fun engines(): List<EngineInfo> = core.list().map { it.toPublic() }

    override fun resolve(format: ModelFormat, requested: EngineId?): EngineId =
        EngineId(mappingCoreFailures { core.resolve(format.toCore(), requested?.value) })

    /** Unloads and closes the core; a core waiting on this one as its predecessor then continues. Returns once the
     *  snapshot follower has stopped, so nothing of the bridge calls into the core after it: the caller may close it. */
    override suspend fun shutdown() {
        core.shutdown()
        showLatestSnapshot()
        snapshotFollower.cancelAndJoin()
    }

    private suspend fun runClaimed(claim: CoreLoadClaim): LoadedModel =
        try {
            mappingCoreFailures { claim.run() }.toPublic()
        } finally {
            claim.abandon()
            claim.close()
            showLatestSnapshot()
        }

    private suspend fun followSnapshots() {
        do {
            val next = core.nextSnapshot(revision)
            show(next)
        } while (next.state !is CoreEngineState.Closed)
    }

    private fun showLatestSnapshot() = show(core.snapshot())

    private fun show(snapshot: CoreEngineSnapshot) = synchronized(snapshotLock) {
        if (snapshot.revision > revision) {
            revision = snapshot.revision
            published.value = snapshot.state.toPublic()
        }
    }
}