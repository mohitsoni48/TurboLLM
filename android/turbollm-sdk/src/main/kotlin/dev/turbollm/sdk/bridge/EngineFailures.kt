package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreEngineException
import dev.turbollm.core.CoreFailure
import dev.turbollm.core.CoreFailureCode
import dev.turbollm.core.CoreInvalidReason
import dev.turbollm.core.InternalException
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.api.TurboLLMException
import dev.turbollm.sdk.api.TurboLLMException.InvalidRequest.Reason
import java.util.concurrent.CancellationException

private const val CORE_CLOSED_TEXT = "The TurboLLM core is closed."

/**
 * The Kotlin exception for a core failure. It is a [TurboLLMException] for every code a caller can act on; a
 * cancelled reply is a [CancellationException] and a closed core an [IllegalStateException].
 */
internal fun CoreFailure.toTurboLLMException(): Exception = when (code) {
    CoreFailureCode.MODEL_LOAD_FAILED -> TurboLLMException.ModelLoadFailed(detail)
    CoreFailureCode.ENGINE_FAILURE -> TurboLLMException.EngineFailure(detail)
    CoreFailureCode.ENGINE_UNAVAILABLE -> engineUnavailable()
    CoreFailureCode.CONTEXT_LENGTH_EXCEEDED -> TurboLLMException.ContextLengthExceeded(detail)
    CoreFailureCode.TEMPLATE_UNSUPPORTED -> templateUnsupported()
    CoreFailureCode.MODEL_NOT_LOADED -> TurboLLMException.ModelNotLoaded(detail)
    CoreFailureCode.LOAD_IN_PROGRESS -> TurboLLMException.LoadInProgress()
    CoreFailureCode.SERVER_BUSY -> TurboLLMException.ServerBusy()
    CoreFailureCode.INVALID_REQUEST -> TurboLLMException.InvalidRequest(param, detail, invalidReason.toReason())
    CoreFailureCode.CANCELLED -> CancellationException(detail)
    CoreFailureCode.CLOSED -> IllegalStateException(CORE_CLOSED_TEXT)
}

/** Runs [block], rethrowing what the core throws as the exception the SDK's callers expect. */
internal inline fun <T> mappingCoreFailures(block: () -> T): T =
    try {
        block()
    } catch (failure: CoreEngineException.Failed) {
        throw failure.failure.toTurboLLMException()
    } catch (panic: InternalException) {
        throw TurboLLMException.EngineFailure(panic.message.orEmpty(), panic)
    }

private fun CoreFailure.engineUnavailable(): Exception {
    val kind = engineKind ?: return TurboLLMException.EngineFailure(detail)
    return TurboLLMException.EngineUnavailable(kind.toPublic(), detail, engineId?.let(::EngineId))
}

private fun CoreFailure.templateUnsupported() =
    if (detail.isEmpty()) TurboLLMException.TemplateUnsupported() else TurboLLMException.TemplateUnsupported(detail)

private fun CoreInvalidReason?.toReason() = when (this) {
    CoreInvalidReason.UNKNOWN_ENGINE -> Reason.UNKNOWN_ENGINE
    CoreInvalidReason.ENGINE_FORMAT_MISMATCH -> Reason.ENGINE_FORMAT_MISMATCH
    CoreInvalidReason.INVALID_LAST_MESSAGE -> Reason.INVALID_LAST_MESSAGE
    CoreInvalidReason.OTHER, null -> Reason.INVALID_REQUEST
}