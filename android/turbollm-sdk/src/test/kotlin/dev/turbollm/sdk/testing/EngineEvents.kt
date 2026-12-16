package dev.turbollm.sdk.testing

import dev.turbollm.core.CoreEngineEvent

/** The generated text and reasoning only, without the prefill report and the final `Done`. */
internal fun List<CoreEngineEvent>.pieces(): List<CoreEngineEvent> =
    filter { it is CoreEngineEvent.Text || it is CoreEngineEvent.Reasoning }
