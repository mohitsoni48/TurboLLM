package dev.turbollm.sdk.testing

import dev.turbollm.core.CoreBackend
import dev.turbollm.core.CoreEngineDescriptor
import dev.turbollm.core.CoreEngineKind
import dev.turbollm.core.CoreForeignBackend
import dev.turbollm.core.CoreForeignModel
import dev.turbollm.core.CoreLoadSpec
import dev.turbollm.core.CoreModelFormat
import dev.turbollm.sdk.bridge.EngineSetup
import java.util.concurrent.atomic.AtomicInteger

/**
 * The production catalog's two engines (llama.cpp, then LiteRT-LM) as scripted Kotlin fakes for the real Rust
 * manager. A test swaps [llamaCpp] or [liteRtLm] between loads: each load asks the fake that is current at that
 * moment, as the old catalog made a fresh engine per load. Both report "runs here" unless told otherwise.
 */
internal class TestEngines(
    var llamaCpp: FakeBackend = FakeBackend(),
    var liteRtLm: FakeBackend = FakeBackend(),
) {
    var llamaCppProbe: () -> String? = { null }
    var liteRtLmProbe: () -> String? = { null }
    private val opened = AtomicInteger()

    /** How many models were opened on either engine. */
    val enginesCreated: Int get() = opened.get()

    /** One fake for both engines, for tests that do not care which one a model lands on. */
    var both: FakeBackend
        get() = llamaCpp
        set(value) {
            llamaCpp = value
            liteRtLm = value
        }

    fun asSetup() = EngineSetup.Foreign(
        descriptors = listOf(LLAMA_CPP_DESCRIPTOR, LITERT_LM_DESCRIPTOR),
        backends = listOf(
            Switchboard({ llamaCpp }) { llamaCppProbe() },
            Switchboard({ liteRtLm }) { liteRtLmProbe() },
        ),
    )

    private inner class Switchboard(
        private val current: () -> FakeBackend,
        private val probeReason: () -> String?,
    ) : CoreForeignBackend {
        override fun probe(): String? = probeReason()

        override fun open(spec: CoreLoadSpec): CoreForeignModel {
            opened.incrementAndGet()
            return current().open(spec)
        }
    }

    companion object {
        val LLAMA_CPP_DESCRIPTOR = CoreEngineDescriptor(
            id = "llama.cpp-cpu",
            name = "llama.cpp (CPU)",
            kind = CoreEngineKind.LLAMA_CPP,
            formats = listOf(CoreModelFormat.GGUF),
            backends = listOf(CoreBackend.CPU),
        )

        val LITERT_LM_DESCRIPTOR = CoreEngineDescriptor(
            id = "litert-lm",
            name = "LiteRT-LM",
            kind = CoreEngineKind.LITERT_LM,
            formats = listOf(CoreModelFormat.LITERTLM),
            backends = listOf(CoreBackend.GPU, CoreBackend.CPU),
        )
    }
}
