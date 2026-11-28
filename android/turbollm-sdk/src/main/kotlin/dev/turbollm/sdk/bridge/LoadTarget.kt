package dev.turbollm.sdk.bridge

import dev.turbollm.sdk.Backend
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.ModelRef
import java.io.File

/** Everything the core needs to load one model, with the engine already chosen. */
internal data class LoadTarget(
    val ref: ModelRef,
    val id: String,
    val format: ModelFormat,
    val path: File,
    val contextSize: Int?,
    val threads: Int?,
    val backend: Backend,
    val engine: EngineId,
)