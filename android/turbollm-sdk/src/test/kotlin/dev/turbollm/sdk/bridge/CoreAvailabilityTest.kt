package dev.turbollm.sdk.bridge

import dev.turbollm.sdk.EngineAvailability
import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.api.TurboLLMException
import org.junit.Test
import org.junit.Assert.assertEquals
import dev.turbollm.sdk.testing.assertIs
import org.junit.Assert.assertTrue

class CoreAvailabilityTest {
    @Test
    fun aCoreThatCannotLoadListsBothSdkEnginesUnavailableWithTheReason() {
        val availability = CoreAvailability.probing(deviceAbis = SHIPPED) {
            throw UnsatisfiedLinkError("libturbollm_core_ffi.so not found")
        }

        val unavailable = assertIs<CoreAvailability.Unavailable>(availability)
        val engines = unavailable.engines()
        assertEquals(listOf(EngineId.LLAMA_CPP_CPU, EngineId.LITERT_LM), engines.map { it.id })
        engines.forEach { engine ->
            val state = assertIs<EngineAvailability.Unavailable>(engine.availability)
            assertEquals(unavailable.reason, state.reason)
        }
        assertTrue("libturbollm_core_ffi.so not found" in unavailable.reason)
    }

    @Test
    fun aCoreThatCannotStartIsUnavailableNotThrown() {
        val availability = CoreAvailability.probing(deviceAbis = SHIPPED) {
            throw TurboLLMException.EngineFailure("The TurboLLM core runtime could not start")
        }

        val unavailable = assertIs<CoreAvailability.Unavailable>(availability)
        assertEquals("The TurboLLM core runtime could not start", unavailable.reason)
        assertEquals(2, unavailable.engines().size)
    }

    @Test
    fun aDeviceWithNoShippedAbiIsUnavailableWithoutTryingToLoadTheCore() {
        val availability = CoreAvailability.probing(deviceAbis = listOf("armeabi-v7a")) {
            error("must not load")
        }

        val unavailable = assertIs<CoreAvailability.Unavailable>(availability)
        assertTrue("armeabi-v7a" in unavailable.reason)
    }

    @Test
    fun anUnavailableCoreRefusesALoadNamingTheEngine() {
        val refusal = CoreAvailability.Unavailable("no native code").refusalFor(EngineId.LITERT_LM)

        assertEquals(EngineId.LITERT_LM, refusal.engineId)
        assertEquals("no native code", refusal.message)
        assertIs<TurboLLMException.EngineUnavailable>(refusal)
    }

    private companion object {
        val SHIPPED = listOf("arm64-v8a")
    }
}