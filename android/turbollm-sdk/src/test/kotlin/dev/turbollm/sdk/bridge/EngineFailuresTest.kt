package dev.turbollm.sdk.bridge

import dev.turbollm.core.CoreEngineException
import dev.turbollm.core.CoreEngineKind
import dev.turbollm.core.CoreFailure
import dev.turbollm.core.CoreFailureCode
import dev.turbollm.core.CoreInvalidReason
import dev.turbollm.core.InternalException
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.EngineKind
import dev.turbollm.sdk.api.TurboLLMException
import dev.turbollm.sdk.api.TurboLLMException.InvalidRequest.Reason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CancellationException

class EngineFailuresTest {

    private fun failure(
        code: CoreFailureCode,
        detail: String = "the detail",
        engineId: String? = null,
        engineKind: CoreEngineKind? = null,
        param: String? = null,
        invalidReason: CoreInvalidReason? = null,
    ) = CoreFailure(code, detail, engineId, engineKind, param, invalidReason)

    @Test
    fun modelLoadFailedKeepsItsDetail() {
        val mapped = failure(CoreFailureCode.MODEL_LOAD_FAILED).toTurboLLMException()

        assertTrue(mapped is TurboLLMException.ModelLoadFailed)
        assertEquals("the detail", mapped.message)
    }

    @Test
    fun engineFailureKeepsItsDetail() {
        val mapped = failure(CoreFailureCode.ENGINE_FAILURE).toTurboLLMException()

        assertTrue(mapped is TurboLLMException.EngineFailure)
        assertEquals("the detail", mapped.message)
    }

    @Test
    fun engineUnavailableCarriesTheKindTheDetailAndTheEngineId() {
        val mapped = failure(
            CoreFailureCode.ENGINE_UNAVAILABLE,
            engineId = "litert-lm",
            engineKind = CoreEngineKind.LITERT_LM,
        ).toTurboLLMException() as TurboLLMException.EngineUnavailable

        assertEquals(EngineKind.LITERT_LM, mapped.kind)
        assertEquals("the detail", mapped.message)
        assertEquals(EngineId("litert-lm"), mapped.engineId)
    }

    @Test
    fun engineUnavailableWithoutAKindIsAnEngineFailureRatherThanAGuess() {
        val mapped = failure(CoreFailureCode.ENGINE_UNAVAILABLE).toTurboLLMException()

        assertTrue(mapped is TurboLLMException.EngineFailure)
        assertEquals("the detail", mapped.message)
    }

    @Test
    fun contextLengthExceededKeepsItsDetail() {
        val mapped = failure(CoreFailureCode.CONTEXT_LENGTH_EXCEEDED).toTurboLLMException()

        assertTrue(mapped is TurboLLMException.ContextLengthExceeded)
        assertEquals("the detail", mapped.message)
    }

    @Test
    fun templateUnsupportedKeepsItsDetail() {
        val mapped = failure(CoreFailureCode.TEMPLATE_UNSUPPORTED).toTurboLLMException()

        assertTrue(mapped is TurboLLMException.TemplateUnsupported)
        assertEquals("the detail", mapped.message)
    }

    @Test
    fun templateUnsupportedWithAnEmptyDetailUsesTheKotlinDefaultText() {
        val mapped = failure(CoreFailureCode.TEMPLATE_UNSUPPORTED, detail = "").toTurboLLMException()

        assertEquals(TurboLLMException.TemplateUnsupported().message, mapped.message)
    }

    @Test
    fun modelNotLoadedKeepsItsDetail() {
        val mapped = failure(CoreFailureCode.MODEL_NOT_LOADED).toTurboLLMException()

        assertTrue(mapped is TurboLLMException.ModelNotLoaded)
        assertEquals("the detail", mapped.message)
    }

    @Test
    fun loadInProgressUsesTheKotlinDefaultText() {
        val mapped = failure(CoreFailureCode.LOAD_IN_PROGRESS).toTurboLLMException()

        assertTrue(mapped is TurboLLMException.LoadInProgress)
        assertEquals(TurboLLMException.LoadInProgress().message, mapped.message)
    }

    @Test
    fun serverBusyUsesTheKotlinDefaultText() {
        val mapped = failure(CoreFailureCode.SERVER_BUSY).toTurboLLMException()

        assertTrue(mapped is TurboLLMException.ServerBusy)
        assertEquals(TurboLLMException.ServerBusy().message, mapped.message)
    }

