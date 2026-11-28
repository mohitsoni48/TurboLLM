package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreEngineException
import dev.turbollm.core.CoreFailure
import dev.turbollm.core.CoreFailureCode
import dev.turbollm.core.CoreInvalidReason
import dev.turbollm.core.InternalException
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.api.TurboLLMException
import dev.turbollm.sdk.api.TurboLLMException.InvalidRequest.Reason
import kotlinx.coroutines.CancellationException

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

/**
 * The core failure for an exception a foreign engine threw, the inverse of [toTurboLLMException]. An engine
 * that cannot say which engine it is (the AAR runtime throws without an id) is reported as [engine].
 */
internal fun Exception.toCoreFailure(engine: EngineId): CoreFailure = when (this) {
    is TurboLLMException.ModelLoadFailed -> plainFailure(CoreFailureCode.MODEL_LOAD_FAILED)
    is TurboLLMException.EngineFailure -> plainFailure(CoreFailureCode.ENGINE_FAILURE)
    is TurboLLMException.EngineUnavailable -> unavailableFailure(engine)
    is TurboLLMException.ContextLengthExceeded -> plainFailure(CoreFailureCode.CONTEXT_LENGTH_EXCEEDED)
    is TurboLLMException.TemplateUnsupported -> plainFailure(CoreFailureCode.TEMPLATE_UNSUPPORTED)
    is TurboLLMException.ModelNotLoaded -> plainFailure(CoreFailureCode.MODEL_NOT_LOADED)
    is TurboLLMException.LoadInProgress -> plainFailure(CoreFailureCode.LOAD_IN_PROGRESS)
    is TurboLLMException.ServerBusy -> plainFailure(CoreFailureCode.SERVER_BUSY)
    is TurboLLMException.InvalidRequest -> invalidRequestFailure()
    is CancellationException -> plainFailure(CoreFailureCode.CANCELLED)
    else -> plainFailure(CoreFailureCode.ENGINE_FAILURE)
}

private fun Exception.plainFailure(code: CoreFailureCode) =
    CoreFailure(
        code = code,
        detail = message.orEmpty(),
        engineId = null,
        engineKind = null,
        param = null,
        invalidReason = null,
    )

private fun TurboLLMException.EngineUnavailable.unavailableFailure(engine: EngineId) = CoreFailure(
    code = CoreFailureCode.ENGINE_UNAVAILABLE,
    detail = message.orEmpty(),
    engineId = (engineId ?: engine).value,
    engineKind = kind.toCore(),
    param = null,
    invalidReason = null,
)

private fun TurboLLMException.InvalidRequest.invalidRequestFailure() = CoreFailure(
    code = CoreFailureCode.INVALID_REQUEST,
    detail = message.orEmpty(),
    engineId = null,
    engineKind = null,
    param = param,
    invalidReason = reasonOf(code),
)

private fun reasonOf(code: String): CoreInvalidReason = when (code) {
    Reason.UNKNOWN_ENGINE.code -> CoreInvalidReason.UNKNOWN_ENGINE
    Reason.ENGINE_FORMAT_MISMATCH.code -> CoreInvalidReason.ENGINE_FORMAT_MISMATCH
    Reason.INVALID_LAST_MESSAGE.code -> CoreInvalidReason.INVALID_LAST_MESSAGE
    else -> CoreInvalidReason.OTHER
}
