package dev.turbollm.sdk.bridge

import dev.turbollm.sdk.EngineId
import dev.turbollm.sdk.internal.DebugFaults
import dev.turbollm.sdk.testing.FakeBackend
import java.io.File
import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull

class EngineSetupTest {
    private val modelRoot = File("models")
    private val cacheDir = File("cache")

    @Test
    fun theConfigCarriesTheSdkValuesOfP16() {
        val config = FakeBackend().asSetup().configFor(cacheDir, modelRoot, maxQueuedRequests = 5)

        assertEquals(cacheDir.path, config.cacheDir)
        assertEquals(5, config.maxQueuedRequests)
        assertEquals(120, config.loadStallSeconds)
        assertEquals(File(File(modelRoot, ".turbollm-sdk"), "loading.json").path, config.loadJournalPath)
    }

    @Test
    fun aForeignSetupHasNoNativeLibraryDirAndForcesNothing() {
        val config = FakeBackend().asSetup().configFor(cacheDir, modelRoot, maxQueuedRequests = 8)

        assertNull(config.nativeLibraryDir)
        assertEquals(emptyMap<String, String>(), config.forcedUnavailable)
    }

    @Test
    fun aNativeSetupPassesItsLibraryDirAndDebugFaults() {
        val faults = DebugFaults(unavailable = setOf(EngineId.LITERT_LM), noServer = false)
        val config = EngineSetup.Native("/data/app/lib", faults).configFor(cacheDir, modelRoot, maxQueuedRequests = 8)

        assertEquals("/data/app/lib", config.nativeLibraryDir)
        assertEquals(setOf("litert-lm"), config.forcedUnavailable.keys)
        assertEquals(faults.forcedUnavailable(), config.forcedUnavailable)
    }
}