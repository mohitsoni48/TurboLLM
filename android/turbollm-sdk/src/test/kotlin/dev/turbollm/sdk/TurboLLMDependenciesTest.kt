package dev.turbollm.sdk

import dev.turbollm.core.CoreEngines
import dev.turbollm.sdk.bridge.CoreAvailability
import dev.turbollm.sdk.bridge.EngineSetup
import dev.turbollm.sdk.bridge.configFor
import dev.turbollm.sdk.bridge.create
import dev.turbollm.sdk.bridge.toCore
import dev.turbollm.sdk.internal.DebugFaults
import dev.turbollm.sdk.testing.assertIs
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class TurboLLMDependenciesTest {

    @get:Rule
    val folder = TemporaryFolder()

    private val cores = mutableListOf<CoreEngines>()

    @After
    fun closeTheCores() = cores.forEach { it.close() }

    @Test
    fun productionRunsTheCoresEnginesFromTheAppsNativeLibraryDirectory() {
        val setup = TurboLLMDependencies.productionEngines("/data/app/lib/arm64", DebugFaults.NONE)

        assertEquals(EngineSetup.Native("/data/app/lib/arm64", DebugFaults.NONE), setup)
    }

    @Test
    fun aLiteRtLmBundleRunsOnTheLiteRtLmEngineWithoutLoadingAnythingYet() {
        val core = productionCore()

        assertEquals(EngineId.LITERT_LM.value, core.resolve(ModelFormat.LITERTLM.toCore(), requested = null))
    }

    @Test
    fun productionListsLiteRtLmLastWithTheAarEngineAvailable() {
        val listed = productionCore().list()

        assertEquals(EngineId.LITERT_LM.value, listed.last().descriptor.id)
        assertEquals(null, listed.last().unavailableReason)
    }

    @Test
    fun onADeviceWhoseAbiThisBuildDoesNotShipNeitherEngineIsAvailable() {
        val availability = CoreAvailability.probing(listOf("armeabi-v7a")) { error("no core on this device") }

        val listed = assertIs<CoreAvailability.Unavailable>(availability).engines()

        assertEquals(listOf(EngineId.LLAMA_CPP_CPU, EngineId.LITERT_LM), listed.map { it.id })
        assertTrue(listed.all { it.availability is EngineAvailability.Unavailable })
    }

    @Test
    fun theShippedAbisMatchTheModuleAbiFilters() {
        val buildScript = File("build.gradle.kts").readText()
        val abiFilters = Regex("""abiFilters \+= listOf\(([^)]*)\)""").find(buildScript)!!.groupValues[1]
        val filtered = Regex("\"([^\"]+)\"").findAll(abiFilters).map { it.groupValues[1] }.toList()

        assertEquals(filtered, TurboLLMDependencies.SHIPPED_ABIS)
    }

    @Test
    fun anEngineFaultedForTestingIsUnavailableWithTheDebugReasonWhileTheOtherStaysAvailable() {
        val faults = DebugFaults(unavailable = setOf(EngineId.LITERT_LM), noServer = false)

        val listed = productionCore(faults).list()

        assertTrue(listed.dropLast(1).none { it.unavailableReason?.startsWith("Disabled for testing") == true })
        assertEquals("Disabled for testing (debug build).", listed.last().unavailableReason)
    }

    /** The host library has no llama.cpp compiled in (a device build does), so only LiteRT-LM is listed here. */
    private fun productionCore(faults: DebugFaults = DebugFaults.NONE): CoreEngines {
        val setup = TurboLLMDependencies.productionEngines(nativeLibraryDir = null, faults = faults)
        val config = setup.configFor(File(folder.root, "cache"), folder.root, maxQueuedRequests = 1)
        return setup.create(config, predecessor = null).also { cores += it }
    }
}