    @Test
    fun invalidRequestCarriesTheParamTheDetailAndEachReason() {
        val reasons = mapOf(
            CoreInvalidReason.UNKNOWN_ENGINE to Reason.UNKNOWN_ENGINE,
            CoreInvalidReason.ENGINE_FORMAT_MISMATCH to Reason.ENGINE_FORMAT_MISMATCH,
            CoreInvalidReason.INVALID_LAST_MESSAGE to Reason.INVALID_LAST_MESSAGE,
            CoreInvalidReason.OTHER to Reason.INVALID_REQUEST,
        )

        reasons.forEach { (core, expected) ->
            val mapped = failure(CoreFailureCode.INVALID_REQUEST, param = "engine", invalidReason = core)
                .toTurboLLMException() as TurboLLMException.InvalidRequest

            assertEquals("engine", mapped.param)
            assertEquals("the detail", mapped.message)
            assertEquals(expected.code, mapped.code)
        }
    }

    @Test
    fun invalidRequestWithoutAReasonOrParamIsTheGenericInvalidRequest() {
        val mapped = failure(CoreFailureCode.INVALID_REQUEST).toTurboLLMException() as TurboLLMException.InvalidRequest

        assertNull(mapped.param)
        assertEquals(Reason.INVALID_REQUEST.code, mapped.code)
    }

    @Test
    fun cancelledIsACancellationExceptionWithTheDetail() {
        val mapped = failure(CoreFailureCode.CANCELLED, detail = "The reply was cancelled.").toTurboLLMException()

        assertTrue(mapped is CancellationException)
        assertEquals("The reply was cancelled.", mapped.message)
    }

    @Test
    fun closedIsAnIllegalStateException() {
        val mapped = failure(CoreFailureCode.CLOSED).toTurboLLMException()

        assertTrue(mapped is IllegalStateException)
        assertEquals("The TurboLLM core is closed.", mapped.message)
    }

    @Test
    fun mappingCoreFailuresRethrowsACoreFailureAsItsKotlinException() {
        val thrown = assertThrows(TurboLLMException.ServerBusy::class.java) {
            mappingCoreFailures<Unit> {
                throw CoreEngineException.Failed(failure(CoreFailureCode.SERVER_BUSY))
            }
        }

        assertEquals(TurboLLMException.ServerBusy().message, thrown.message)
    }

    @Test
    fun mappingCoreFailuresTurnsARustPanicIntoAnEngineFailure() {
        val thrown = assertThrows(TurboLLMException.EngineFailure::class.java) {
            mappingCoreFailures<Unit> { throw InternalException("Rust panic") }
        }

        assertEquals("Rust panic", thrown.message)
    }

    @Test
    fun mappingCoreFailuresPassesTheResultAndOtherExceptionsThrough() {
        assertEquals(7, mappingCoreFailures { 7 })
        assertThrows(IllegalArgumentException::class.java) {
            mappingCoreFailures<Unit> { throw IllegalArgumentException("not ours") }
        }
    }

    @Test
    fun everyCodeASdkExceptionCanCarryRoundTripsThroughTheCoreFailure() {
        val sdkFailures = listOf(
            TurboLLMException.ModelLoadFailed("load"),
            TurboLLMException.EngineFailure("engine"),
            TurboLLMException.ContextLengthExceeded("ctx"),
            TurboLLMException.TemplateUnsupported("tpl"),
            TurboLLMException.ModelNotLoaded("none"),
            TurboLLMException.LoadInProgress(),
            TurboLLMException.ServerBusy(),
            TurboLLMException.InvalidRequest("messages", "last", Reason.INVALID_LAST_MESSAGE),
            TurboLLMException.EngineUnavailable(EngineKind.LITERT_LM, "gone", EngineId.LITERT_LM),
        )

        sdkFailures.forEach { original ->
            val roundTrip = original.toCoreFailure(EngineId.LITERT_LM).toTurboLLMException()

            assertEquals(original::class, roundTrip::class)
            assertEquals(original.message, roundTrip.message)
        }
    }

    @Test
    fun anUnavailableEngineWithNoIdIsReportedUnderTheEngineThatThrewIt() {
        val thrown = TurboLLMException.EngineUnavailable(EngineKind.LITERT_LM, "gone")

        assertEquals("litert-lm", thrown.toCoreFailure(EngineId.LITERT_LM).engineId)
    }

    @Test
    fun aCancellationBecomesTheCancelledCode() {
        val failure = CancellationException("stopped").toCoreFailure(EngineId.LITERT_LM)

        assertEquals(CoreFailureCode.CANCELLED, failure.code)
    }

    @Test
    fun anythingElseBecomesAnEngineFailureWithItsMessage() {
        val failure = IllegalStateException("odd").toCoreFailure(EngineId.LITERT_LM)

        assertEquals(CoreFailureCode.ENGINE_FAILURE, failure.code)
        assertEquals("odd", failure.detail)
    }
}
