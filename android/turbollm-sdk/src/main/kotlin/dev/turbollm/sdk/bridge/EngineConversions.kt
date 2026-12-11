package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreBackend
import dev.turbollm.core.CoreChatMessage
import dev.turbollm.core.CoreChatRole
import dev.turbollm.core.CoreEngineInfo
import dev.turbollm.core.CoreEngineKind
import dev.turbollm.core.CoreEngineState
import dev.turbollm.core.CoreFinishReason
import dev.turbollm.core.CoreLoadTarget
import dev.turbollm.core.CoreLoadedModel
import dev.turbollm.core.CoreMessageContent
import dev.turbollm.core.CoreModelFormat
import dev.turbollm.core.CoreModelRefKind
import dev.turbollm.sdk.Backend
import dev.turbollm.sdk.EngineAvailability
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineInfo
import dev.turbollm.sdk.EngineKind
import dev.turbollm.sdk.EngineState
import dev.turbollm.sdk.FinishReason
import dev.turbollm.sdk.LoadedModel
import dev.turbollm.sdk.ModelFormat
import dev.turbollm.sdk.ModelRef
import dev.turbollm.sdk.api.ChatMessage
import dev.turbollm.sdk.api.ChatRole
import dev.turbollm.sdk.api.ContentPart
import dev.turbollm.sdk.api.MessageContent
import dev.turbollm.sdk.api.TurboLLMException

internal fun ModelFormat.toCore() = when (this) {
    ModelFormat.GGUF -> CoreModelFormat.GGUF
    ModelFormat.LITERTLM -> CoreModelFormat.LITERTLM
}

internal fun CoreModelFormat.toPublic() = when (this) {
    CoreModelFormat.GGUF -> ModelFormat.GGUF
    CoreModelFormat.LITERTLM -> ModelFormat.LITERTLM
}

internal fun EngineKind.toCore() = when (this) {
    EngineKind.LLAMA_CPP -> CoreEngineKind.LLAMA_CPP
    EngineKind.LITERT_LM -> CoreEngineKind.LITERT_LM
}

internal fun CoreEngineKind.toPublic() = when (this) {
    CoreEngineKind.LLAMA_CPP -> EngineKind.LLAMA_CPP
    CoreEngineKind.LITERT_LM -> EngineKind.LITERT_LM
}

internal fun Backend.toCore() = when (this) {
    Backend.AUTO -> CoreBackend.AUTO
    Backend.CPU -> CoreBackend.CPU
    Backend.GPU -> CoreBackend.GPU
}

internal fun CoreBackend.toPublic() = when (this) {
    CoreBackend.AUTO -> Backend.AUTO
    CoreBackend.CPU -> Backend.CPU
    CoreBackend.GPU -> Backend.GPU
}

internal fun CoreFinishReason.toPublic() = when (this) {
    CoreFinishReason.STOP -> FinishReason.STOP
    CoreFinishReason.LENGTH -> FinishReason.LENGTH
}

/** The core never cancels a reply with a finish reason: [FinishReason.CANCELLED] has no core value. */
internal fun FinishReason.toCoreOrNull() = when (this) {
    FinishReason.STOP -> CoreFinishReason.STOP
    FinishReason.LENGTH -> CoreFinishReason.LENGTH
    FinishReason.CANCELLED -> null
}

internal fun ModelRef.toCore(): Pair<CoreModelRefKind, String> = when (this) {
    is ModelRef.Installed -> CoreModelRefKind.INSTALLED to id
    is ModelRef.File -> CoreModelRefKind.FILE to path
}

internal fun modelRefOf(kind: CoreModelRefKind, value: String): ModelRef = when (kind) {
    CoreModelRefKind.INSTALLED -> ModelRef.Installed(value)
    CoreModelRefKind.FILE -> ModelRef.File(value)
}

internal fun CoreLoadedModel.toPublic() = LoadedModel(
    id = id,
    path = path,
    format = format.toPublic(),
    engine = engineKind.toPublic(),
    contextSize = contextSize,
    backend = backend.toPublic(),
    notes = notes,
    engineId = EngineId(engineId),
)

internal fun CoreEngineInfo.toPublic() = EngineInfo(
    id = EngineId(descriptor.id),
    name = descriptor.name,
    kind = descriptor.kind.toPublic(),
    formats = descriptor.formats.map { it.toPublic() }.toSet(),
    backends = descriptor.backends.map { it.toPublic() }.toSet(),
    availability = unavailableReason?.let(EngineAvailability::Unavailable) ?: EngineAvailability.Available,
)

/**
 * Total: it never throws, because the snapshot coroutine that calls it must survive every state. The public state
 * has no closed state, so a closed core reads as [EngineState.Idle]; a failure that is not a [TurboLLMException]
 * (a cancelled load, a closed core) is reported as a failed load.
 */
internal fun CoreEngineState.toPublic(): EngineState = when (this) {
    CoreEngineState.Idle, CoreEngineState.Closed -> EngineState.Idle
    is CoreEngineState.Loading -> EngineState.Loading(modelRefOf(refKind, refValue))
    is CoreEngineState.Ready -> EngineState.Ready(model.toPublic(), busy, queued)
    is CoreEngineState.Failed -> EngineState.Failed(
        modelRefOf(refKind, refValue),
        failure.toTurboLLMException() as? TurboLLMException ?: TurboLLMException.ModelLoadFailed(failure.detail),
    )
}

/** What the generation gate holds: [queued] requests wait behind a running one when [busy]. */
internal data class Occupancy(val busy: Boolean, val queued: Int)

/** A replacing load still carries the occupancy of the generation draining under it, as a ready model does. */
internal fun CoreEngineState.occupancy(): Occupancy = when (this) {
    is CoreEngineState.Ready -> Occupancy(busy, queued)
    is CoreEngineState.Loading -> Occupancy(busy, queued)
    else -> Occupancy(busy = false, queued = 0)
}

internal fun ChatMessage.toCore() = CoreChatMessage(role.toCore(), content.toCore())

private fun ChatRole.toCore() = when (this) {
    ChatRole.SYSTEM -> CoreChatRole.SYSTEM
    ChatRole.USER -> CoreChatRole.USER
    ChatRole.ASSISTANT -> CoreChatRole.ASSISTANT
}

/** Parts that are not text are dropped here: the request validation has already refused them by name. */
private fun MessageContent.toCore() = when (this) {
    is MessageContent.Text -> CoreMessageContent.Text(text)
    is MessageContent.Parts -> CoreMessageContent.Parts(parts.filterIsInstance<ContentPart.Text>().map { it.text })
}

internal fun LoadTarget.toCore(): CoreLoadTarget {
    val (refKind, refValue) = ref.toCore()
    return CoreLoadTarget(
        refKind = refKind,
        refValue = refValue,
        id = id,
        path = path.path,
        format = format.toCore(),
        engineId = engine.value,
        contextSize = contextSize,
        threads = threads,
        backend = backend.toCore(),
    )
}