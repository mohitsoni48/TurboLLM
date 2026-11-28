package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreGenerationParams
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineInfo
import dev.turbollm.sdk.EngineState
import dev.turbollm.sdk.LoadedModel
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.api.ChatMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow

/**
 * What the SDK's chat, model and server code needs of the engines. [EngineBridge] answers it over the Rust
 * manager; [UnavailableEngines] answers it on a device where the manager cannot run (debt V-14).
 */
internal interface EngineGateway {
    val state: StateFlow<EngineState>
    val busy: Boolean
    val queued: Int

    suspend fun load(target: LoadTarget): LoadedModel

    /** Claims the load before returning; the outcome is published in [state], never thrown into [scope]. */
    fun loadInBackground(target: LoadTarget, scope: CoroutineScope): Job

    suspend fun unload()

    /** Cold: nothing starts until it is collected. Cancelling the collector cancels the generation. */
    fun generate(messages: List<ChatMessage>, params: CoreGenerationParams): Flow<GenerationEvent>

    fun engines(): List<EngineInfo>

    /** The engine a model of [format] loads on, or the refusal; [requested] pins an engine. */
    fun resolve(format: ModelFormat, requested: EngineId?): EngineId

    suspend fun shutdown()
}
