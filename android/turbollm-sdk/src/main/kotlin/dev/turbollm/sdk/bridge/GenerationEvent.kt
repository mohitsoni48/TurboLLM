package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreEngineEvent

/** What a reply stream carries: [Started] once the request holds the engine, then the engine's own events. */
internal sealed interface GenerationEvent {
    data object Started : GenerationEvent

    data class Engine(val event: CoreEngineEvent) : GenerationEvent
}