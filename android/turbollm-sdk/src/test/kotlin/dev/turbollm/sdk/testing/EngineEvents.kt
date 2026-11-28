package dev.turbollm.sdk.testing

import dev.turbollm.core.CoreEngineEvent
import dev.turbollm.sdk.engine.EngineEvent

/** The generated text and reasoning only, without the prefill report and the final `Done`. */
@JvmName("corePieces")
internal fun List<CoreEngineEvent>.pieces(): List<CoreEngineEvent> =
    filter { it is CoreEngineEvent.Text || it is CoreEngineEvent.Reasoning }

/** The same for the Kotlin engine events the old engine layer's tests read; it goes with them (T33). */
internal fun List<EngineEvent>.pieces(): List<EngineEvent> =
    filter { it is EngineEvent.Text || it is EngineEvent.Reasoning }
